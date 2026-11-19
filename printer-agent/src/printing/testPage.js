const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');

/**
 * Generates an official Yash Xerox printer calibration & test page.
 */
async function generateTestPdf(printerName, outputPath) {
  const pdfDoc = await PDFDocument.create();
  // Standard A4: 595.28 x 841.89 points
  const page = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();

  const fontHelvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontHelveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // Olive branding colors
  const primaryOlive = rgb(101 / 255, 115 / 255, 74 / 255);
  const darkOlive = rgb(66 / 255, 77 / 255, 50 / 255);
  const textDark = rgb(41 / 255, 43 / 255, 37 / 255);
  const borderGrey = rgb(229 / 255, 225 / 255, 214 / 255);

  // Header Banner
  page.drawRectangle({
    x: 40,
    y: height - 100,
    width: width - 80,
    height: 60,
    color: primaryOlive,
  });

  page.drawText('YASH XEROX', {
    x: 60,
    y: height - 72,
    size: 24,
    font: fontHelveticaBold,
    color: rgb(1, 1, 1),
  });

  page.drawText('PRINTER VERIFICATION & ALIGNMENT TEST PAGE', {
    x: 60,
    y: height - 90,
    size: 10,
    font: fontHelvetica,
    color: rgb(0.9, 0.92, 0.85),
  });

  // Border Frame
  page.drawRectangle({
    x: 40,
    y: 40,
    width: width - 80,
    height: height - 150,
    borderColor: borderGrey,
    borderWidth: 1.5,
  });

  // Metadata details
  const detailsY = height - 140;
  page.drawText('DEVICE INFORMATION', {
    x: 60,
    y: detailsY,
    size: 14,
    font: fontHelveticaBold,
    color: darkOlive,
  });

  const infoLines = [
    `Target Printer: ${printerName}`,
    `Connection: Windows Spooler Interface`,
    `Agent Hostname: ${require('os').hostname()}`,
    `Test Timestamp: ${new Date().toLocaleString('en-IN')}`,
    `Status: Real Physical Automation Channel Operational`,
  ];

  infoLines.forEach((line, idx) => {
    page.drawText(line, {
      x: 60,
      y: detailsY - 25 - idx * 18,
      size: 11,
      font: fontHelvetica,
      color: textDark,
    });
  });

  // Alignment Target & Test Boxes
  const boxY = detailsY - 140;
  page.drawText('PRINT QUALITY & COLOR ALIGNMENT', {
    x: 60,
    y: boxY,
    size: 14,
    font: fontHelveticaBold,
    color: darkOlive,
  });

  // Draw 4 calibration swatches
  const swatches = [
    { label: 'Black 100%', color: rgb(0, 0, 0) },
    { label: 'Dark Olive', color: darkOlive },
    { label: 'Primary Olive', color: primaryOlive },
    { label: 'Grey 50%', color: rgb(0.5, 0.5, 0.5) },
  ];

  swatches.forEach((s, idx) => {
    const swX = 60 + idx * 115;
    page.drawRectangle({
      x: swX,
      y: boxY - 60,
      width: 95,
      height: 40,
      color: s.color,
    });
    page.drawText(s.label, {
      x: swX,
      y: boxY - 75,
      size: 9,
      font: fontHelvetica,
      color: textDark,
    });
  });

  // Bottom Instructions & Signature
  page.drawText('Yash Xerox — Digital Ordering & Multi-Printer Automation System', {
    x: 60,
    y: 60,
    size: 9,
    font: fontHelvetica,
    color: textDark,
  });

  const pdfBytes = await pdfDoc.save();
  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outputPath, pdfBytes);

  return outputPath;
}

module.exports = {
  generateTestPdf,
};
