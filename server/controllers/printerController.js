const crypto = require('crypto');
const net = require('net');
const db = require('../database/db');
const logger = require('../utils/logger');
const { generatePairingCode } = require('../utils/tokenGenerator');
const socketHandler = require('../sockets/socketHandler');

// 1. Get all registered printers with live queue status & live agent online state
async function getPrinters(req, res) {
  try {
    const printersRes = await db.query(`
      SELECT p.*,
             pa.machine_name AS agent_machine_name,
             pa.is_active AS agent_is_active,
             pa.is_revoked AS agent_is_revoked,
             pa.last_heartbeat_at AS agent_last_heartbeat,
             (SELECT COUNT(*) FROM print_jobs pj WHERE pj.printer_id = p.id AND pj.status = 'queued') AS queued_jobs_count,
             (SELECT json_build_object(
                'jobId', pj.id,
                'orderId', pj.order_id,
                'documentId', pj.order_document_id,
                'status', pj.status,
                'startedAt', pj.started_at
              )
              FROM print_jobs pj
              WHERE pj.printer_id = p.id AND pj.status IN ('assigned', 'downloading', 'spooling', 'printing')
              LIMIT 1
             ) AS current_job
      FROM printers p
      LEFT JOIN printer_agents pa ON p.agent_id = pa.id
      ORDER BY p.is_default DESC, p.created_at ASC
    `);

    const printers = printersRes.rows.map((p) => {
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

      const agentOnline =
        p.agent_id != null
          ? socketHandler.isAgentOnline(p.agent_id) && !p.agent_is_revoked
          : socketHandler.isAgentOnline(null);

      return {
        ...p,
        capabilities: caps,
        supported_sizes: supportedSizes,
        is_default_bw: Boolean(p.is_default_bw),
        is_default_colour: Boolean(p.is_default_colour),
        is_enabled: p.is_enabled !== false,
        agent_online: agentOnline,
        role: p.role || 'both',
      };
    });

    return res.json({ success: true, printers });
  } catch (err) {
    logger.error('PRINTER', 'Get printers error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to retrieve printers.' });
  }
}

// 2. Get paired Windows Printer Agents (PCs) without exposing secret tokens
async function getAgents(req, res) {
  try {
    const agentsRes = await db.query(`
      SELECT id, agent_name, machine_name, is_paired, is_active, is_revoked,
             agent_version, os_info, last_ip, installed_printers_json,
             last_heartbeat_at, created_at
      FROM printer_agents
      WHERE is_paired = TRUE
      ORDER BY is_revoked ASC, last_heartbeat_at DESC NULLS LAST, created_at DESC
    `);

    const agents = agentsRes.rows.map((a) => {
      let installedPrinters = [];
      try {
        installedPrinters = JSON.parse(a.installed_printers_json || '[]');
      } catch (e) {}

      const liveOnline = !a.is_revoked && socketHandler.isAgentOnline(a.id);

      return {
        id: a.id,
        agentName: a.agent_name,
        machineName: a.machine_name,
        isPaired: Boolean(a.is_paired),
        isActive: liveOnline,
        isRevoked: Boolean(a.is_revoked),
        agentVersion: a.agent_version,
        osInfo: a.os_info,
        lastIp: a.last_ip,
        installedPrinters,
        lastHeartbeatAt: a.last_heartbeat_at,
        createdAt: a.created_at,
      };
    });

    return res.json({ success: true, agents });
  } catch (err) {
    logger.error('PRINTER', 'Get agents error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to retrieve paired PCs.' });
  }
}

