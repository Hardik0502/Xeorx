const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const db = require('../database/db');
const logger = require('../utils/logger');
const storageService = require('../services/storageService');
const {
  upload,
  tempChunkDir,
  MAX_FILE_SIZE_BYTES,
  isSupportedFile,
} = require('../middleware/upload');
const {
  normalizeToPrintReadyPdf,
  DocumentProcessingError,
} = require('../utils/printNormalizer');

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      fs.unlinkSync(filePath);
    }
  } catch (e) {}
}

async function getRetentionDays() {
  try {
    const res = await db.query('SELECT document_retention_days FROM shop_settings LIMIT 1');
    if (res.rows.length > 0) {
      return Math.max(1, parseInt(res.rows[0].document_retention_days, 10) || 7);
    }
  } catch (e) {}
  return 7;
}

/**
 * Processes an assembled/uploaded local temp file, stores raw & print-ready files into persistent storage,
 * computes SHA-256 and exact page count, and persists a verified uploaded_documents record.
 */
async function processAndPersistDocument({
  documentId = null,
  tempFilePath,
  originalName,
  mimeType,
  fileSizeBytes,
  alreadyInS3Key = null,
}) {
  const docId = documentId || `updoc_${crypto.randomUUID()}`;
  const ext = path.extname(originalName || tempFilePath).toLowerCase();
  const baseId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const storedFilename = `doc-${baseId}${ext}`;
  const rawStorageKey = alreadyInS3Key || `raw/${storedFilename}`;

  const retentionDays = await getRetentionDays();
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);
  const provider = storageService.getProviderName();

  // Record PROCESSING state in DB
  await db.query(
    `
    INSERT INTO uploaded_documents (
      id, original_name, stored_filename, storage_provider, storage_key, raw_storage_key,
      file_size_bytes, mime_type, processing_status, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', $9)
    ON CONFLICT (id) DO UPDATE SET
      processing_status = 'processing',
      file_size_bytes = EXCLUDED.file_size_bytes,
      error_message = NULL,
      updated_at = CURRENT_TIMESTAMP
  `,
    [
      docId,
      originalName,
      storedFilename,
      provider,
      rawStorageKey,
      rawStorageKey,
      fileSizeBytes,
      mimeType || 'application/octet-stream',
      expiresAt,
    ]
  );

  let normalizedTempPath = null;
  try {
    const sha256 = await storageService.computeFileSha256(tempFilePath);
    const norm = await normalizeToPrintReadyPdf(tempFilePath, originalName, mimeType);
    if (!norm || !Number.isInteger(norm.pageCount) || norm.pageCount < 1) {
      throw new DocumentProcessingError(
        'PAGE_COUNT_FAILED',
        'Exact page count could not be determined for this document.'
      );
    }

    normalizedTempPath = norm.normalizedFilePath;
    const isSameFile = path.resolve(normalizedTempPath) === path.resolve(tempFilePath);
    const printReadyKey = isSameFile
      ? (alreadyInS3Key || `documents/${storedFilename}`)
      : `documents/normalized-${baseId}.pdf`;

    // Upload to persistent storage
    if (!alreadyInS3Key) {
      await storageService.putFileFromPath(rawStorageKey, tempFilePath, mimeType);
    }
    if (!isSameFile || (!alreadyInS3Key && printReadyKey !== rawStorageKey)) {
      await storageService.putFileFromPath(printReadyKey, normalizedTempPath, 'application/pdf');
    }

    const finalStoredFilename = path.basename(printReadyKey);
    const resolvedPath =
      provider === 'local' ? storageService.resolveLocalPath(printReadyKey) : printReadyKey;

    await db.query(
      `
      UPDATE uploaded_documents
      SET stored_filename = $2,
          storage_provider = $3,
          storage_key = $4,
          raw_storage_key = $5,
          file_size_bytes = $6,
          sha256_checksum = $7,
          page_count = $8,
          is_normalized = $9,
          processing_status = 'ready',
          error_message = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [
        docId,
        finalStoredFilename,
        provider,
        printReadyKey,
        rawStorageKey,
        fileSizeBytes,
        sha256,
        norm.pageCount,
        Boolean(norm.isNormalized),
      ]
    );

    logger.info('UPLOAD', 'Document processed and stored persistently', {
      documentId: docId,
      fileName: originalName,
      pageCount: norm.pageCount,
      fileSizeBytes,
      storageProvider: provider,
    });

    // Clean up temporary processing files (keep local storage target intact)
    if (provider === 's3') {
      safeUnlink(tempFilePath);
      if (!isSameFile) safeUnlink(normalizedTempPath);
    } else {
      if (path.resolve(tempFilePath) !== path.resolve(storageService.resolveLocalPath(rawStorageKey))) {
        safeUnlink(tempFilePath);
      }
      if (!isSameFile && path.resolve(normalizedTempPath) !== path.resolve(resolvedPath)) {
        safeUnlink(normalizedTempPath);
      }
    }

    return {
      documentId: docId,
      id: docId,
      originalName,
      storedFilename: finalStoredFilename,
      filePath: resolvedPath,
      storageKey: printReadyKey,
      rawStorageKey,
      storageProvider: provider,
      fileSizeBytes,
      sha256,
      mimeType: mimeType || 'application/octet-stream',
      pageCount: norm.pageCount,
      isNormalized: Boolean(norm.isNormalized),
      processingStatus: 'ready',
    };
  } catch (procErr) {
    safeUnlink(tempFilePath);
    if (normalizedTempPath && normalizedTempPath !== tempFilePath) {
      safeUnlink(normalizedTempPath);
    }

    const code = procErr.code || 'PROCESSING_FAILED';
    const message = procErr.message || 'Document processing failed.';

    await db.query(
      `
      UPDATE uploaded_documents
      SET processing_status = 'failed',
          error_message = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [docId, message]
    );

    logger.warn('UPLOAD', 'Document processing failed', {
      documentId: docId,
      fileName: originalName,
      code,
      error: message,
    });

    const err = new Error(message);
    err.code = code;
    err.status = procErr.status || 422;
    err.documentId = docId;
    throw err;
  }
}

