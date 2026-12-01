const path = require('path');
const fs = require('fs');
const { runPowerShell } = require('../discovery/printerDiscovery');
const { checkPrinterHealth } = require('../monitoring/spoolerMonitor');

let ptp = null;
try {
  ptp = require('pdf-to-printer');
} catch (e) {
  ptp = null;
}

/**
 * Sends a print-ready PDF file directly to the specified Windows printer driver.
 * Never reports fake success when the printer is missing, offline, or spooling fails.
 */
async function printDocument(filePath, printerName, settings = {}) {
  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Print file does not exist: ${absolutePath}`);
  }

  const stat = fs.statSync(absolutePath);
  if (stat.size <= 0) {
    throw new Error('Downloaded print file is empty (0 bytes).');
  }

  if (!printerName) {
    throw new Error('Target Windows printer name is missing.');
  }

  // Verify real hardware/driver health before sending to spooler
  const health = await checkPrinterHealth(printerName);
  if (!health.installed) {
    throw new Error(health.errorMessage || `Printer "${printerName}" is not installed on this Windows PC.`);
  }
  if (!health.online) {
    throw new Error(health.errorMessage || `Printer "${printerName}" is currently offline or in an error state.`);
  }

  const copies = Math.max(1, parseInt(settings.copies, 10) || 1);
  const pages = settings.pageSelection && settings.pageSelection !== 'all' ? settings.pageSelection : undefined;
  const paperSize = settings.paperSize || 'A4';

  console.log(
    `[Spooler] Submitting to "${printerName}": ${path.basename(filePath)} (Copies: ${copies}, Pages: ${pages || 'All'}, Size: ${paperSize})`
  );

  // Method 1: Primary PDF Spooling via pdf-to-printer (SumatraPDF engine)
  if (ptp && typeof ptp.print === 'function') {
    const ptpOptions = {
      printer: printerName,
      copies,
    };
    if (pages) ptpOptions.pages = pages;
    if (paperSize) ptpOptions.paperSize = paperSize;

    await ptp.print(absolutePath, ptpOptions);
    console.log(`[Spooler] Accepted by Windows Print Spooler via pdf-to-printer.`);
    return { success: true, method: 'pdf-to-printer' };
  }

  // Method 2: Native Windows PowerShell PrintTo
  const escapedFile = absolutePath.replace(/'/g, "''");
  const escapedPrinter = printerName.replace(/'/g, "''");
  const cmd = `Start-Process -FilePath '${escapedFile}' -Verb PrintTo -ArgumentList '${escapedPrinter}' -PassThru | Select-Object -ExpandProperty Id`;

  const processId = await runPowerShell(cmd, 30000);
  console.log(`[Spooler] Dispatched via Windows PrintTo.`);
  return { success: true, method: 'powershell-printto', processId };
}

module.exports = {
  printDocument,
};
