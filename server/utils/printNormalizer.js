const path = require('path');
const fs = require('fs');
const { PDFDocument, PageSizes, StandardFonts, rgb } = require('pdf-lib');
let mammoth;
try {
  mammoth = require('mammoth');
} catch (e) {
  mammoth = null;
}

const A4_WIDTH = PageSizes.A4[0]; // 595.28 pt
const A4_HEIGHT = PageSizes.A4[1]; // 841.89 pt
const MARGIN = 36; // 0.5 inch margins

/**
 * Normalizes any uploaded file into a print-ready A4 PDF.
 * Converts raw photos (JPG, PNG, WEBP) and Word documents (DOCX) into standard A4 PDF pages.
 */
async function normalizeToPrintReadyPdf(filePath, originalName, mimeType) {
  const ext = path.extname(originalName || filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath, ext);
  const normalizedPdfPath = path.join(dir, `normalized-${baseName}.pdf`);

  // 1. PDF Documents: Extract exact page count
  if (ext === '.pdf' || mimeType === 'application/pdf') {
    try {
      const fileBytes = fs.readFileSync(filePath);
      const pdfDoc = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
      const pageCount = pdfDoc.getPageCount();
      return {
        normalizedFilePath: filePath,
        pageCount: Math.max(1, pageCount),
        isNormalized: true,
        type: 'pdf',
      };
    } catch (pdfErr) {
      console.warn(`[Normalizer] Warning reading PDF ${filePath}:`, pdfErr.message);
      return {
        normalizedFilePath: filePath,
        pageCount: 1,
        isNormalized: false,
        type: 'pdf',
      };
    }
  }

  // 2. Images (JPG, JPEG, PNG, WEBP): Wrap into standard A4 PDF
  if (['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff'].includes(ext) || (mimeType && mimeType.startsWith('image/'))) {
    try {
      const pdfDoc = await PDFDocument.create();
      const imageBytes = fs.readFileSync(filePath);
      let embeddedImage;

      if (ext === '.png' || (mimeType && mimeType.includes('png'))) {
        embeddedImage = await pdfDoc.embedPng(imageBytes);
      } else {
        // Try JPG embedding (works for JPG, JPEG)
        try {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } catch (embedJpgErr) {
          // If fail, try PNG fallback
          try {
            embeddedImage = await pdfDoc.embedPng(imageBytes);
          } catch (pngErr) {
            throw new Error('Unsupported image encoding for PDF conversion');
          }
        }
      }

      const imgWidth = embeddedImage.width;
      const imgHeight = embeddedImage.height;

      // Determine orientation based on image aspect ratio
      const isLandscape = imgWidth > imgHeight;
      const pageWidth = isLandscape ? A4_HEIGHT : A4_WIDTH;
      const pageHeight = isLandscape ? A4_WIDTH : A4_HEIGHT;

      const page = pdfDoc.addPage([pageWidth, pageHeight]);

      // Calculate scaled dimensions fitting within margins
      const maxWidth = pageWidth - (MARGIN * 2);
      const maxHeight = pageHeight - (MARGIN * 2);
      const scale = Math.min(maxWidth / imgWidth, maxHeight / imgHeight, 1.0);

      const drawWidth = imgWidth * scale;
      const drawHeight = imgHeight * scale;

      // Center image on the A4 page
      const x = (pageWidth - drawWidth) / 2;
      const y = (pageHeight - drawHeight) / 2;

      page.drawImage(embeddedImage, {
        x,
        y,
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
    } catch (imgErr) {
      console.warn(`[Normalizer] Could not wrap image to PDF ${filePath}:`, imgErr.message);
      return {
        normalizedFilePath: filePath,
        pageCount: 1,
        isNormalized: false,
        type: 'image',
      };
    }
  }

  // 3. Word Documents (.docx, .doc): Render text to clean A4 PDF
  if (ext === '.docx' || ext === '.doc') {
    if (mammoth && ext === '.docx') {
      try {
        const result = await mammoth.extractRawText({ path: filePath });
        const text = result.value || '';

        const pdfDoc = await PDFDocument.create();
        const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
        const fontSize = 10.5;
        const lineHeight = 14;

        const printableWidth = A4_WIDTH - (MARGIN * 2);
        const printableHeight = A4_HEIGHT - (MARGIN * 2);
        const maxLinesPerPage = Math.floor(printableHeight / lineHeight);

        // Break text into wrapped lines
        const paragraphs = text.split('\n');
        const lines = [];

        for (const para of paragraphs) {
          if (!para.trim()) {
            lines.push('');
            continue;
          }
          const words = para.split(' ');
          let currentLine = '';
          for (const word of words) {
            const testLine = currentLine ? `${currentLine} ${word}` : word;
            const textWidth = font.widthOfTextAtSize(testLine, fontSize);
            if (textWidth > printableWidth && currentLine) {
              lines.push(currentLine);
              currentLine = word;
            } else {
              currentLine = testLine;
            }
          }
          if (currentLine) lines.push(currentLine);
        }

        // Paginate lines onto A4 pages
        let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
        let lineCountOnCurrentPage = 0;
        let totalPages = 1;

        for (const line of lines) {
          if (lineCountOnCurrentPage >= maxLinesPerPage) {
            page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
            lineCountOnCurrentPage = 0;
            totalPages++;
          }

          if (line.trim()) {
            const y = A4_HEIGHT - MARGIN - (lineCountOnCurrentPage * lineHeight);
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
        fs.writeFileSync(normalizedPdfPath, pdfBytes);

        return {
          normalizedFilePath: normalizedPdfPath,
          pageCount: Math.max(1, totalPages),
          isNormalized: true,
          type: 'document',
        };
      } catch (docErr) {
        console.warn(`[Normalizer] Warning rendering docx ${filePath}:`, docErr.message);
      }
    }

    return {
      normalizedFilePath: filePath,
      pageCount: 1,
      isNormalized: false,
      type: 'document',
    };
  }

  // Fallback for any other file type
  return {
    normalizedFilePath: filePath,
    pageCount: 1,
    isNormalized: false,
    type: 'generic',
  };
}

module.exports = {
  normalizeToPrintReadyPdf,
  A4_WIDTH,
  A4_HEIGHT,
};