// -------------------------------------------------------------
// 1. Initialize Upload Session (Supports S3 Presigned Put/Multipart or Backend Chunked)
// -------------------------------------------------------------
router.post('/init', async (req, res) => {
  try {
    const { fileName, fileSizeBytes, mimeType, chunkSize = 5 * 1024 * 1024 } = req.body || {};
    if (!fileName || !fileSizeBytes) {
      return res.status(400).json({ success: false, message: 'fileName and fileSizeBytes are required.' });
    }
    if (!isSupportedFile(fileName, mimeType)) {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FORMAT',
        message: `Unsupported file format for "${fileName}". Supported: PDF, DOCX, DOC, PPTX, PPT, XLSX, TXT, JPG, PNG.`,
      });
    }
    const sizeNum = Number(fileSizeBytes);
    if (isNaN(sizeNum) || sizeNum <= 0) {
      return res.status(400).json({ success: false, message: 'File is empty (0 bytes).' });
    }
    if (sizeNum > MAX_FILE_SIZE_BYTES) {
      return res.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        message: `File exceeds maximum allowed limit (${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB).`,
      });
    }

    const docId = `updoc_${crypto.randomUUID()}`;
    const ext = path.extname(fileName).toLowerCase();
    const storedFilename = `doc-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
    const storageKey = `raw/${storedFilename}`;
    const retentionDays = await getRetentionDays();
    const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    if (storageService.isS3Configured()) {
      // Direct-to-S3/R2 signed upload (avoids backend/serverless body limits completely!)
      if (sizeNum > 20 * 1024 * 1024) {
        const partSize = Math.max(5 * 1024 * 1024, parseInt(chunkSize, 10) || 10 * 1024 * 1024);
        const totalParts = Math.ceil(sizeNum / partSize);
        const { uploadId } = await storageService.initMultipartUpload(storageKey, mimeType);
        const partUrls = [];
        for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
          const url = await storageService.createPresignedPartUrl(storageKey, uploadId, partNumber, 3600);
          partUrls.push({ partNumber, url });
        }

        await db.query(
          `INSERT INTO uploaded_documents (
            id, original_name, stored_filename, storage_provider, storage_key, raw_storage_key,
            file_size_bytes, mime_type, processing_status, upload_id, total_chunks, expires_at
          ) VALUES ($1, $2, $3, 's3', $4, $4, $5, $6, 'uploading', $7, $8, $9)`,
          [docId, fileName, storedFilename, storageKey, sizeNum, mimeType || 'application/octet-stream', uploadId, totalParts, expiresAt]
        );

        return res.json({
          success: true,
          mode: 's3_multipart',
          documentId: docId,
          storageKey,
          uploadId,
          partSize,
          totalParts,
          partUrls,
        });
      }

      const presignedUrl = await storageService.createPresignedPutUrl(storageKey, mimeType, 900);
      await db.query(
        `INSERT INTO uploaded_documents (
          id, original_name, stored_filename, storage_provider, storage_key, raw_storage_key,
          file_size_bytes, mime_type, processing_status, expires_at
        ) VALUES ($1, $2, $3, 's3', $4, $4, $5, $6, 'uploading', $7)`,
        [docId, fileName, storedFilename, storageKey, sizeNum, mimeType || 'application/octet-stream', expiresAt]
      );

      return res.json({
        success: true,
        mode: 's3_put',
        documentId: docId,
        storageKey,
        presignedUrl,
      });
    }

    // Persistent backend chunked/direct mode
    const uploadId = `up_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const effectiveChunkSize = parseInt(chunkSize, 10) || 5 * 1024 * 1024;
    const totalChunks = Math.ceil(sizeNum / effectiveChunkSize);

    await db.query(
      `INSERT INTO uploaded_documents (
        id, original_name, stored_filename, storage_provider, storage_key, raw_storage_key,
        file_size_bytes, mime_type, processing_status, upload_id, total_chunks, expires_at
      ) VALUES ($1, $2, $3, 'local', $4, $4, $5, $6, 'uploading', $7, $8, $9)`,
      [docId, fileName, storedFilename, storageKey, sizeNum, mimeType || 'application/octet-stream', uploadId, totalChunks, expiresAt]
    );

    return res.json({
      success: true,
      mode: sizeNum > 20 * 1024 * 1024 ? 'backend_chunked' : 'backend_direct',
      documentId: docId,
      uploadId,
      chunkSize: effectiveChunkSize,
      totalChunks,
    });
  } catch (err) {
    logger.error('UPLOAD', 'Failed to initialize upload session', { error: err.message });
    return res.status(500).json({ success: false, message: err.message || 'Upload initialization failed.' });
  }
});

