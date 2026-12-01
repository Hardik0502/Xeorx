const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const logger = require('../utils/logger');

const UPLOAD_ROOT = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
const TEMP_PROCESS_DIR = path.join(UPLOAD_ROOT, '_processing');
const TEMP_CHUNK_DIR = path.join(UPLOAD_ROOT, 'chunks');

[UPLOAD_ROOT, TEMP_PROCESS_DIR, TEMP_CHUNK_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

let s3Client = null;

function isS3Configured() {
  if (process.env.STORAGE_PROVIDER === 'local') return false;
  return Boolean(
    process.env.S3_BUCKET &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY
  );
}

function getProviderName() {
  return isS3Configured() ? 's3' : 'local';
}

function getS3Client() {
  if (!isS3Configured()) return null;
  if (!s3Client) {
    s3Client = new S3Client({
      region: process.env.S3_REGION || 'auto',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3Client;
}

function getBucket() {
  return process.env.S3_BUCKET;
}

function sanitizeKey(storageKey) {
  const normalized = String(storageKey || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const parts = normalized.split('/').filter((seg) => seg && seg !== '.' && seg !== '..');
  if (parts.length === 0) {
    throw new Error('Invalid storage key.');
  }
  return parts.join('/');
}

function resolveLocalPath(storageKey) {
  const cleanKey = sanitizeKey(storageKey);
  const resolved = path.resolve(UPLOAD_ROOT, cleanKey);
  if (!resolved.startsWith(UPLOAD_ROOT + path.sep) && resolved !== UPLOAD_ROOT) {
    throw new Error('Unsafe local storage path detected.');
  }
  return resolved;
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function createPresignedPutUrl(storageKey, contentType = 'application/octet-stream', expiresInSeconds = 900) {
  const client = getS3Client();
  if (!client) {
    throw new Error('S3 object storage is not configured.');
  }
  const cleanKey = sanitizeKey(storageKey);
  const cmd = new PutObjectCommand({
    Bucket: getBucket(),
    Key: cleanKey,
    ContentType: contentType,
  });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
}

async function initMultipartUpload(storageKey, contentType = 'application/octet-stream') {
  const client = getS3Client();
  if (!client) {
    throw new Error('S3 object storage is not configured.');
  }
  const cleanKey = sanitizeKey(storageKey);
  const res = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: getBucket(),
      Key: cleanKey,
      ContentType: contentType,
    })
  );
  return { uploadId: res.UploadId, storageKey: cleanKey };
}

async function createPresignedPartUrl(storageKey, uploadId, partNumber, expiresInSeconds = 900) {
  const client = getS3Client();
  if (!client) {
    throw new Error('S3 object storage is not configured.');
  }
  const cleanKey = sanitizeKey(storageKey);
  const cmd = new UploadPartCommand({
    Bucket: getBucket(),
    Key: cleanKey,
    UploadId: uploadId,
    PartNumber: partNumber,
  });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
}

async function completeMultipartUpload(storageKey, uploadId, parts) {
  const client = getS3Client();
  if (!client) {
    throw new Error('S3 object storage is not configured.');
  }
  const cleanKey = sanitizeKey(storageKey);
  const sortedParts = [...parts]
    .map((p) => ({
      PartNumber: parseInt(p.PartNumber || p.partNumber, 10),
      ETag: p.ETag || p.etag,
    }))
    .sort((a, b) => a.PartNumber - b.PartNumber);

  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: getBucket(),
      Key: cleanKey,
      UploadId: uploadId,
      MultipartUpload: { Parts: sortedParts },
    })
  );
  return { storageKey: cleanKey };
}

async function abortMultipartUpload(storageKey, uploadId) {
  const client = getS3Client();
  if (!client || !uploadId) return;
  try {
    const cleanKey = sanitizeKey(storageKey);
    await client.send(
      new AbortMultipartUploadCommand({
        Bucket: getBucket(),
        Key: cleanKey,
        UploadId: uploadId,
      })
    );
  } catch (err) {
    logger.warn('STORAGE', 'Failed to abort S3 multipart upload', { storageKey, error: err.message });
  }
}

