const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { PDFDocument, PageSizes, StandardFonts, rgb } = require('pdf-lib');
const logger = require('./logger');

let mammoth = null;
try {
  mammoth = require('mammoth');
} catch (e) {
  mammoth = null;
}

const A4_WIDTH = PageSizes.A4[0]; // 595.28 pt
const A4_HEIGHT = PageSizes.A4[1]; // 841.89 pt
const MARGIN = 36; // 0.5 inch margins

const SUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.docx',
  '.doc',
  '.pptx',
  '.ppt',
  '.xlsx',
  '.xls',
  '.odt',
  '.rtf',
  '.txt',
]);

class DocumentProcessingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DocumentProcessingError';
    this.code = code;
  }
}

function findLibreOfficeBinary() {
  const candidates = [
    process.env.LIBREOFFICE_PATH,
    'soffice',
    'libreoffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    '/usr/bin/soffice',
    '/usr/bin/libreoffice',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin.includes('\\') || bin.startsWith('/')) {
      if (fs.existsSync(bin)) return bin;
    } else {
      // Check PATH
      const pathDirs = (process.env.PATH || '').split(path.delimiter);
      for (const dir of pathDirs) {
        const full = path.join(dir, process.platform === 'win32' && !bin.endsWith('.exe') ? `${bin}.exe` : bin);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return null;
}

async function convertWithLibreOffice(inputPath, outDir, timeoutMs = 120000) {
  const soffice = findLibreOfficeBinary();
  if (!soffice) {
    return null;
  }

  const profileDir = path.join(os.tmpdir(), `lo_profile_${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const profileUrl = `file:///${profileDir.replace(/\\/g, '/')}`;

  return new Promise((resolve, reject) => {
    execFile(
      soffice,
      [
        `-env:UserInstallation=${profileUrl}`,
        '--headless',
        '--nologo',
        '--nodefault',
        '--nofirststartwizard',
        '--norestore',
        '--convert-to',
        'pdf',
        '--outdir',
        outDir,
        inputPath,
      ],
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(profileDir, { recursive: true, force: true });
        } catch (cleanupErr) {}

        if (err) {
          return reject(
            new DocumentProcessingError(
              'CONVERSION_FAILED',
              `Document conversion failed: ${stderr || err.message}`
            )
          );
        }

        const expectedBase = path.basename(inputPath, path.extname(inputPath));
        const expectedPdf = path.join(outDir, `${expectedBase}.pdf`);
        if (!fs.existsSync(expectedPdf)) {
          return reject(
            new DocumentProcessingError(
              'CONVERSION_FAILED',
              'Conversion engine finished without producing a printable PDF.'
            )
          );
        }
        resolve(expectedPdf);
      }
    );
  });
}

/**
 * Reads header and trailer regions of a PDF file to validate structure without loading huge files twice.
 */
function inspectPdfStructure(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size < 20) {
    throw new DocumentProcessingError('CORRUPTED_PDF', 'PDF file is empty or too small to be valid.');
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const headLen = Math.min(1024, stat.size);
    const headBuf = Buffer.alloc(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);
    const headStr = headBuf.toString('latin1');
    if (!headStr.includes('%PDF-')) {
      throw new DocumentProcessingError('CORRUPTED_PDF', 'File is corrupted or does not have a valid PDF header.');
    }

    const tailLen = Math.min(8192, stat.size);
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, stat.size - tailLen);
    const tailStr = tailBuf.toString('latin1');
    const hasEofOrXref = tailStr.includes('%%EOF') || tailStr.includes('startxref') || tailStr.includes('/Root');
    if (!hasEofOrXref) {
      throw new DocumentProcessingError('CORRUPTED_PDF', 'PDF appears truncated or incomplete (missing EOF marker).');
    }

    return { size: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Disk-seek PDF page counter for massive PDFs (e.g. 2 GB - 6 GB+) so Node never crashes
 * trying to allocate >2 GiB Buffer via fs.readFileSync.
 */
function countLargePdfPagesBySeek(filePath, fileSize) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const readSlice = (offset, length) => {
      const safeOff = Math.max(0, Math.min(offset, fileSize));
      const safeLen = Math.max(0, Math.min(length, fileSize - safeOff));
      const buf = Buffer.alloc(safeLen);
      if (safeLen > 0) fs.readSync(fd, buf, 0, safeLen, safeOff);
      return buf;
    };

    const tailSize = Math.min(fileSize, 131072);
    const tailText = readSlice(fileSize - tailSize, tailSize).toString('latin1');
    if (tailText.includes('/Encrypt')) {
      throw new DocumentProcessingError(
        'ENCRYPTED_PDF',
        'This PDF is password-protected/encrypted. Please remove the password before uploading.'
      );
    }

    const rootMatch = tailText.match(/\/Root\s+(\d+)\s+\d+\s+R/);
    const startXrefMatch = tailText.match(/startxref\s+(\d+)/);
    if (rootMatch && startXrefMatch) {
      const xrefOffset = parseInt(startXrefMatch[1], 10);
      if (xrefOffset > 0 && xrefOffset < fileSize) {
        const xrefText = readSlice(xrefOffset, 65536).toString('latin1');
        const lines = xrefText.split(/\r?\n/);
        const objNum = parseInt(rootMatch[1], 10);
        if (lines[0]?.trim() === 'xref' && lines[1]) {
          const [firstStr] = lines[1].trim().split(/\s+/);
          const firstObj = parseInt(firstStr, 10);
          const idx = objNum - firstObj + 2;
          if (idx >= 2 && lines[idx] && lines[idx].length >= 10) {
            const rootOff = parseInt(lines[idx].slice(0, 10), 10);
            if (!Number.isNaN(rootOff) && rootOff < fileSize) {
              const catText = readSlice(rootOff, 4096).toString('latin1');
              const pagesRef = catText.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
              if (pagesRef) {
                const pagesObjId = parseInt(pagesRef[1], 10);
                const pIdx = pagesObjId - firstObj + 2;
                if (pIdx >= 2 && lines[pIdx] && lines[pIdx].length >= 10) {
                  const pOff = parseInt(lines[pIdx].slice(0, 10), 10);
                  if (!Number.isNaN(pOff) && pOff < fileSize) {
                    const pText = readSlice(pOff, 4096).toString('latin1');
                    const exactCnt = pText.match(/\/Count\s+(\d+)/);
                    if (exactCnt) {
                      const val = parseInt(exactCnt[1], 10);
                      if (Number.isInteger(val) && val >= 1) return val;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // Fallback scan on tail for uncompressed /Type /Pages .../Count N
    const matches = [...tailText.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g)]
      .map((m) => parseInt(m[1], 10))
      .filter((n) => Number.isInteger(n) && n >= 1);
    if (matches.length > 0) {
      return Math.max(...matches);
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Counts pages in a PDF using pdf-lib page tree traversal (or disk-seek for >128 MB PDFs).
 * Never returns a silent fallback of 1 for corrupted or password-locked PDFs.
 */
async function countPdfPagesExact(filePath) {
  inspectPdfStructure(filePath);

  const stat = fs.statSync(filePath);
  if (stat.size > 128 * 1024 * 1024) {
    const seekCount = countLargePdfPagesBySeek(filePath, stat.size);
    if (Number.isInteger(seekCount) && seekCount >= 1) {
      return { pageCount: seekCount, isEncryptedMetadata: false, sizeBytes: stat.size };
    }
    if (stat.size > 1536 * 1024 * 1024) {
      throw new DocumentProcessingError(
        'PDF_PAGE_COUNT_UNSUPPORTED_STREAM',
        'PDF exceeds 1.5 GB and uses compressed object streams; re-save with standard PDF/A or PDF 1.4 compatibility to count pages.'
      );
    }
  }

  // Read PDF bytes safely (note: PDFDocument.load handles 1,000+ pages cleanly in ~100-300ms)
  const fileBytes = fs.readFileSync(filePath);

  let pdfDoc;
  try {
    pdfDoc = await PDFDocument.load(fileBytes, {
      ignoreEncryption: false,
      updateMetadata: false,
    });
  } catch (err) {
    const msg = (err.message || '').toLowerCase();
    if (msg.includes('encrypt') || msg.includes('password')) {
      // Attempt loading owner-encrypted PDF (no user open password)
      try {
        pdfDoc = await PDFDocument.load(fileBytes, {
          ignoreEncryption: true,
          updateMetadata: false,
        });
      } catch (encErr) {
        throw new DocumentProcessingError(
          'ENCRYPTED_PDF',
          'This PDF is password-protected/encrypted. Please remove the password before uploading.'
        );
      }
    } else {
      throw new DocumentProcessingError(
        'CORRUPTED_PDF',
        `File is corrupted or unreadable as a PDF (${err.message}).`
      );
    }
  }

  let pageCount = 0;
  try {
    pageCount = pdfDoc.getPageCount();
  } catch (countErr) {
    throw new DocumentProcessingError(
      'PAGE_COUNT_FAILED',
      `Could not traverse PDF page tree: ${countErr.message}`
    );
  }

  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new DocumentProcessingError(
      'EMPTY_OR_ENCRYPTED_PDF',
      'Page count could not be determined (PDF has 0 readable pages or is encrypted).'
    );
  }

  // Sanity check that page 0 and last page are valid nodes (catches unreadable encrypted object streams)
  try {
    const firstPage = pdfDoc.getPage(0);
    const size = firstPage.getSize();
    if (!size || typeof size.width !== 'number' || typeof size.height !== 'number') {
      throw new Error('Invalid page dimensions');
    }
  } catch (pageErr) {
    if (pdfDoc.isEncrypted) {
      throw new DocumentProcessingError(
        'ENCRYPTED_PDF',
        'This PDF is encrypted and requires a password to read pages.'
      );
    }
    throw new DocumentProcessingError(
      'CORRUPTED_PDF',
      `PDF pages could not be read: ${pageErr.message}`
    );
  }

  return {
    pageCount,
    isEncryptedMetadata: Boolean(pdfDoc.isEncrypted),
    sizeBytes: stat.size,
  };
}

function validateImageSignature(buf, ext) {
  if (!buf || buf.length < 12) {
    throw new DocumentProcessingError('CORRUPTED_IMAGE', 'Image file is empty or corrupted.');
  }
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isBmp = buf[0] === 0x42 && buf[1] === 0x4d;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  const isTiff =
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a);

  if (!isJpeg && !isPng && !isBmp && !isWebp && !isTiff) {
    throw new DocumentProcessingError(
      'CORRUPTED_IMAGE',
      `File does not appear to be a valid image (${ext || 'unknown'}).`
    );
  }
}

async function renderLinesToPdf(lines, outputPath) {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontSize = 10.5;
  const lineHeight = 14;

  const printableWidth = A4_WIDTH - MARGIN * 2;
  const printableHeight = A4_HEIGHT - MARGIN * 2;
  const maxLinesPerPage = Math.floor(printableHeight / lineHeight);

  const wrappedLines = [];
  for (const para of lines) {
    const cleanPara = String(para || '').replace(/[^\x20-\x7E\t]/g, ' ');
    if (!cleanPara.trim()) {
      wrappedLines.push('');
      continue;
    }
    const words = cleanPara.split(/\s+/);
    let currentLine = '';
    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      const textWidth = font.widthOfTextAtSize(testLine, fontSize);
      if (textWidth > printableWidth && currentLine) {
        wrappedLines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) wrappedLines.push(currentLine);
  }

  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let lineCountOnCurrentPage = 0;

  for (const line of wrappedLines) {
    if (lineCountOnCurrentPage >= maxLinesPerPage) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      lineCountOnCurrentPage = 0;
    }

    if (line.trim()) {
      const y = A4_HEIGHT - MARGIN - lineCountOnCurrentPage * lineHeight;
      page.drawText(line, {
        x: MARGIN,
        y,
        size: fontSize,
        font,
        color: rgb(0.15, 0.15, 0.15),
      });
    }
    lineCountOnCurrentPage++;
  }

  const pdfBytes = await pdfDoc.save();
  fs.writeFileSync(outputPath, pdfBytes);
  return { pageCount: pdfDoc.getPageCount(), outputPath };
}

/**
 * Normalizes and validates any supported uploaded document into a print-ready PDF
 * and calculates its EXACT printable page count.
 * Throws DocumentProcessingError on corrupted, unsupported, or unreadable files.
 */
async function normalizeToPrintReadyPdf(filePath, originalName, mimeType) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new DocumentProcessingError('FILE_NOT_FOUND', 'Uploaded file is missing on server.');
  }

  const ext = path.extname(originalName || filePath).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw new DocumentProcessingError(
      'UNSUPPORTED_FORMAT',
      `Unsupported file format "${ext || mimeType || 'unknown'}". Supported formats: PDF, DOCX, DOC, PPTX, PPT, XLSX, TXT, JPG, PNG.`
    );
  }

  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath, path.extname(filePath));
  const normalizedPdfPath = path.join(dir, `normalized-${baseName}.pdf`);

  // 1. PDF Documents: Exact page tree extraction
  if (ext === '.pdf' || mimeType === 'application/pdf') {
    const { pageCount } = await countPdfPagesExact(filePath);
    logger.info('DOC_PROCESSOR', 'Counted PDF pages successfully', {
      fileName: originalName,
      pageCount,
    });
    return {
      normalizedFilePath: filePath,
      pageCount,
      isNormalized: true,
      type: 'pdf',
    };
  }

  // 2. Images: Validate image integrity and wrap into print-ready A4 PDF
  if (['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
    const imageBytes = fs.readFileSync(filePath);
    validateImageSignature(imageBytes, ext);

    const pdfDoc = await PDFDocument.create();
    let embeddedImage;
    try {
      if (ext === '.png' || (mimeType && mimeType.includes('png'))) {
        embeddedImage = await pdfDoc.embedPng(imageBytes);
      } else {
        try {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } catch (jpgErr) {
          embeddedImage = await pdfDoc.embedPng(imageBytes);
        }
      }
    } catch (embedErr) {
      // Try LibreOffice fallback for WEBP/BMP/TIFF if available
      const converted = await convertWithLibreOffice(filePath, dir).catch(() => null);
      if (converted && fs.existsSync(converted)) {
        const { pageCount } = await countPdfPagesExact(converted);
        return {
          normalizedFilePath: converted,
          pageCount,
          isNormalized: true,
          type: 'image',
        };
      }
      throw new DocumentProcessingError(
        'UNSUPPORTED_OR_CORRUPTED_IMAGE',
        `Could not process image "${originalName}" (${ext}). Please verify it is a valid JPG or PNG image.`
      );
    }

    const imgWidth = embeddedImage.width;
    const imgHeight = embeddedImage.height;
    const isLandscape = imgWidth > imgHeight;
    const pageWidth = isLandscape ? A4_HEIGHT : A4_WIDTH;
    const pageHeight = isLandscape ? A4_WIDTH : A4_HEIGHT;
    const page = pdfDoc.addPage([pageWidth, pageHeight]);

    const maxWidth = pageWidth - MARGIN * 2;
    const maxHeight = pageHeight - MARGIN * 2;
    const scale = Math.min(maxWidth / imgWidth, maxHeight / imgHeight, 1.0);
    const drawWidth = imgWidth * scale;
    const drawHeight = imgHeight * scale;

    page.drawImage(embeddedImage, {
      x: (pageWidth - drawWidth) / 2,
      y: (pageHeight - drawHeight) / 2,
      width: drawWidth,
      height: drawHeight,
    });

    const pdfBytes = await pdfDoc.save();
    fs.writeFileSync(normalizedPdfPath, pdfBytes);

    return {
      normalizedFilePath: normalizedPdfPath,
      pageCount: 1,
      isNormalized: true,
      type: 'image',
    };
  }

  // 3. Plain text files (.txt)
  if (ext === '.txt') {
    const rawText = fs.readFileSync(filePath, 'utf8');
    const lines = rawText.split(/\r?\n/);
    if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) {
      throw new DocumentProcessingError('EMPTY_DOCUMENT', 'Text document is empty.');
    }
    const { pageCount } = await renderLinesToPdf(lines, normalizedPdfPath);
    return {
      normalizedFilePath: normalizedPdfPath,
      pageCount,
      isNormalized: true,
      type: 'document',
    };
  }

  // 4. Office Documents (.docx, .doc, .pptx, .ppt, .xlsx, .xls, .odt, .rtf)
  if (['.docx', '.doc', '.pptx', '.ppt', '.xlsx', '.xls', '.odt', '.rtf'].includes(ext)) {
    // Prefer full-fidelity LibreOffice conversion when installed
    const libreOffice = findLibreOfficeBinary();
    if (libreOffice) {
      const convertedPdf = await convertWithLibreOffice(filePath, dir);
      const { pageCount } = await countPdfPagesExact(convertedPdf);
      if (convertedPdf !== normalizedPdfPath) {
        fs.renameSync(convertedPdf, normalizedPdfPath);
      }
      logger.info('DOC_PROCESSOR', 'Converted Office document via LibreOffice', {
        fileName: originalName,
        pageCount,
      });
      return {
        normalizedFilePath: normalizedPdfPath,
        pageCount,
        isNormalized: true,
        type: 'document',
      };
    }

    // Fallback for .docx when LibreOffice is not installed: convert cleanly with mammoth -> PDF and count exact rendered PDF pages
    if (ext === '.docx' && mammoth) {
      try {
        const result = await mammoth.extractRawText({ path: filePath });
        const text = result.value || '';
        const paragraphs = text.split('\n');
        const { pageCount } = await renderLinesToPdf(paragraphs, normalizedPdfPath);
        logger.info('DOC_PROCESSOR', 'Converted DOCX via mammoth PDF renderer', {
          fileName: originalName,
          pageCount,
        });
        return {
          normalizedFilePath: normalizedPdfPath,
          pageCount,
          isNormalized: true,
          type: 'document',
        };
      } catch (docErr) {
        throw new DocumentProcessingError(
          'CORRUPTED_DOCX',
          `Failed to process DOCX document "${originalName}": ${docErr.message}`
        );
      }
    }

    throw new DocumentProcessingError(
      'CONVERSION_ENGINE_UNAVAILABLE',
      `Processing ${ext.toUpperCase()} files requires LibreOffice on the backend server. Please upload PDF or DOCX, or install LibreOffice.`
    );
  }

  throw new DocumentProcessingError(
    'UNSUPPORTED_FORMAT',
    `Unsupported file format "${ext}".`
  );
}

module.exports = {
  SUPPORTED_EXTENSIONS,
  DocumentProcessingError,
  findLibreOfficeBinary,
  inspectPdfStructure,
  countPdfPagesExact,
  normalizeToPrintReadyPdf,
  A4_WIDTH,
  A4_HEIGHT,
};
