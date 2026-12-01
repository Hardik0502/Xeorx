const io = require('socket.io-client');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { loadConfig, saveConfig } = require('../config');
const { discoverInstalledPrinters } = require('../discovery/printerDiscovery');
const { printDocument } = require('../printing/printSpooler');
const { generateTestPdf } = require('../printing/testPage');
const { checkPrinterHealth } = require('../monitoring/spoolerMonitor');

let socket = null;
let heartbeatTimer = null;
const inFlightJobs = new Set();

function getLedgerPath(config) {
  return path.join(path.resolve(config.spoolDir || './spool'), 'job-ledger.json');
}

function loadCompletedLedger(config) {
  const ledgerPath = getLedgerPath(config);
  try {
    if (fs.existsSync(ledgerPath)) {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      if (Array.isArray(parsed)) return new Set(parsed);
    }
  } catch (e) {}
  return new Set();
}

function recordCompletedInLedger(config, key) {
  try {
    const ledgerPath = getLedgerPath(config);
    const dir = path.dirname(ledgerPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const set = loadCompletedLedger(config);
    set.add(key);
    const arr = Array.from(set).slice(-500);
    fs.writeFileSync(ledgerPath, JSON.stringify(arr, null, 2), 'utf8');
  } catch (e) {}
}

async function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('error', reject);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

function startSocketConnection() {
  const config = loadConfig();
  const serverUrl = (config.serverUrl || 'http://localhost:5000').replace(/\/+$/, '');

  if (!config.pairingToken) {
    console.warn('[Agent Socket] Cannot connect: missing pairingToken. Run "npm run pair" first.');
    return;
  }

  console.log(`[Agent Socket] Connecting to Yash Xerox Cloud Backend at ${serverUrl}...`);

  socket = io(serverUrl, {
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 15000,
    transports: ['websocket', 'polling'],
  });

  socket.on('connect', async () => {
    console.log(`[Agent Socket] Connected to Cloud Backend (Socket ID: ${socket.id})`);

    const printers = await discoverInstalledPrinters();
    console.log(
      `[Agent Socket] Discovered ${printers.length} Windows printers on ${config.machineName}:`,
      printers.map((p) => `${p.name} [${p.status}]`).join(', ') || '(none)'
    );

    socket.emit('agent:register', {
      pairingToken: config.pairingToken,
      machineName: config.machineName,
      agentVersion: '1.1.0',
      osInfo: `${os.platform()} ${os.release()} (${os.arch()})`,
      installedPrinters: printers,
    });

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(async () => {
      if (socket && socket.connected) {
        const latestPrinters = await discoverInstalledPrinters();
        socket.emit('agent:heartbeat', { installedPrinters: latestPrinters });
      }
    }, 15000);
  });

  socket.on('disconnect', (reason) => {
    console.warn(`[Agent Socket] Disconnected (${reason}). Will reconnect automatically...`);
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  });

  socket.on('agent:registered', (data) => {
    console.log(`[Agent Socket] Handshake Verified: ${data.message} (Agent ID: ${data.agentId})`);
    if (data.agentId) {
      saveConfig({ agentId: data.agentId });
    }
  });

  socket.on('agent:error', (data) => {
    console.error(`[Agent Socket] Error (${data.code || 'ERR'}):`, data.message);
    if (data.code === 'AGENT_REVOKED' || data.code === 'INVALID_TOKEN') {
      console.error('[Agent Socket] Stopping auto-reconnect because pairing token is invalid or revoked. Run "npm run pair" with a new code.');
      socket.io.reconnection(false);
      socket.disconnect();
    }
  });

  // Handle incoming approved print job with idempotency protection
  socket.on('printer:print_job', async (job) => {
    const latestCfg = loadConfig();
    const idempKey = job.idempotencyKey || job.jobId;
    const completedLedger = loadCompletedLedger(latestCfg);

    if (completedLedger.has(idempKey) || inFlightJobs.has(job.jobId)) {
      console.warn(`[Agent] Skipping duplicate print dispatch for already processed job ${job.jobId}`);
      if (completedLedger.has(idempKey)) {
        socket.emit('agent:job_status', {
          jobId: job.jobId,
          status: 'completed',
          details: { message: 'Already completed previously (idempotency guard).' },
        });
      }
      return;
    }

    inFlightJobs.add(job.jobId);
    console.log(`\n========================================================`);
    console.log(`APPROVED PRINT JOB RECEIVED: ${job.jobId}`);
    console.log(`Order Token: #${job.tokenNumber} | Document: ${job.documentName}`);
    console.log(`Target Physical Printer: ${job.printerName}`);
    console.log(`Settings: ${job.printSettings?.colour}, ${job.printSettings?.sides}, ${job.printSettings?.copies} copy(ies), ${job.printSettings?.paperSize}`);
    console.log(`========================================================\n`);

    const spoolDir = path.resolve(latestCfg.spoolDir || './spool');
    if (!fs.existsSync(spoolDir)) fs.mkdirSync(spoolDir, { recursive: true });

    const safeDocName = String(job.documentName || 'document.pdf').replace(/[^a-zA-Z0-9.-]/g, '_');
    const localFilePath = path.join(spoolDir, `spool_${job.jobId}_${safeDocName}`);

    try {
      // 1. Pre-flight hardware check BEFORE downloading
      const health = await checkPrinterHealth(job.printerName);
      if (!health.installed || !health.online) {
        throw new Error(health.errorMessage || `Printer "${job.printerName}" is unavailable.`);
      }

      // 2. Report DOWNLOADING
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'downloading',
        details: { message: 'Downloading verified print-ready document from cloud backend...' },
      });

      const downloadUrl = `${serverUrl}${job.fileDownloadUrl}`;
      console.log(`[Agent] Downloading document from ${downloadUrl}...`);

      const response = await axios({
        method: 'GET',
        url: downloadUrl,
        responseType: 'stream',
        timeout: 120000,
        headers: {
          'x-agent-token': latestCfg.pairingToken,
          Authorization: `Agent ${latestCfg.pairingToken}`,
        },
      });

      const writer = fs.createWriteStream(localFilePath);
      response.data.pipe(writer);
      await new Promise((resolve, reject) => {
        writer.on('finish', resolve);
        writer.on('error', reject);
      });

      const downloadedStat = fs.statSync(localFilePath);
      if (downloadedStat.size <= 0) {
        throw new Error('Downloaded document is empty (0 bytes).');
      }

      if (job.sha256) {
        const actualHash = await computeSha256(localFilePath);
        if (actualHash !== job.sha256) {
          throw new Error('Document integrity check failed (SHA-256 checksum mismatch after download).');
        }
      }

      console.log(`[Agent] Verified document ready (${downloadedStat.size} bytes).`);

      // 3. Report PRINTING
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'printing',
        details: { message: `Submitting job to Windows Print Spooler (${job.printerName})...` },
      });

      // 4. Submit to physical Windows printer
      const printResult = await printDocument(localFilePath, job.printerName, job.printSettings);
      console.log(`[Agent] Print job accepted by Windows hardware spooler (${printResult.method}).`);

      // Record idempotency key BEFORE acknowledging completion
      recordCompletedInLedger(latestCfg, idempKey);

      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'completed',
        details: {
          message: 'Accepted by Windows Print Spooler and completed cleanly.',
          method: printResult.method,
        },
      });
    } catch (err) {
      const errMsg = err.response?.data?.message || err.message || 'Printing failed.';
      console.error(`[Agent] Printing failed for job ${job.jobId}:`, errMsg);
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'failed',
        details: { errorMessage: errMsg },
      });
    } finally {
      inFlightJobs.delete(job.jobId);
      try {
        if (fs.existsSync(localFilePath)) fs.unlinkSync(localFilePath);
      } catch (e) {}
    }
  });

  // Handle Real Test Print
  socket.on('printer:test_print', async ({ printerId, windowsPrinterName }) => {
    console.log(`[Agent] Received real test print request for "${windowsPrinterName}"`);
    const latestCfg = loadConfig();
    const spoolDir = path.resolve(latestCfg.spoolDir || './spool');
    if (!fs.existsSync(spoolDir)) fs.mkdirSync(spoolDir, { recursive: true });
    const testPdfPath = path.join(spoolDir, `test_page_${Date.now()}.pdf`);

    try {
      await generateTestPdf(windowsPrinterName, testPdfPath);
      await printDocument(testPdfPath, windowsPrinterName, { copies: 1 });

      console.log(`[Agent] Test print page spooled cleanly to "${windowsPrinterName}"`);
      socket.emit('agent:test_print_result', {
        printerId,
        printerName: windowsPrinterName,
        success: true,
      });
    } catch (err) {
      console.error(`[Agent] Test print failed for "${windowsPrinterName}":`, err.message);
      socket.emit('agent:test_print_result', {
        printerId,
        printerName: windowsPrinterName,
        success: false,
        error: err.message,
      });
    } finally {
      setTimeout(() => {
        try {
          if (fs.existsSync(testPdfPath)) fs.unlinkSync(testPdfPath);
        } catch (e) {}
      }, 3000);
    }
  });
}

module.exports = {
  startSocketConnection,
};