// 3. Revoke a paired PC's access immediately
async function revokeAgent(req, res) {
  try {
    const { id } = req.params;
    const agentRes = await db.query('SELECT id, machine_name FROM printer_agents WHERE id = $1', [id]);
    if (agentRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer agent PC not found.' });
    }

    await db.query(
      'UPDATE printer_agents SET is_revoked = TRUE, is_active = FALSE WHERE id = $1',
      [id]
    );
    await db.query(
      "UPDATE printers SET is_online = FALSE, status = 'disconnected', last_error = 'Shop PC access revoked by owner', updated_at = CURRENT_TIMESTAMP WHERE agent_id = $1",
      [id]
    );

    const io = socketHandler.getIO();
    if (io) {
      io.to(`agent_${id}`).emit('agent:error', {
        code: 'AGENT_REVOKED',
        message: 'Access revoked by shop owner.',
      });
      io.in(`agent_${id}`).disconnectSockets(true);
      io.to('owner_room').emit('agents:updated', { agentId: Number(id), isRevoked: true, isActive: false });
      io.to('owner_room').emit('printers:updated', { source: 'agent_revoked', agentId: Number(id) });
    }

    logger.info('AGENT', 'Owner revoked Windows PC agent access', {
      agentId: id,
      machineName: agentRes.rows[0].machine_name,
    });

    return res.json({
      success: true,
      message: `Access revoked for "${agentRes.rows[0].machine_name || 'Windows PC'}".`,
    });
  } catch (err) {
    logger.error('AGENT', 'Revoke agent error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to revoke PC access.' });
  }
}

// 4. Add / Connect a Printer to Shop Account
async function addPrinter(req, res) {
  try {
    const {
      name,
      model,
      connectionType,
      windowsPrinterName,
      driverName,
      portName,
      agentId,
      isDefault,
      ppmSpeed,
      capabilities,
      isDefaultBw,
      isDefaultColour,
      role,
      supportedSizes,
    } = req.body;

    if (!name || !windowsPrinterName) {
      return res.status(400).json({
        success: false,
        message: 'Printer Name and Windows System Printer Name are required.',
      });
    }

    let resolvedAgentId = agentId || null;
    if (!resolvedAgentId) {
      const activeAgent = await db.query(
        'SELECT id FROM printer_agents WHERE is_paired = TRUE AND is_revoked = FALSE AND is_active = TRUE ORDER BY last_heartbeat_at DESC NULLS LAST LIMIT 1'
      );
      if (activeAgent.rows.length > 0) {
        resolvedAgentId = activeAgent.rows[0].id;
      }
    }

    if (isDefault) await db.query('UPDATE printers SET is_default = FALSE');
    if (isDefaultBw) await db.query('UPDATE printers SET is_default_bw = FALSE');
    if (isDefaultColour) await db.query('UPDATE printers SET is_default_colour = FALSE');

    const capsStr = typeof capabilities === 'object' ? JSON.stringify(capabilities) : capabilities || '{}';
    const sizesStr = Array.isArray(supportedSizes)
      ? JSON.stringify(supportedSizes)
      : typeof supportedSizes === 'string'
      ? supportedSizes
      : JSON.stringify(['A4', 'A3', 'Legal', 'A5']);

    const isAgentOnline = resolvedAgentId ? socketHandler.isAgentOnline(resolvedAgentId) : false;

    const insertRes = await db.query(
      `
      INSERT INTO printers (
        agent_id, name, model, connection_type, windows_printer_name, driver_name, port_name,
        status, is_default, is_enabled, is_online, ppm_speed, capabilities,
        is_default_bw, is_default_colour, role, supported_sizes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, $11, $12, $13, $14, $15, $16)
      RETURNING *
    `,
      [
        resolvedAgentId,
        name.trim(),
        model ? model.trim() : 'Standard Printer',
        connectionType || 'windows_driver',
        windowsPrinterName.trim(),
        driverName || null,
        portName || null,
        isAgentOnline ? 'idle' : 'disconnected',
        Boolean(isDefault),
        Boolean(isAgentOnline),
        parseInt(ppmSpeed, 10) || 20,
        capsStr,
        Boolean(isDefaultBw),
        Boolean(isDefaultColour),
        role || 'both',
        sizesStr,
      ]
    );

    const newPrinter = insertRes.rows[0];
    socketHandler.notifyOwner('printers:updated', { printer: newPrinter });

    logger.info('PRINTER', 'Printer registered to shop account', {
      printerId: newPrinter.id,
      name: newPrinter.name,
      windowsPrinterName: newPrinter.windows_printer_name,
      agentId: resolvedAgentId,
    });

    return res.status(201).json({
      success: true,
      printer: newPrinter,
      message: `Printer "${newPrinter.name}" connected to Yash Xerox.`,
    });
  } catch (err) {
    logger.error('PRINTER', 'Add printer error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to add printer.' });
  }
}

