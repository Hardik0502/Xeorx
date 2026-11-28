const crypto = require('crypto');
const db = require('../database/db');
const { generatePairingCode } = require('../utils/tokenGenerator');
const socketHandler = require('../sockets/socketHandler');

// 1. Get all registered printers with live queue status
async function getPrinters(req, res) {
  try {
    const printersRes = await db.query(`
      SELECT p.*,
             (SELECT COUNT(*) FROM print_jobs pj WHERE pj.printer_id = p.id AND pj.status = 'queued') AS queued_jobs_count,
             (SELECT json_build_object(
                'jobId', pj.id,
                'orderId', pj.order_id,
                'documentId', pj.order_document_id,
                'status', pj.status,
                'startedAt', pj.started_at
              )
              FROM print_jobs pj
              WHERE pj.printer_id = p.id AND pj.status IN ('spooling', 'printing')
              LIMIT 1
             ) AS current_job
      FROM printers p
      ORDER BY p.is_default DESC, p.created_at ASC
    `);

    // Parse capabilities and supported_sizes
    const printers = printersRes.rows.map(p => {
      let caps = { bw: true, colour: true, duplex: true, sizes: ['A4', 'A3', 'A5', 'Legal'] };
      if (typeof p.capabilities === 'string') {
        try {
          caps = JSON.parse(p.capabilities);
        } catch (e) {}
      } else if (p.capabilities) {
        caps = p.capabilities;
      }

      let supportedSizes = ['A4', 'A3', 'Legal', 'A5'];
      if (typeof p.supported_sizes === 'string') {
        try {
          supportedSizes = JSON.parse(p.supported_sizes);
        } catch (e) {}
      } else if (Array.isArray(p.supported_sizes)) {
        supportedSizes = p.supported_sizes;
      }

      return {
        ...p,
        capabilities: caps,
        supported_sizes: supportedSizes,
        is_default_bw: Boolean(p.is_default_bw),
        is_default_colour: Boolean(p.is_default_colour),
        role: p.role || 'both',
      };
    });

    return res.json({ success: true, printers });
  } catch (err) {
    console.error('Get Printers Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve printers.' });
  }
}