async function putFileFromPath(storageKey, localFilePath, contentType = 'application/octet-stream') {
  const cleanKey = sanitizeKey(storageKey);
  if (isS3Configured()) {
    const client = getS3Client();
    const fileStream = fs.createReadStream(localFilePath);
    await client.send(
      new PutObjectCommand({
        Bucket: getBucket(),
        Key: cleanKey,
        Body: fileStream,
        ContentType: contentType,
      })
    );
    return { provider: 's3', storageKey: cleanKey };
  }

  const destPath = resolveLocalPath(cleanKey);
  const destDir = path.dirname(destPath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  if (path.resolve(localFilePath) !== destPath) {
    await pipeline(fs.createReadStream(localFilePath), fs.createWriteStream(destPath));
  }
  return { provider: 'local', storageKey: cleanKey, localPath: destPath };
}

async function headObject(storageKey, providerOverride = null) {
  const cleanKey = sanitizeKey(storageKey);
  const useS3 = providerOverride ? providerOverride === 's3' : isS3Configured();
  if (useS3) {
    const client = getS3Client();
    if (!client) return { exists: false, size: 0 };
    try {
      const res = await client.send(
        new HeadObjectCommand({
          Bucket: getBucket(),
          Key: cleanKey,
        })
      );
      return {
        exists: true,
        size: Number(res.ContentLength || 0),
        contentType: res.ContentType || 'application/octet-stream',
        etag: res.ETag || null,
      };
    } catch (err) {
      return { exists: false, size: 0 };
    }
  }

  try {
    const localPath = resolveLocalPath(cleanKey);
    if (!fs.existsSync(localPath)) return { exists: false, size: 0 };
    const stat = fs.statSync(localPath);
    if (!stat.isFile()) return { exists: false, size: 0 };
    return {
      exists: true,
      size: stat.size,
      localPath,
    };
  } catch (err) {
    return { exists: false, size: 0 };
  }
}

async function downloadToTempFile(storageKey, destFilePath, providerOverride = null) {
  const cleanKey = sanitizeKey(storageKey);
  const useS3 = providerOverride ? providerOverride === 's3' : isS3Configured();
  const destDir = path.dirname(destFilePath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  if (useS3) {
    const client = getS3Client();
    const res = await client.send(
      new GetObjectCommand({
        Bucket: getBucket(),
        Key: cleanKey,
      })
    );
    await pipeline(res.Body, fs.createWriteStream(destFilePath));
    return destFilePath;
  }

  const localPath = resolveLocalPath(cleanKey);
  if (!fs.existsSync(localPath)) {
    throw new Error('Stored file not found on disk.');
  }
  if (path.resolve(localPath) !== path.resolve(destFilePath)) {
    await pipeline(fs.createReadStream(localPath), fs.createWriteStream(destFilePath));
  }
  return destFilePath;
}

async function getObjectStream(storageKey, providerOverride = null) {
  const cleanKey = sanitizeKey(storageKey);
  const useS3 = providerOverride ? providerOverride === 's3' : isS3Configured();
  if (useS3) {
    const client = getS3Client();
    const res = await client.send(
      new GetObjectCommand({
        Bucket: getBucket(),
        Key: cleanKey,
      })
    );
    return {
      stream: res.Body,
      contentLength: res.ContentLength,
      contentType: res.ContentType,
    };
  }

  const localPath = resolveLocalPath(cleanKey);
  if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
    throw new Error('Stored file not found.');
  }
  const stat = fs.statSync(localPath);
  return {
    stream: fs.createReadStream(localPath),
    contentLength: stat.size,
    localPath,
  };
}

async function createPresignedGetUrl(storageKey, downloadFilename = 'document.pdf', expiresInSeconds = 300) {
  const client = getS3Client();
  if (!client) return null;
  const cleanKey = sanitizeKey(storageKey);
  const cmd = new GetObjectCommand({
    Bucket: getBucket(),
    Key: cleanKey,
    ResponseContentDisposition: `attachment; filename="${encodeURIComponent(downloadFilename)}"`,
  });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
}

async function deleteObject(storageKey, providerOverride = null) {
  if (!storageKey) return;
  try {
    const cleanKey = sanitizeKey(storageKey);
    const useS3 = providerOverride ? providerOverride === 's3' : isS3Configured();
    if (useS3) {
      const client = getS3Client();
      if (!client) return;
      await client.send(
        new DeleteObjectCommand({
          Bucket: getBucket(),
          Key: cleanKey,
        })
      );
      return;
    }
    const localPath = resolveLocalPath(cleanKey);
    if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
      fs.unlinkSync(localPath);
    }
  } catch (err) {
    logger.warn('STORAGE', 'Failed to delete stored object', { storageKey, error: err.message });
  }
}

module.exports = {
  UPLOAD_ROOT,
  TEMP_PROCESS_DIR,
  TEMP_CHUNK_DIR,
  isS3Configured,
  getProviderName,
  sanitizeKey,
  resolveLocalPath,
  computeFileSha256,
  createPresignedPutUrl,
  initMultipartUpload,
  createPresignedPartUrl,
  completeMultipartUpload,
  abortMultipartUpload,
  putFileFromPath,
  headObject,
  downloadToTempFile,
  getObjectStream,
  createPresignedGetUrl,
  deleteObject,
};
