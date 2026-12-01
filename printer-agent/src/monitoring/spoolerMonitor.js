const { runPowerShell, mapHardwareStatus } = require('../discovery/printerDiscovery');

async function getSpoolerJobs(printerName) {
  try {
    const escaped = String(printerName).replace(/'/g, "''");
    const psCmd = `Get-PrintJob -PrinterName '${escaped}' -ErrorAction SilentlyContinue | Select-Object Id, DocumentName, JobStatus, TotalPages, PagesPrinted | ConvertTo-Json -Compress`;
    return await runPowerShell(psCmd);
  } catch (err) {
    return [];
  }
}

/**
 * Checks real Windows printer availability before spooling a job.
 */
async function checkPrinterHealth(printerName) {
  try {
    const escaped = String(printerName).replace(/'/g, "''");
    const psCmd = `Get-CimInstance Win32_Printer -Filter "Name='${escaped}'" | Select-Object Name, PrinterStatus, WorkOffline, PortName | ConvertTo-Json -Compress`;
    const res = await runPowerShell(psCmd);
    const p = Array.isArray(res) ? res[0] : res;

    if (!p || !p.Name) {
      return {
        installed: false,
        online: false,
        status: 'not_installed',
        errorMessage: `Printer "${printerName}" is not installed in Windows Printers & Scanners.`,
      };
    }

    const mapped = mapHardwareStatus(p.PrinterStatus, Boolean(p.WorkOffline));
    return {
      installed: true,
      online: mapped.isOnline,
      status: mapped.status,
      portName: p.PortName || '',
      errorMessage: mapped.errorMessage,
    };
  } catch (err) {
    // Fallback to .NET PrinterSettings existence check if WMI/CIM is restricted
    try {
      const escaped = String(printerName).replace(/'/g, "''");
      const netCmd = `Add-Type -AssemblyName System.Drawing; $found = [System.Drawing.Printing.PrinterSettings]::InstalledPrinters -contains '${escaped}'; [PSCustomObject]@{ Found = $found } | ConvertTo-Json -Compress`;
      const netRes = await runPowerShell(netCmd);
      const item = Array.isArray(netRes) ? netRes[0] : netRes;
      if (item && item.Found) {
        return { installed: true, online: true, status: 'idle', portName: 'Windows Spooler', errorMessage: null };
      }
      return {
        installed: false,
        online: false,
        status: 'not_installed',
        errorMessage: `Printer "${printerName}" is not installed in Windows Printers & Scanners.`,
      };
    } catch (netErr) {
      return {
        installed: false,
        online: false,
        status: 'error',
        errorMessage: `Could not query Windows Print Spooler for "${printerName}": ${err.message}`,
      };
    }
  }
}

module.exports = {
  getSpoolerJobs,
  checkPrinterHealth,
};