// 5. Update Printer (Rename, defaults, enable/disable, sizes)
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
      isEnabled,
      isDefaultBw,
      isDefaultColour,
      role,
      supportedSizes,
    } = req.body;

    if (isDefault) await db.query('UPDATE printers SET is_default = FALSE WHERE id != $1', [id]);
    if (isDefaultBw) await db.query('UPDATE printers SET is_default_bw = FALSE WHERE id != $1', [id]);
    if (isDefaultColour) await db.query('UPDATE printers SET is_default_colour = FALSE WHERE id != $1', [id]);

    const capsStr = typeof capabilities === 'object' ? JSON.stringify(capabilities) : undefined;
    const sizesStr = Array.isArray(supportedSizes)
      ? JSON.stringify(supportedSizes)
      : typeof supportedSizes === 'string'
      ? supportedSizes
      : undefined;

    await db.query(
      `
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
          is_enabled = COALESCE($11, is_enabled),
          is_default_bw = COALESCE($12, is_default_bw),
          is_default_colour = COALESCE($13, is_default_colour),
          role = COALESCE($14, role),
          supported_sizes = COALESCE($15, supported_sizes),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `,
      [
        id,
        name ? name.trim() : null,
        model,
        connectionType,
        windowsPrinterName,
        isDefault,
        ppmSpeed,
        capsStr,
        status,
        isOnline,
        isEnabled,
        isDefaultBw,
        isDefaultColour,
        role,
        sizesStr,
      ]
    );

    const updatedRes = await db.query('SELECT * FROM printers WHERE id = $1', [id]);
    socketHandler.notifyOwner('printers:updated', { printerId: id });

    return res.json({
      success: true,
      printer: updatedRes.rows[0],
      message: 'Printer updated successfully.',
    });
  } catch (err) {
    logger.error('PRINTER', 'Update printer error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to update printer.' });
  }
}

// 6. Remove Printer (Preserves orders & documents!)
async function deletePrinter(req, res) {
  try {
    const { id } = req.params;

    const activeJobs = await db.query(
      "SELECT id FROM print_jobs WHERE printer_id = $1 AND status IN ('assigned', 'downloading', 'spooling', 'printing')",
      [id]
    );

    if (activeJobs.rows.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Cannot remove printer while it is currently printing an active job.',
      });
    }

    const fallbackPrinter = await db.query(
      'SELECT id FROM printers WHERE id != $1 AND is_enabled = TRUE AND is_online = TRUE LIMIT 1',
      [id]
    );
    if (fallbackPrinter.rows.length > 0) {
      await db.query("UPDATE print_jobs SET printer_id = $2 WHERE printer_id = $1 AND status = 'queued'", [
        id,
        fallbackPrinter.rows[0].id,
      ]);
      await db.query(
        "UPDATE printer_job_queue SET printer_id = $2 WHERE printer_id = $1 AND status = 'waiting'",
        [id, fallbackPrinter.rows[0].id]
      );
    }

    await db.query('DELETE FROM printers WHERE id = $1', [id]);
    socketHandler.notifyOwner('printers:updated', { removedId: id });

    return res.json({ success: true, message: 'Printer disconnected and removed. Orders and documents remain intact.' });
  } catch (err) {
    logger.error('PRINTER', 'Delete printer error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to delete printer.' });
  }
}

