const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { upload, uploadDir, tempChunkDir, extractPageCount } = require('../middleware/upload');
const { normalizeToPrintReadyPdf } = require('../utils/printNormalizer');

// Standard / direct file upload (single)
router.post('/', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded.' });
    }

    const filePath = req.file.path;
    let pageCount = await extractPageCount(filePath, req.file.mimetype, req.file.originalname);
    let normalizedPath = filePath;
    let isNormalized = false;

    try {
      const norm = await normalizeToPrintReadyPdf(filePath, req.file.originalname, req.file.mimetype);
      if (norm) {
        normalizedPath = norm.normalizedFilePath;
        pageCount = norm.pageCount || pageCount;
        isNormalized = norm.isNormalized;
      }
    } catch (normErr) {
      console.warn('Normalization warning:', normErr.message);
    }

    return res.json({
      success: true,
      file: {
        originalName: req.file.originalname,
        storedFilename: req.file.filename,
        filePath: normalizedPath,
        rawFilePath: req.file.path,
        fileSizeBytes: req.file.size,
        mimeType: req.file.mimetype,
        pageCount: Math.max(1, pageCount),
        isNormalized,
      },
    });
  } catch (err) {
    console.error('File Upload Error:', err);
    return res.status(500).json({ success: false, message: err.message || 'File upload failed.' });
  }
});

// Direct multiple files upload (up to 150 files/images at once)
router.post('/multiple', (req, res) => {
  upload.array('files', 150)(req, res, async (err) => {
    if (err) {
      console.error('Multiple Upload Multer Error:', err);
      return res.status(400).json({ success: false, message: err.message || 'File upload failed.' });
    }

    try {
      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ success: false, message: 'No files uploaded.' });
      }

      const results = [];
      for (const f of req.files) {
        let pageCount = await extractPageCount(f.path, f.mimetype, f.originalname);
        let normalizedPath = f.path;
        let isNormalized = false;

        try {
          const norm = await normalizeToPrintReadyPdf(f.path, f.originalname, f.mimetype);
          if (norm) {
            normalizedPath = norm.normalizedFilePath;
            pageCount = norm.pageCount || pageCount;
            isNormalized = norm.isNormalized;
          }
        } catch (normErr) {
          console.warn('Normalization warning for', f.originalname, normErr.message);
        }

        results.push({
          originalName: f.originalname,
          storedFilename: f.filename,
          filePath: normalizedPath,
          rawFilePath: f.path,
          fileSizeBytes: f.size,
          mimeType: f.mimetype,
          pageCount: Math.max(1, pageCount),
          isNormalized,
        });
      }

      return res.json({
        success: true,
        files: results,
      });
    } catch (processErr) {
      console.error('Multiple Upload Processing Error:', processErr);
      return res.status(500).json({ success: false, message: processErr.message || 'Multiple file processing failed.' });
    }
  });
});

// Chunked upload: receive chunk
router.post('/chunk', upload.single('chunk'), async (req, res) => {
  try {
    const { uploadId, chunkIndex, totalChunks } = req.body;
    if (!uploadId || chunkIndex === undefined || !req.file) {
      return res.status(400).json({ success: false, message: 'Missing chunk metadata.' });
    }

    const chunkFolder = path.join(tempChunkDir, uploadId);
    if (!fs.existsSync(chunkFolder)) {
      fs.mkdirSync(chunkFolder, { recursive: true });
    }

    const chunkTarget = path.join(chunkFolder, `chunk_${chunkIndex}`);
    fs.renameSync(req.file.path, chunkTarget);

    return res.json({ success: true, chunkIndex: parseInt(chunkIndex, 10) });
  } catch (err) {
    console.error('Upload Chunk Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save chunk.' });
  }
});

// Chunked upload: complete and assemble chunks
router.post('/chunk-complete', async (req, res) => {
  try {
    const { uploadId, fileName, totalChunks, mimeType } = req.body;
    const chunkFolder = path.join(tempChunkDir, uploadId);

    if (!fs.existsSync(chunkFolder)) {
      return res.status(404).json({ success: false, message: 'Upload session chunks not found.' });
    }

    const ext = path.extname(fileName).toLowerCase();
    const finalFilename = `doc-${Date.now()}-${Math.random().toString(36).substring(2, 8)}${ext}`;
    const finalPath = path.join(uploadDir, finalFilename);

    const writeStream = fs.createWriteStream(finalPath);

    for (let i = 0; i < parseInt(totalChunks, 10); i++) {
      const chunkFile = path.join(chunkFolder, `chunk_${i}`);
      if (!fs.existsSync(chunkFile)) {
        writeStream.end();
        return res.status(400).json({ success: false, message: `Missing chunk ${i}` });
      }
      const data = fs.readFileSync(chunkFile);
      writeStream.write(data);
      fs.unlinkSync(chunkFile); // Clean up chunk
    }

    writeStream.end();

    // Clean up folder
    fs.rmdirSync(chunkFolder);

    const stat = fs.statSync(finalPath);
    let pageCount = await extractPageCount(finalPath, mimeType, fileName);
    let normalizedPath = finalPath;
    let isNormalized = false;

    try {
      const norm = await normalizeToPrintReadyPdf(finalPath, fileName, mimeType);
      if (norm) {
        normalizedPath = norm.normalizedFilePath;
        pageCount = norm.pageCount || pageCount;
        isNormalized = norm.isNormalized;
      }
    } catch (normErr) {
      console.warn('Normalization warning for chunk file:', normErr.message);
    }

    return res.json({
      success: true,
      file: {
        originalName: fileName,
        storedFilename: finalFilename,
        filePath: normalizedPath,
        rawFilePath: finalPath,
        fileSizeBytes: stat.size,
        mimeType: mimeType || 'application/octet-stream',
        pageCount: Math.max(1, pageCount),
        isNormalized,
      },
    });
  } catch (err) {
    console.error('Chunk Assembly Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to assemble file chunks.' });
  }
});

module.exports = router;
