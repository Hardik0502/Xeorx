const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { PDFDocument } = require('pdf-lib');

const uploadDir = path.join(__dirname, '..', 'uploads');
const tempChunkDir = path.join(uploadDir, 'chunks');

if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
if (!fs.existsSync(tempChunkDir)) {
  fs.mkdirSync(tempChunkDir, { recursive: true });
}

// Multer Storage Configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
    cb(null, `doc-${uniqueSuffix}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  // Accept all documents and photos without restriction
  cb(null, true);
};

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 * 1024, // 10 GB (effectively unlimited)
    fieldSize: 100 * 1024 * 1024,
  },
  fileFilter,
});

/**
 * Safely extracts page count from an uploaded file.
 * Returns 1 for images, accurate count for PDFs.
 */
async function extractPageCount(filePath, mimeType, originalName) {
  const ext = path.extname(originalName || filePath).toLowerCase();

  if (ext === '.pdf' || mimeType === 'application/pdf') {
    try {
      const fileBytes = fs.readFileSync(filePath);
      // Load without full rendering or font parsing for fast memory-efficient page extraction
      const pdfDoc = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
      const pages = pdfDoc.getPageCount();
      return Math.max(1, pages);
    } catch (err) {
      console.warn(`[Page Extract Warning] Could not parse PDF ${filePath}:`, err.message);
      // Fallback: fast regex search for /Type /Page
      try {
        const buffer = fs.readFileSync(filePath);
        const matches = buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g);
        if (matches && matches.length > 0) {
          return matches.length;
        }
      } catch (regexErr) {
        // Ignored
      }
      return 1;
    }
  }

  // Non-PDF (JPG, PNG, etc.) are 1 page per image
  return 1;
}

module.exports = {
  upload,
  uploadDir,
  tempChunkDir,
  extractPageCount,
};