// 7. Generate Secure Expiring Single-Use Pairing Code
async function generatePairing(req, res) {
  try {
    const code = generatePairingCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const pairingToken = 'agt_' + crypto.randomBytes(32).toString('hex');

    const agentRes = await db.query(
      'INSERT INTO printer_agents (agent_name, pairing_token, is_paired, is_active, is_revoked) VALUES ($1, $2, FALSE, FALSE, FALSE) RETURNING id',
      ['Windows Print Host', pairingToken]
    );

    await db.query(
      'INSERT INTO device_pairing (pairing_code, expires_at, is_used, agent_id) VALUES ($1, $2, FALSE, $3)',
      [code, expiresAt, agentRes.rows[0].id]
    );

    logger.info('AGENT', 'Generated single-use PC pairing code', { agentId: agentRes.rows[0].id });

    return res.json({
      success: true,
      pairingCode: code,
      expiresAt,
      message: 'Pairing code generated (expires in 15 minutes). Enter it in Yash Xerox Windows Printer Agent.',
    });
  } catch (err) {
    logger.error('AGENT', 'Generate pairing code error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to generate pairing code.' });
  }
}

// 8. Windows Printer Agent Claims Single-Use Pairing Code Atomically
async function claimPairing(req, res) {
  try {
    const { pairingCode, machineName, osInfo, agentVersion } = req.body;

    if (!pairingCode) {
      return res.status(400).json({ success: false, message: 'Pairing code is required.' });
    }

    const cleanCode = pairingCode.trim().toUpperCase();

    const claimed = await db.transaction(async (tx) => {
      const pairRes = await tx.query(
        `
        UPDATE device_pairing
        SET is_used = TRUE
        WHERE pairing_code = $1 AND is_used = FALSE AND expires_at > CURRENT_TIMESTAMP
        RETURNING *
      `,
        [cleanCode]
      );

      if (pairRes.rows.length === 0) {
        return null;
      }

      const record = pairRes.rows[0];
      const agentRes = await tx.query(
        `
        UPDATE printer_agents
        SET is_paired = TRUE,
            is_active = TRUE,
            is_revoked = FALSE,
            machine_name = $2,
            os_info = COALESCE($3, os_info),
            agent_version = COALESCE($4, agent_version),
            last_heartbeat_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING id, pairing_token, machine_name
      `,
        [record.agent_id, machineName || 'Windows Host', osInfo || 'Windows', agentVersion || '1.1.0']
      );

      return agentRes.rows[0];
    });

    if (!claimed) {
      return res.status(400).json({
        success: false,
        message: 'Invalid, already used, or expired pairing code. Generate a new code from the dashboard.',
      });
    }

    socketHandler.notifyOwner('agents:updated', { agentId: claimed.id, machineName: claimed.machine_name });
    logger.info('AGENT', 'Windows PC claimed pairing code', {
      agentId: claimed.id,
      machineName: claimed.machine_name,
    });

    return res.json({
      success: true,
      agentId: claimed.id,
      pairingToken: claimed.pairing_token,
      machineName: claimed.machine_name,
      message: 'Successfully paired with Yash Xerox Cloud Backend.',
    });
  } catch (err) {
    logger.error('AGENT', 'Claim pairing error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to pair device.' });
  }
}

// 9. Real Test Print Trigger (Requires Online Agent & Enabled Printer)
async function triggerTestPrint(req, res) {
  try {
    const { id } = req.params;
    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [id]);

    if (printerRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer not found.' });
    }

    const printer = printerRes.rows[0];
    if (!printer.is_enabled) {
      return res.status(400).json({
        success: false,
        message: `Printer "${printer.name}" is disabled. Enable it before running a test print.`,
      });
    }

    const sent = socketHandler.sendTestPrint(
      printer.agent_id,
      printer.id,
      printer.windows_printer_name
    );

    if (!sent) {
      return res.status(400).json({
        success: false,
        code: 'AGENT_OFFLINE',
        message: `Cannot send test print: Windows Printer Agent for "${printer.name}" is currently offline.`,
      });
    }

    logger.info('PRINTER', 'Sent real test print command to Windows agent', {
      printerId: printer.id,
      windowsPrinterName: printer.windows_printer_name,
      agentId: printer.agent_id,
    });

    return res.json({
      success: true,
      message: `Test print instruction sent to Windows agent for "${printer.windows_printer_name}". Waiting for hardware spooler confirmation...`,
    });
  } catch (err) {
    logger.error('PRINTER', 'Test print error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to trigger test print.' });
  }
}