// 2. Add / Register a Printer
async function addPrinter(req, res) {
  try {
    const {
      name,
      model,
      connectionType,
      windowsPrinterName,
      isDefault,
      ppmSpeed,
      capabilities,
      isDefaultBw,
      isDefaultColour,
      role,
      supportedSizes
    } = req.body;

    if (!name || !windowsPrinterName) {
      return res.status(400).json({
        success: false,
        message: 'Printer Name and Windows System Printer Name are required.',
      });
    }

    // If setting as global default, clear existing default
    if (isDefault) {
      await db.query('UPDATE printers SET is_default = FALSE');
    }
    // If setting as default B&W printer, clear existing default B&W
    if (isDefaultBw) {
      await db.query('UPDATE printers SET is_default_bw = FALSE');
    }
    // If setting as default Colour printer, clear existing default Colour
    if (isDefaultColour) {
      await db.query('UPDATE printers SET is_default_colour = FALSE');
    }

    const capsStr = typeof capabilities === 'object' ? JSON.stringify(capabilities) : (capabilities || '{}');
    const sizesStr = Array.isArray(supportedSizes)
      ? JSON.stringify(supportedSizes)
      : (typeof supportedSizes === 'string' ? supportedSizes : JSON.stringify(['A4', 'A3', 'Legal', 'A5']));

    const insertRes = await db.query(`
      INSERT INTO printers (
        name, model, connection_type, windows_printer_name, status, is_default, is_online, ppm_speed, capabilities,
        is_default_bw, is_default_colour, role, supported_sizes
      ) VALUES ($1, $2, $3, $4, 'idle', $5, TRUE, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      name.trim(),
      model ? model.trim() : 'Standard Printer',
      connectionType || 'windows_driver',
      windowsPrinterName.trim(),
      isDefault ? true : false,
      parseInt(ppmSpeed, 10) || 20,
      capsStr,
      isDefaultBw ? true : false,
      isDefaultColour ? true : false,
      role || 'both',
      sizesStr
    ]);

    const newPrinter = insertRes.rows[0];

    // Broadcast to owner dashboard
    const io = socketHandler.getIO();
    if (io) io.to('owner_room').emit('printers:updated', { printer: newPrinter });

    return res.status(201).json({
      success: true,
      printer: newPrinter,
      message: `Printer "${newPrinter.name}" registered successfully.`,
    });
  } catch (err) {
    console.error('Add Printer Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to add printer.' });
  }
}

// 3. Update Printer
async function updatePrinter(req, res) {
  try {
    const { id } = req.params;
    const {
      name,
      model,
      connectionType,
      windowsPrinterName,
      isDefault,
      ppmSpeed,
      capabilities,
      status,
      isOnline,
      isDefaultBw,
      isDefaultColour,
      role,
      supportedSizes
    } = req.body;

    if (isDefault) {
      await db.query('UPDATE printers SET is_default = FALSE WHERE id != $1', [id]);
    }
    if (isDefaultBw) {
      await db.query('UPDATE printers SET is_default_bw = FALSE WHERE id != $1', [id]);
    }
    if (isDefaultColour) {
      await db.query('UPDATE printers SET is_default_colour = FALSE WHERE id != $1', [id]);
    }

    const capsStr = typeof capabilities === 'object' ? JSON.stringify(capabilities) : undefined;
    const sizesStr = Array.isArray(supportedSizes)
      ? JSON.stringify(supportedSizes)
      : (typeof supportedSizes === 'string' ? supportedSizes : undefined);

    await db.query(`
      UPDATE printers
      SET name = COALESCE($2, name),
          model = COALESCE($3, model),
          connection_type = COALESCE($4, connection_type),
          windows_printer_name = COALESCE($5, windows_printer_name),
          is_default = COALESCE($6, is_default),
          ppm_speed = COALESCE($7, ppm_speed),
          capabilities = COALESCE($8, capabilities),
          status = COALESCE($9, status),
          is_online = COALESCE($10, is_online),
          is_default_bw = COALESCE($11, is_default_bw),
          is_default_colour = COALESCE($12, is_default_colour),
          role = COALESCE($13, role),
          supported_sizes = COALESCE($14, supported_sizes),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [
      id,
      name,
      model,
      connectionType,
      windowsPrinterName,
      isDefault,
      ppmSpeed,
      capsStr,
      status,
      isOnline,
      isDefaultBw,
      isDefaultColour,
      role,
      sizesStr
    ]);

    const updatedRes = await db.query('SELECT * FROM printers WHERE id = $1', [id]);

    const io = socketHandler.getIO();
    if (io) io.to('owner_room').emit('printers:updated', { printerId: id });

    return res.json({
      success: true,
      printer: updatedRes.rows[0],
      message: 'Printer updated successfully.',
    });
  } catch (err) {
    console.error('Update Printer Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update printer.' });
  }
}

// 4. Disconnect / Remove Printer
async function deletePrinter(req, res) {
  try {
    const { id } = req.params;

    // Check if there are active jobs printing
    const activeJobs = await db.query(
      "SELECT id FROM print_jobs WHERE printer_id = $1 AND status IN ('spooling', 'printing')",
      [id]
    );

    if (activeJobs.rows.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Cannot remove printer while it is currently printing an active job.',
      });
    }

    // Reassign waiting jobs in queue to another printer if available
    const fallbackPrinter = await db.query('SELECT id FROM printers WHERE id != $1 AND is_online = TRUE LIMIT 1', [id]);
    if (fallbackPrinter.rows.length > 0) {
      await db.query('UPDATE print_jobs SET printer_id = $2 WHERE printer_id = $1 AND status = \'queued\'', [id, fallbackPrinter.rows[0].id]);
      await db.query('UPDATE printer_job_queue SET printer_id = $2 WHERE printer_id = $1 AND status = \'waiting\'', [id, fallbackPrinter.rows[0].id]);
    }

    // Delete printer (historical jobs preserve printer_id as set null or retain)
    await db.query('DELETE FROM printers WHERE id = $1', [id]);

    const io = socketHandler.getIO();
    if (io) io.to('owner_room').emit('printers:updated', { removedId: id });

    return res.json({ success: true, message: 'Printer disconnected and removed.' });
  } catch (err) {
    console.error('Delete Printer Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to delete printer.' });
  }
}