// -------------------------------------------------------------
// 2. Complete & Verify Direct-to-S3 Upload + Run Page Counting
// -------------------------------------------------------------
router.post('/complete', async (req, res) => {
  try {
    const { documentId, parts } = req.body || {};
    if (!documentId) {
      return res.status(400).json({ success: false, message: 'documentId is required.' });
    }

    const docRes = await db.query('SELECT * FROM uploaded_documents WHERE id = $1', [documentId]);
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Upload session not found.' });
    }
    const doc = docRes.rows[0];

    if (doc.upload_id && Array.isArray(parts) && parts.length > 0) {
      await storageService.completeMultipartUpload(doc.raw_storage_key, doc.upload_id, parts);
    }

    const head = await storageService.headObject(doc.raw_storage_key, 's3');
    if (!head.exists || head.size <= 0) {
      await db.query(
        "UPDATE uploaded_documents SET processing_status = 'failed', error_message = 'File was not stored in object storage.', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [documentId]
      );
      return res.status(400).json({
        success: false,
        code: 'STORAGE_VERIFICATION_FAILED',
        message: 'Upload verification failed: stored file is missing or empty.',
      });
    }

    if (doc.file_size_bytes && Number(doc.file_size_bytes) !== head.size) {
      return res.status(400).json({
        success: false,
        code: 'SIZE_MISMATCH',
        message: `Uploaded file size mismatch (expected ${doc.file_size_bytes} bytes, stored ${head.size} bytes).`,
      });
    }

    await db.query(
      "UPDATE uploaded_documents SET processing_status = 'uploaded', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [documentId]
    );

    const tempPath = path.join(
      storageService.TEMP_PROCESS_DIR,
      `verify-${doc.id}${path.extname(doc.original_name || '.bin')}`
    );
    await storageService.downloadToTempFile(doc.raw_storage_key, tempPath, 's3');

    const fileData = await processAndPersistDocument({
      documentId: doc.id,
      tempFilePath: tempPath,
      originalName: doc.original_name,
      mimeType: doc.mime_type,
      fileSizeBytes: head.size,
      alreadyInS3Key: doc.raw_storage_key,
    });

    return res.json({ success: true, file: fileData });
  } catch (err) {
    return res.status(err.status || 422).json({
      success: false,
      code: err.code || 'PROCESSING_FAILED',
      message: err.message || 'Document processing failed.',
    });
  }
});

