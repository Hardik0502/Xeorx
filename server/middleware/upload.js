const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const storageService = require('../services/storageService');
const { SUPPORTED_EXTENSIONS, countPdfPagesExact } = require('../utils/printNormalizer');

const MAX_FILE_SIZE_BYTES = (parseInt(process.env.MAX_FILE_SIZE_MB, 10) || 10240) * 1024 * 1024; // Default 10240 MB (10 GB)

const uploadDir = storageService.UPLOAD_ROOT;
const tempChunkDir = storageService.TEMP_CHUNK_DIR;

function isSupportedFile(originalName, mimeType) {
  const ext = path.extname(originalName || '').toLowerCase();
  if (SUPPORTED_EXTENSIONS.has(ext)) return true;
  if (mimeType && (mimeType === 'application/pdf' || mimeType.startsWith('image/'))) return true;
  return false;
}

// Multer Storage Configuration (streams directly to disk, never buffers whole file in RAM)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, storageService.TEMP_PROCESS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
    cb(null, `upload-${uniqueSuffix}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  // Allow chunk uploads regardless of part filename extension
  if (file.fieldname === 'chunk' || isSupportedFile(file.originalname, file.mimetype)) {
    return cb(null, true);
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  const err = new Error(
    `Unsupported file format "${ext || file.mimetype || 'unknown'}". Supported formats: PDF, DOCX, DOC, PPTX, PPT, XLSX, TXT, JPG, PNG.`
  );
  err.status = 415;
  cb(err);
};

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    fieldSize: 10 * 1024 * 1024,
  },
  fileFilter,
});

async function extractPageCount(filePath, mimeType, originalName) {
  const ext = path.extname(originalName || filePath).toLowerCase();
  if (ext === '.pdf' || mimeType === 'application/pdf') {
    const { pageCount } = await countPdfPagesExact(filePath);
    return pageCount;
  }
  return null;
}

module.exports = {
  upload,
  uploadDir,
  tempChunkDir,
  MAX_FILE_SIZE_BYTES,
  isSupportedFile,
  extractPageCount,
};