// 5. Generate Secure Pairing Code for Windows Printer Agent
async function generatePairing(req, res) {
  try {
    const code = generatePairingCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Create printer agent record
    const pairingToken = 'agt_' + crypto.randomBytes(24).toString('hex');
    const agentRes = await db.query(
      'INSERT INTO printer_agents (agent_name, pairing_token, is_paired) VALUES ($1, $2, FALSE) RETURNING id',
      ['Windows Print Host', pairingToken]
    );

    await db.query(
      'INSERT INTO device_pairing (pairing_code, expires_at, is_used, agent_id) VALUES ($1, $2, FALSE, $3)',
      [code, expiresAt, agentRes.rows[0].id]
    );

    return res.json({
      success: true,
      pairingCode: code,
      expiresAt,
      message: 'Pairing code generated. Enter this in the Yash Xerox Windows Printer Agent.',
    });
  } catch (err) {
    console.error('Generate Pairing Code Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to generate pairing code.' });
  }
}

// 6. Windows Printer Agent Claims Pairing Code
async function claimPairing(req, res) {
  try {
    const { pairingCode, machineName } = req.body;

    if (!pairingCode) {
      return res.status(400).json({ success: false, message: 'Pairing code is required.' });
    }

    const pairRes = await db.query(`
      SELECT dp.*, pa.pairing_token
      FROM device_pairing dp
      JOIN printer_agents pa ON dp.agent_id = pa.id
      WHERE dp.pairing_code = $1 AND dp.is_used = FALSE AND dp.expires_at > CURRENT_TIMESTAMP
    `, [pairingCode.trim().toUpperCase()]);

    if (pairRes.rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired pairing code. Please generate a new code from the dashboard.',
      });
    }

    const record = pairRes.rows[0];

    // Mark as used
    await db.query('UPDATE device_pairing SET is_used = TRUE WHERE id = $1', [record.id]);
    await db.query(`
      UPDATE printer_agents
      SET is_paired = TRUE, is_active = TRUE, machine_name = $2, last_heartbeat_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [record.agent_id, machineName || 'Windows Host']);

    return res.json({
      success: true,
      agentId: record.agent_id,
      pairingToken: record.pairing_token,
      message: 'Successfully paired with Yash Xerox Cloud Engine.',
    });
  } catch (err) {
    console.error('Claim Pairing Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to pair device.' });
  }
}

// 7. Test Print Trigger
async function triggerTestPrint(req, res) {
  try {
    const { id } = req.params;
    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [id]);

    if (printerRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer not found.' });
    }

    const printer = printerRes.rows[0];
    socketHandler.sendTestPrint(printer.windows_printer_name);

    return res.json({
      success: true,
      message: `Test print instruction sent to "${printer.name}" (${printer.windows_printer_name}).`,
    });
  } catch (err) {
    console.error('Test Print Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to trigger test print.' });
  }
}

// 8. Discover System / Windows Connected Printers
async function getSystemPrinters(req, res) {
  try {
    const { type } = req.query; // 'usb', 'wifi', 'network', 'auto'
    const { exec } = require('child_process');
    const psCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'SilentlyContinue'; $list = @(); try { $list = @(Get-CimInstance Win32_Printer -ErrorAction Stop | Select-Object Name, DriverName, PortName, Default, PrinterStatus) } catch {}; if (-not $list -or $list.Count -eq 0) { try { Add-Type -AssemblyName System.Drawing; $def = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName; $list = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [PSCustomObject]@{ Name = [string]$_; DriverName = [string]$_; PortName = 'USB'; Default = ([string]$_ -eq $def); PrinterStatus = 3 } }) } catch {} }; $list | ConvertTo-Json -Compress"`;

    exec(psCmd, { maxBuffer: 5 * 1024 * 1024, timeout: 8000 }, (error, stdout) => {
      let printersList = [];
      if (!error && stdout && stdout.trim()) {
        try {
          const parsed = JSON.parse(stdout.trim());
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          printersList = arr.filter(p => p && p.Name).map(p => {
            const port = (p.PortName || '').toUpperCase();
            let connType = 'auto';
            if (port.startsWith('USB') || port.startsWith('DOT4') || port.startsWith('LPT')) {
              connType = 'usb';
            } else if (port.startsWith('IP_') || port.includes('.') || port.startsWith('WSD') || port.startsWith('TCP')) {
              connType = 'network';
            }
            return {
              name: p.Name,
              driverName: p.DriverName || p.Name,
              portName: p.PortName || '',
              isDefault: Boolean(p.Default),
              suggestedType: connType,
            };
          });
        } catch (parseErr) {
          console.warn('[Discovery] JSON parse error:', parseErr.message);
        }
      }

      // If powershell returned nothing (e.g. mock or clean Windows install), return default virtual printers
      if (printersList.length === 0) {
        printersList = [
          { name: 'Microsoft Print to PDF', driverName: 'Microsoft Print to PDF', portName: 'PORTPROMPT:', isDefault: true, suggestedType: 'auto' },
          { name: 'Xerox Shop Default Printer', driverName: 'Universal PCL6', portName: 'USB001', isDefault: false, suggestedType: 'usb' },
        ];
      }

      // Filter by type if specifically requested
      let filtered = printersList;
      if (type === 'usb') {
        const usbPrinters = printersList.filter(p => p.suggestedType === 'usb');
        filtered = usbPrinters.length > 0 ? usbPrinters : printersList;
      } else if (type === 'wifi' || type === 'network') {
        const netPrinters = printersList.filter(p => p.suggestedType === 'network');
        filtered = netPrinters.length > 0 ? netPrinters : printersList;
      }

      return res.json({
        success: true,
        printers: filtered,
      });
    });
  } catch (err) {
    console.error('System Printer Discovery Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to discover system printers.' });
  }
}