// -------------------------------------------------------------
// 3. Abort Abandoned Upload
// -------------------------------------------------------------
router.post('/abort', async (req, res) => {
  try {
    const { documentId, uploadId } = req.body || {};
    if (documentId) {
      const docRes = await db.query('SELECT * FROM uploaded_documents WHERE id = $1', [documentId]);
      if (docRes.rows.length > 0) {
        const doc = docRes.rows[0];
        if (doc.storage_provider === 's3' && doc.upload_id) {
          await storageService.abortMultipartUpload(doc.raw_storage_key, doc.upload_id);
        }
        await db.query(
          "UPDATE uploaded_documents SET processing_status = 'expired', error_message = 'Upload aborted', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
          [documentId]
        );
      }
    }
    if (uploadId) {
      const chunkFolder = path.join(tempChunkDir, path.basename(uploadId));
      if (fs.existsSync(chunkFolder)) {
        fs.rmSync(chunkFolder, { recursive: true, force: true });
      }
    }
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to abort upload.' });
  }
});

// -------------------------------------------------------------
// 4. Direct Single File Upload (Backend Streaming + Exact Verification)
// -------------------------------------------------------------
router.post('/', (req, res) => {
  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(uploadErr.status || 400).json({
        success: false,
        code: 'UPLOAD_FAILED',
        message: uploadErr.message || 'File upload failed.',
      });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded.' });
    }

    if (req.file.size <= 0) {
      safeUnlink(req.file.path);
      return res.status(400).json({ success: false, message: 'Uploaded file is empty (0 bytes).' });
    }

    try {
      const fileData = await processAndPersistDocument({
        documentId: req.body?.documentId || null,
        tempFilePath: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSizeBytes: req.file.size,
      });

      return res.json({
        success: true,
        file: fileData,
      });
    } catch (procErr) {
      return res.status(procErr.status || 422).json({
        success: false,
        code: procErr.code || 'PROCESSING_FAILED',
        documentId: procErr.documentId || null,
        message: procErr.message || 'Document processing failed.',
      });
    }
  });
});

// -------------------------------------------------------------
// 5. Multiple File Upload (One failure does not break valid files)
// -------------------------------------------------------------
router.post('/multiple', (req, res) => {
  upload.array('files', 150)(req, res, async (err) => {
    if (err) {
      return res.status(err.status || 400).json({
        success: false,
        message: err.message || 'File upload failed.',
      });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, message: 'No files uploaded.' });
    }

    const files = [];
    const failedFiles = [];

    for (const f of req.files) {
      try {
        const fileData = await processAndPersistDocument({
          tempFilePath: f.path,
          originalName: f.originalname,
          mimeType: f.mimetype,
          fileSizeBytes: f.size,
        });
        files.push(fileData);
      } catch (procErr) {
        failedFiles.push({
          originalName: f.originalname,
          code: procErr.code || 'PROCESSING_FAILED',
          message: procErr.message,
        });
      }
    }

    if (files.length === 0) {
      return res.status(422).json({
        success: false,
        message: failedFiles[0]?.message || 'All uploaded files failed validation/processing.',
        failedFiles,
      });
    }

    return res.json({
      success: true,
      files,
      failedFiles,
    });
  });
});

// -------------------------------------------------------------
// 6. Resumable Chunked Upload (Query uploaded chunks + Upload chunk + Assemble)
// -------------------------------------------------------------
router.get('/chunk-status/:uploadId', (req, res) => {
  const safeUploadId = path.basename(req.params.uploadId || '');
  const chunkFolder = path.join(tempChunkDir, safeUploadId);
  if (!fs.existsSync(chunkFolder)) {
    return res.json({ success: true, uploadedChunks: [] });
  }
  const files = fs.readdirSync(chunkFolder);
  const uploadedChunks = files
    .map((f) => {
      const m = f.match(/^chunk_(\d+)$/);
      return m ? parseInt(m[1], 10) : null;
    })
    .filter((n) => n !== null);
  return res.json({ success: true, uploadedChunks });
});