// 10. Discover Real Printers Installed on Connected Windows PC Agent (No Fake Printers)
async function getSystemPrinters(req, res) {
  try {
    const { type, agentId } = req.query;

    // 1. Prefer live installed printers reported by connected paired Windows agents
    const agentQuery = agentId
      ? 'SELECT id, machine_name, is_active, installed_printers_json, last_heartbeat_at FROM printer_agents WHERE id = $1 AND is_paired = TRUE AND is_revoked = FALSE'
      : 'SELECT id, machine_name, is_active, installed_printers_json, last_heartbeat_at FROM printer_agents WHERE is_paired = TRUE AND is_revoked = FALSE ORDER BY is_active DESC, last_heartbeat_at DESC NULLS LAST';

    const agentParams = agentId ? [agentId] : [];
    const agentsRes = await db.query(agentQuery, agentParams);

    let discoveredList = [];
    let hasOnlineAgent = false;

    for (const ag of agentsRes.rows) {
      const online = socketHandler.isAgentOnline(ag.id);
      if (online) hasOnlineAgent = true;

      let parsed = [];
      try {
        parsed = JSON.parse(ag.installed_printers_json || '[]');
      } catch (e) {}

      for (const p of parsed) {
        if (!p || !p.name) continue;
        const port = (p.portName || '').toUpperCase();
        let connType = 'auto';
        if (port.startsWith('USB') || port.startsWith('DOT4') || port.startsWith('LPT')) {
          connType = 'usb';
        } else if (
          port.startsWith('IP_') ||
          port.includes('.') ||
          port.startsWith('WSD') ||
          port.startsWith('TCP')
        ) {
          connType = 'network';
        }
        discoveredList.push({
          name: p.name,
          driverName: p.driverName || p.name,
          portName: p.portName || '',
          isDefault: Boolean(p.isDefault),
          suggestedType: p.suggestedType || connType,
          agentId: ag.id,
          machineName: ag.machine_name,
          agentOnline: online,
          hardwareStatus: p.status || 'idle',
        });
      }
    }

    // 2. Local Windows fallback ONLY when running directly on Windows localhost with no remote agent list
    if (discoveredList.length === 0 && process.platform === 'win32') {
      const { exec } = require('child_process');
      const psCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'SilentlyContinue'; $list = @(Get-CimInstance Win32_Printer | Select-Object Name, DriverName, PortName, Default, PrinterStatus); $list | ConvertTo-Json -Compress"`;

      const localPrinters = await new Promise((resolve) => {
        exec(psCmd, { maxBuffer: 5 * 1024 * 1024, timeout: 8000 }, (error, stdout) => {
          if (error || !stdout || !stdout.trim()) return resolve([]);
          try {
            const parsed = JSON.parse(stdout.trim());
            const arr = Array.isArray(parsed) ? parsed : [parsed];
            resolve(
              arr
                .filter((p) => p && p.Name)
                .map((p) => {
                  const port = (p.PortName || '').toUpperCase();
                  let connType = 'auto';
                  if (port.startsWith('USB') || port.startsWith('DOT4') || port.startsWith('LPT')) {
                    connType = 'usb';
                  } else if (
                    port.startsWith('IP_') ||
                    port.includes('.') ||
                    port.startsWith('WSD') ||
                    port.startsWith('TCP')
                  ) {
                    connType = 'network';
                  }
                  return {
                    name: p.Name,
                    driverName: p.DriverName || p.Name,
                    portName: p.PortName || '',
                    isDefault: Boolean(p.Default),
                    suggestedType: connType,
                    agentId: null,
                    machineName: 'Local Windows Host',
                    agentOnline: false,
                    hardwareStatus: 'local_host',
                  };
                })
            );
          } catch (e) {
            resolve([]);
          }
        });
      });
      discoveredList = localPrinters;
    }

    let filtered = discoveredList;
    if (type === 'usb') {
      filtered = discoveredList.filter((p) => p.suggestedType === 'usb');
    } else if (type === 'wifi' || type === 'network') {
      filtered = discoveredList.filter(
        (p) => p.suggestedType === 'network' || p.suggestedType === 'wifi'
      );
    }

    return res.json({
      success: true,
      agentOnline: hasOnlineAgent,
      printers: filtered,
      message:
        filtered.length === 0 && !hasOnlineAgent
          ? 'No Windows Printer Agent is currently connected. Install and pair Yash Xerox Printer Agent on your shop PC to discover real installed printers.'
          : undefined,
    });
  } catch (err) {
    logger.error('PRINTER', 'System printer discovery error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to discover system printers.' });
  }
}