// 8b. Test TCP Network Reachability for Wi-Fi / LAN Printer (Port 9100 / RAW)
async function testNetworkPrinter(req, res) {
  try {
    const { host, port = 9100 } = req.body;
    if (!host || !host.trim()) {
      return res.status(400).json({ success: false, message: 'Printer IP address or hostname is required.' });
    }

    const net = require('net');
    const targetHost = host.trim();
    const targetPort = parseInt(port, 10) || 9100;

    const socket = new net.Socket();
    let responded = false;

    socket.setTimeout(3500);

    socket.on('connect', () => {
      responded = true;
      socket.destroy();
      return res.json({
        success: true,
        message: `Connection successful! Printer responded at ${targetHost}:${targetPort} (RAW Print Port active).`,
      });
    });

    socket.on('timeout', () => {
      if (!responded) {
        responded = true;
        socket.destroy();
        return res.status(408).json({
          success: false,
          message: `Connection timed out after 3.5s. Verify that printer ${targetHost} is powered ON and on the same Wi-Fi/LAN.`,
        });
      }
    });

    socket.on('error', (err) => {
      if (!responded) {
        responded = true;
        socket.destroy();
        return res.status(500).json({
          success: false,
          message: `Network probe failed: ${err.message}. Check the IP address and network cabling/Wi-Fi signal.`,
        });
      }
    });

    socket.connect(targetPort, targetHost);
  } catch (err) {
    console.error('Test Network Printer Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
}

// 9. Toggle Online / Disconnected Status
async function togglePrinterStatus(req, res) {
  try {
    const { id } = req.params;
    const current = await db.query('SELECT id, is_online, status, name FROM printers WHERE id = $1', [id]);
    if (current.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer not found.' });
    }

    const printer = current.rows[0];
    const newOnline = !printer.is_online;
    const newStatus = newOnline ? 'idle' : 'disconnected';

    await db.query(`
      UPDATE printers
      SET is_online = $2, status = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id, newOnline, newStatus]);

    const updated = await db.query('SELECT * FROM printers WHERE id = $1', [id]);

    const io = socketHandler.getIO();
    if (io) io.to('owner_room').emit('printers:updated', { printerId: id, isOnline: newOnline, status: newStatus });

    return res.json({
      success: true,
      printer: updated.rows[0],
      message: `Printer "${printer.name}" is now ${newOnline ? 'Connected (Online)' : 'Disconnected (Paused)'}.`,
    });
  } catch (err) {
    console.error('Toggle Printer Status Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to toggle printer status.' });
  }
}

module.exports = {
  getPrinters,
  addPrinter,
  updatePrinter,
  deletePrinter,
  generatePairing,
  claimPairing,
  triggerTestPrint,
  getSystemPrinters,
  testNetworkPrinter,
  togglePrinterStatus,
};
