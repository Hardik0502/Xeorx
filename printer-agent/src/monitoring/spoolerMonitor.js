const { runPowerShell } = require('../discovery/printerDiscovery');

/**
 * Checks active spooler jobs for a specific printer.
 */
async function getSpoolerJobs(printerName) {
  try {
    const escaped = printerName.replace(/"/g, '`"');
    const psCmd = `Get-PrintJob -PrinterName "${escaped}" -ErrorAction SilentlyContinue | Select-Object Id, DocumentName, JobStatus, TotalPages, PagesPrinted | ConvertTo-Json -Compress`;
    const jobs = await runPowerShell(psCmd);
    return jobs;
  } catch (err) {
    return [];
  }
}

/**
 * Checks detailed device status for paper jam, low paper, offline.
 */
async function checkPrinterHealth(printerName) {
  try {
    const escaped = printerName.replace(/"/g, '`"');
    const psCmd = `Get-Printer -Name "${escaped}" -ErrorAction SilentlyContinue | Select-Object PrinterStatus, PortName | ConvertTo-Json -Compress`;
    const res = await runPowerShell(psCmd);
    const p = Array.isArray(res) ? res[0] : res;
    if (!p) return { online: false, status: 'offline' };

    const statusStr = (p.PrinterStatus || '').toString().toLowerCase();
    const isError = statusStr.includes('error') || statusStr.includes('paperjam') || statusStr.includes('offline');

    return {
      online: !isError,
      status: isError ? 'error' : 'normal',
      details: p.PrinterStatus,
    };
  } catch (err) {
    return { online: true, status: 'normal' };
  }
}

module.exports = {
  getSpoolerJobs,
  checkPrinterHealth,
};
