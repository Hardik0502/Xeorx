const { exec } = require('child_process');

/**
 * Executes a PowerShell command and returns the parsed JSON output.
 */
function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    // Encapsulate command with ConvertTo-Json -Compress
    const fullCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "${command}"`;

    exec(fullCmd, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        return reject(error);
      }
      try {
        const trimmed = stdout.trim();
        if (!trimmed) return resolve([]);
        const parsed = JSON.parse(trimmed);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (parseError) {
        // Fallback line parsing
        resolve([]);
      }
    });
  });
}

/**
 * Discovers all Windows physical and driver-connected printers on this machine.
 */
async function discoverInstalledPrinters() {
  try {
    const psCmd = `Get-Printer | Select-Object Name, Type, DriverName, PortName, PrinterStatus, Shared | ConvertTo-Json -Compress`;
    const printers = await runPowerShell(psCmd);

    return printers.map((p) => ({
      name: p.Name,
      type: p.Type || 'Local',
      driverName: p.DriverName,
      portName: p.PortName,
      status: p.PrinterStatus === 'Normal' || p.PrinterStatus === 0 ? 'idle' : 'busy',
      isDefault: false,
    }));
  } catch (err) {
    console.warn('[Discovery] Get-Printer failed, trying CIM Win32_Printer fallback:', err.message);
    try {
      const cimCmd = `Get-CimInstance Win32_Printer | Select-Object Name, Default, PrinterStatus, PortName | ConvertTo-Json -Compress`;
      const cimPrinters = await runPowerShell(cimCmd);
      return cimPrinters.map((p) => ({
        name: p.Name,
        type: 'Local',
        portName: p.PortName,
        status: 'idle',
        isDefault: Boolean(p.Default),
      }));
    } catch (cimErr) {
      console.error('[Discovery] Both printer queries failed:', cimErr);
      return [];
    }
  }
}

module.exports = {
  discoverInstalledPrinters,
  runPowerShell,
};