// 11. Test Real TCP Network Reachability (Only works on LAN; fails clearly on cloud/timeout)
async function testNetworkPrinter(req, res) {
  try {
    const { host, port = 9100 } = req.body;
    if (!host || !host.trim()) {
      return res.status(400).json({ success: false, message: 'Printer IP address or hostname is required.' });
    }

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
        message: `Connection successful! Printer responded at ${targetHost}:${targetPort}.`,
      });
    });

    socket.on('timeout', () => {
      if (!responded) {
        responded = true;
        socket.destroy();
        return res.status(408).json({
          success: false,
          message: `Connection timed out. If the backend is hosted in the cloud, add the Wi-Fi printer in Windows on your shop PC and discover it via the paired Windows Printer Agent instead.`,
        });
      }
    });

    socket.on('error', (err) => {
      if (!responded) {
        responded = true;
        socket.destroy();
        return res.status(500).json({
          success: false,
          message: `Network probe failed (${err.message}). Local shop Wi-Fi printers must be installed on your shop Windows PC and connected through the Windows Printer Agent.`,
        });
      }
    });

    socket.connect(targetPort, targetHost);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

// 12. Toggle Enabled / Disabled Status
async function togglePrinterStatus(req, res) {
  try {
    const { id } = req.params;
    const current = await db.query('SELECT * FROM printers WHERE id = $1', [id]);
    if (current.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Printer not found.' });
    }

    const printer = current.rows[0];
    const nextEnabled = !(printer.is_enabled !== false && printer.is_online !== false);
    const agentOnline = printer.agent_id ? socketHandler.isAgentOnline(printer.agent_id) : socketHandler.isAgentOnline(null);

    if (nextEnabled && !agentOnline) {
      // Enable printer flag, keep is_online false until agent connects
      await db.query(
        "UPDATE printers SET is_enabled = TRUE, is_online = FALSE, status = 'disconnected', last_error = 'Waiting for Windows PC Agent to come online', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [id]
      );
      const updated = await db.query('SELECT * FROM printers WHERE id = $1', [id]);
      socketHandler.notifyOwner('printers:updated', { printerId: id });
      return res.json({
        success: true,
        printer: updated.rows[0],
        message: `Printer "${printer.name}" enabled, but Windows PC Agent is currently offline.`,
      });
    }

    const newOnline = nextEnabled && agentOnline;
    const newStatus = newOnline ? 'idle' : 'disconnected';

    await db.query(
      `UPDATE printers
       SET is_enabled = $2, is_online = $3, status = $4, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [id, nextEnabled, newOnline, newStatus]
    );

    const updated = await db.query('SELECT * FROM printers WHERE id = $1', [id]);
    socketHandler.notifyOwner('printers:updated', { printerId: id, isOnline: newOnline, status: newStatus });

    return res.json({
      success: true,
      printer: updated.rows[0],
      message: `Printer "${printer.name}" is now ${newOnline ? 'Enabled & Online' : 'Disconnected (Paused)'}.`,
    });
  } catch (err) {
    logger.error('PRINTER', 'Toggle printer status error', { error: err.message });
    return res.status(500).json({ success: false, message: 'Failed to toggle printer status.' });
  }
}

module.exports = {
  getPrinters,
  getAgents,
  revokeAgent,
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