router.post('/chunk', (req, res) => {
  upload.single('chunk')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(uploadErr.status || 400).json({
        success: false,
        message: uploadErr.message || 'Chunk upload failed.',
      });
    }

    try {
      const { uploadId, chunkIndex } = req.body;
      if (!uploadId || chunkIndex === undefined || !req.file) {
        if (req.file) safeUnlink(req.file.path);
        return res.status(400).json({ success: false, message: 'Missing chunk metadata.' });
      }

      const safeUploadId = path.basename(String(uploadId));
      const idx = parseInt(chunkIndex, 10);
      if (isNaN(idx) || idx < 0) {
        safeUnlink(req.file.path);
        return res.status(400).json({ success: false, message: 'Invalid chunkIndex.' });
      }

      const chunkFolder = path.join(tempChunkDir, safeUploadId);
      if (!fs.existsSync(chunkFolder)) {
        fs.mkdirSync(chunkFolder, { recursive: true });
      }

      const chunkTarget = path.join(chunkFolder, `chunk_${idx}`);
      fs.renameSync(req.file.path, chunkTarget);

      return res.json({ success: true, chunkIndex: idx, bytes: req.file.size });
    } catch (err) {
      if (req.file) safeUnlink(req.file.path);
      logger.error('UPLOAD', 'Failed to save chunk', { error: err.message });
      return res.status(500).json({ success: false, message: 'Failed to save upload chunk.' });
    }
  });
});

router.post('/chunk-complete', async (req, res) => {
  const { uploadId, documentId, fileName, totalChunks, mimeType, expectedSizeBytes } = req.body || {};
  const safeUploadId = path.basename(String(uploadId || ''));
  const chunkFolder = path.join(tempChunkDir, safeUploadId);

  try {
    if (!safeUploadId || !fileName || !totalChunks) {
      return res.status(400).json({ success: false, message: 'Missing upload assembly metadata.' });
    }

    if (!isSupportedFile(fileName, mimeType)) {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FORMAT',
        message: `Unsupported file format for "${fileName}".`,
      });
    }

    if (!fs.existsSync(chunkFolder)) {
      return res.status(404).json({
        success: false,
        code: 'UPLOAD_SESSION_NOT_FOUND',
        message: 'Upload session chunks not found or expired. Please retry upload.',
      });
    }

    const numChunks = parseInt(totalChunks, 10);
    for (let i = 0; i < numChunks; i++) {
      const chunkFile = path.join(chunkFolder, `chunk_${i}`);
      if (!fs.existsSync(chunkFile)) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_CHUNK',
          missingChunkIndex: i,
          message: `Upload was interrupted (missing chunk ${i + 1} of ${numChunks}).`,
        });
      }
    }

    const ext = path.extname(fileName).toLowerCase();
    const assembledPath = path.join(
      storageService.TEMP_PROCESS_DIR,
      `assembled-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`
    );

    // Stream chunks sequentially and wait until writeStream fully flushes!
    const writeStream = fs.createWriteStream(assembledPath);
    await new Promise((resolve, reject) => {
      writeStream.on('error', reject);
      writeStream.on('finish', resolve);

      (async () => {
        try {
          for (let i = 0; i < numChunks; i++) {
            const chunkFile = path.join(chunkFolder, `chunk_${i}`);
            await new Promise((resChunk, rejChunk) => {
              const rs = fs.createReadStream(chunkFile);
              rs.on('error', rejChunk);
              rs.on('end', resChunk);
              rs.pipe(writeStream, { end: false });
            });
            safeUnlink(chunkFile);
          }
          writeStream.end();
        } catch (pipeErr) {
          writeStream.destroy(pipeErr);
        }
      })();
    });

    try {
      fs.rmSync(chunkFolder, { recursive: true, force: true });
    } catch (e) {}

    const stat = fs.statSync(assembledPath);
    if (stat.size <= 0) {
      safeUnlink(assembledPath);
      return res.status(400).json({ success: false, message: 'Assembled file is empty (0 bytes).' });
    }

    if (expectedSizeBytes && Number(expectedSizeBytes) !== stat.size) {
      safeUnlink(assembledPath);
      return res.status(400).json({
        success: false,
        code: 'SIZE_MISMATCH',
        message: `Assembled file size mismatch (expected ${expectedSizeBytes} bytes, got ${stat.size} bytes).`,
      });
    }

    const fileData = await processAndPersistDocument({
      documentId: documentId || null,
      tempFilePath: assembledPath,
      originalName: fileName,
      mimeType,
      fileSizeBytes: stat.size,
    });

    return res.json({
      success: true,
      file: fileData,
    });
  } catch (err) {
    logger.error('UPLOAD', 'Chunk assembly/processing failed', {
      uploadId: safeUploadId,
      fileName,
      error: err.message,
    });
    return res.status(err.status || 422).json({
      success: false,
      code: err.code || 'CHUNK_ASSEMBLY_FAILED',
      documentId: err.documentId || documentId || null,
      message: err.message || 'Failed to assemble and process uploaded document.',
    });
  }
});

module.exports = router;
