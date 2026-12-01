const { exec } = require('child_process');

function runPowerShell(command, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const fullCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "${command.replace(/"/g, '\\"')}"`;

    exec(fullCmd, { maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        return reject(new Error(stderr?.trim() || error.message));
      }
      try {
        const trimmed = (stdout || '').trim();
        if (!trimmed) return resolve([]);
        const parsed = JSON.parse(trimmed);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (parseError) {
        resolve([]);
      }
    });
  });
}

function classifyPortType(portName = '') {
  const port = String(portName || '').toUpperCase();
  if (port.startsWith('USB') || port.startsWith('DOT4') || port.startsWith('LPT')) {
    return 'usb';
  }
  if (port.startsWith('IP_') || port.includes('.') || port.startsWith('WSD') || port.startsWith('TCP')) {
    return 'network';
  }
  return 'auto';
}

function mapHardwareStatus(printerStatus, workOffline = false) {
  if (workOffline) {
    return { isOnline: false, status: 'offline', errorMessage: 'Printer is set to Work Offline in Windows.' };
  }
  const st = String(printerStatus || '').toLowerCase();
  // Win32_Printer numeric codes: 3 = Idle, 4 = Printing, 5 = Warmup, 7 = Offline; Get-Printer strings: Normal, Offline, Error, PaperJam, PaperOut
  if (st === '7' || st.includes('offline')) {
    return { isOnline: false, status: 'offline', errorMessage: 'Printer is offline or unplugged.' };
  }
  if (st.includes('paperjam') || st.includes('jam')) {
    return { isOnline: false, status: 'error', errorMessage: 'Paper jam detected on printer.' };
  }
  if (st.includes('paperout') || st.includes('nopaper')) {
    return { isOnline: false, status: 'error', errorMessage: 'Printer is out of paper.' };
  }
  if (st.includes('error') || st.includes('dooropen') || st.includes('notavailable')) {
    return { isOnline: false, status: 'error', errorMessage: `Printer hardware status: ${printerStatus}` };
  }
  if (st === '4' || st.includes('printing')) {
    return { isOnline: true, status: 'busy', errorMessage: null };
  }
  return { isOnline: true, status: 'idle', errorMessage: null };
}

/**
 * Discovers all Windows physical and driver-connected printers (USB, Wi-Fi, Network) on this PC.
 */
async function discoverInstalledPrinters() {
  try {
    const psCmd = `Get-CimInstance Win32_Printer | Select-Object Name, DriverName, PortName, Default, PrinterStatus, WorkOffline | ConvertTo-Json -Compress`;
    const cimPrinters = await runPowerShell(psCmd);

    if (cimPrinters && cimPrinters.length > 0) {
      return cimPrinters
        .filter((p) => p && p.Name)
        .map((p) => {
          const health = mapHardwareStatus(p.PrinterStatus, Boolean(p.WorkOffline));
          return {
            name: p.Name,
            type: classifyPortType(p.PortName),
            suggestedType: classifyPortType(p.PortName),
            driverName: p.DriverName || p.Name,
            portName: p.PortName || '',
            status: health.status,
            isOnline: health.isOnline,
            errorMessage: health.errorMessage,
            isDefault: Boolean(p.Default),
          };
        });
    }
  } catch (err) {
    console.warn('[Discovery] Win32_Printer query failed, trying Get-Printer:', err.message);
  }

  try {
    const psCmd = `Get-Printer | Select-Object Name, Type, DriverName, PortName, PrinterStatus, Shared | ConvertTo-Json -Compress`;
    const printers = await runPowerShell(psCmd);
    if (printers && printers.length > 0) {
      return printers
        .filter((p) => p && p.Name)
        .map((p) => {
          const health = mapHardwareStatus(p.PrinterStatus, false);
          return {
            name: p.Name,
            type: classifyPortType(p.PortName),
            suggestedType: classifyPortType(p.PortName),
            driverName: p.DriverName || p.Name,
            portName: p.PortName || '',
            status: health.status,
            isOnline: health.isOnline,
            errorMessage: health.errorMessage,
            isDefault: false,
          };
        });
    }
  } catch (err) {
    console.warn('[Discovery] Get-Printer failed, trying .NET GDI PrinterSettings:', err.message);
  }

  try {
    const netCmd = `Add-Type -AssemblyName System.Drawing; $def = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName; $arr = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [PSCustomObject]@{ Name = [string]$_; Default = ([string]$_ -eq $def) } }); $arr | ConvertTo-Json -Compress`;
    const netPrinters = await runPowerShell(netCmd);
    return netPrinters
      .filter((p) => p && p.Name)
      .map((p) => ({
        name: p.Name,
        type: 'auto',
        suggestedType: 'auto',
        driverName: p.Name,
        portName: 'Windows Spooler',
        status: 'idle',
        isOnline: true,
        errorMessage: null,
        isDefault: Boolean(p.Default),
      }));
  } catch (fallbackErr) {
    console.error('[Discovery] All printer discovery methods failed:', fallbackErr.message);
    return [];
  }
}

module.exports = {
  discoverInstalledPrinters,
  runPowerShell,
  mapHardwareStatus,
  classifyPortType,
};
