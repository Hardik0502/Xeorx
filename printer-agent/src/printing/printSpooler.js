const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const { runPowerShell } = require('../discovery/printerDiscovery');

let ptp = null;
try {
  ptp = require('pdf-to-printer');
} catch (e) {
  // Ignored, will use native PowerShell
}

/**
 * Sends a PDF file directly to the specified Windows printer driver.
 */
async function printDocument(filePath, printerName, settings = {}) {
  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`File to print does not exist: ${absolutePath}`);
  }

  const copies = parseInt(settings.copies, 10) || 1;
  const pages = settings.pageSelection && settings.pageSelection !== 'all' ? settings.pageSelection : undefined;
  const paperSize = settings.paperSize || 'A4';

  console.log(`[Spooler] Submitting to "${printerName}": ${path.basename(filePath)} (Copies: ${copies}, Pages: ${pages || 'All'}, Size: ${paperSize})`);

  // Method 1: Try pdf-to-printer if available
  if (ptp && typeof ptp.print === 'function') {
    try {
      const ptpOptions = {
        printer: printerName,
        copies,
      };
      if (pages) ptpOptions.pages = pages;
      if (paperSize) ptpOptions.paperSize = paperSize;

      await ptp.print(absolutePath, ptpOptions);
      console.log(`[Spooler] Successfully spooled via pdf-to-printer.`);
      return { success: true, method: 'pdf-to-printer' };
    } catch (ptpErr) {
      console.warn(`[Spooler] pdf-to-printer failed, trying native Windows PrintTo:`, ptpErr.message);
    }
  }

  // Method 2: Native Windows PowerShell PrintTo
  return new Promise((resolve, reject) => {
    const escapedFile = absolutePath.replace(/"/g, '`"');
    const escapedPrinter = printerName.replace(/"/g, '`"');

    // Run PrintTo verb via PowerShell
    const cmd = `Start-Process -FilePath "${escapedFile}" -Verb PrintTo -ArgumentList "${escapedPrinter}" -PassThru | Select-Object -ExpandProperty Id`;

    runPowerShell(cmd)
      .then((res) => {
        console.log(`[Spooler] Successfully dispatched via Windows PrintTo cmdlet.`);
        resolve({ success: true, method: 'powershell-printto', processId: res });
      })
      .catch((psErr) => {
        // Method 3: rundll32 printui.dll
        console.warn(`[Spooler] PrintTo failed, trying printui fallback:`, psErr.message);
        const fallbackCmd = `rundll32.exe printui.dll,PrintUIEntry /k /n "${printerName}"`;
        exec(fallbackCmd, (fbErr) => {
          if (fbErr) {
            reject(new Error(`Failed to print document: ${psErr.message}`));
          } else {
            resolve({ success: true, method: 'printui' });
          }
        });
      });
  });
}

module.exports = {
  printDocument,
};
