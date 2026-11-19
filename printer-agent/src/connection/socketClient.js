const io = require('socket.io-client');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const { loadConfig, saveConfig } = require('../config');
const { discoverInstalledPrinters } = require('../discovery/printerDiscovery');
const { printDocument } = require('../printing/printSpooler');
const { generateTestPdf } = require('../printing/testPage');

let socket = null;

function startSocketConnection() {
  const config = loadConfig();
  const serverUrl = config.serverUrl || 'http://localhost:5000';

  console.log(`[Agent Socket] Connecting to Yash Xerox Cloud Engine at ${serverUrl}...`);

  socket = io(serverUrl, {
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 10000,
    transports: ['websocket', 'polling'],
  });

  socket.on('connect', async () => {
    console.log(`[Agent Socket] 🟢 Connected to Cloud Engine (Socket ID: ${socket.id})`);

    // Discover Windows printers on this machine
    const printers = await discoverInstalledPrinters();
    console.log(`[Agent Socket] Discovered ${printers.length} Windows printers on ${config.machineName}:`, printers.map(p => p.name).join(', '));

    // Send registration handshake
    socket.emit('agent:register', {
      pairingToken: config.pairingToken,
      machineName: config.machineName,
      installedPrinters: printers,
    });
  });

  socket.on('agent:registered', (data) => {
    console.log(`[Agent Socket] ✅ Handshake Verified: ${data.message} (Agent ID: ${data.agentId})`);
    if (data.agentId) {
      saveConfig({ agentId: data.agentId });
    }
  });

  socket.on('agent:error', (data) => {
    console.error(`[Agent Socket] ❌ Registration Error:`, data.message);
  });

  // Handle incoming approved print job
  socket.on('printer:print_job', async (job) => {
    console.log(`\n========================================================`);
    console.log(`📥 [AUTOMATION ENGINE] APPROVED JOB RECEIVED: ${job.jobId}`);
    console.log(`🎫 Order Token: #${job.tokenNumber}`);
    console.log(`📄 Document: ${job.documentName}`);
    console.log(`🖨️  Assigned Physical Printer: ${job.printerName}`);
    console.log(`⚙️  Settings: ${job.printSettings?.colour}, ${job.printSettings?.sides}, ${job.printSettings?.copies} copy(ies)`);
    console.log(`========================================================\n`);

    const spoolDir = config.spoolDir;
    if (!fs.existsSync(spoolDir)) fs.mkdirSync(spoolDir, { recursive: true });

    const localFilePath = path.join(spoolDir, `spool_${job.jobId}_${job.documentName.replace(/[^a-zA-Z0-9.-]/g, '_')}`);

    try {
      // 1. Report Spooling
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'spooling',
        details: { message: 'Downloading approved document to local Windows spooler...' },
      });

      // 2. Fetch file (direct local access if on same workstation, otherwise HTTP stream)
      if (job.filePath && fs.existsSync(job.filePath)) {
        console.log(`[Agent] Fast local path detected: ${job.filePath}`);
        fs.copyFileSync(job.filePath, localFilePath);
      } else {
        const downloadUrl = `${serverUrl}${job.fileDownloadUrl}`;
        console.log(`[Agent] Downloading document from ${downloadUrl}...`);

        const response = await axios({
          method: 'GET',
          url: downloadUrl,
          responseType: 'stream',
          timeout: 60000,
        });

        const writer = fs.createWriteStream(localFilePath);
        response.data.pipe(writer);

        await new Promise((resolve, reject) => {
          writer.on('finish', resolve);
          writer.on('error', reject);
        });
      }

      console.log(`[Agent] Document ready in spooler (${fs.statSync(localFilePath).size} bytes)`);

      // 3. Report Printing started
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'printing',
        details: { message: 'Submitting job to Windows print queue...' },
      });

      // 4. Submit to physical printer
      const printResult = await printDocument(localFilePath, job.printerName, job.printSettings);

      console.log(`[Agent] ✅ Print job successfully transferred to hardware spooler.`);

      // Small delay to ensure driver has accepted the spooled pages
      setTimeout(() => {
        socket.emit('agent:job_status', {
          jobId: job.jobId,
          status: 'completed',
          details: { message: 'Printed successfully', method: printResult.method },
        });

        // Clean up spool file
        try {
          if (fs.existsSync(localFilePath)) fs.unlinkSync(localFilePath);
        } catch (e) {}
      }, 1500);

    } catch (err) {
      console.error(`[Agent] ❌ Printing failed for job ${job.jobId}:`, err.message);
      socket.emit('agent:job_status', {
        jobId: job.jobId,
        status: 'failed',
        details: { errorMessage: err.message },
      });
    }
  });

  // Handle Test Print
  socket.on('printer:test_print', async ({ windowsPrinterName }) => {
    console.log(`[Agent] 🎯 Received test print request for printer: "${windowsPrinterName}"`);
    try {
      const spoolDir = config.spoolDir;
      const testPdfPath = path.join(spoolDir, `test_page_${Date.now()}.pdf`);

      await generateTestPdf(windowsPrinterName, testPdfPath);
      await printDocument(testPdfPath, windowsPrinterName, { copies: 1 });

      console.log(`[Agent] 🌟 Test print page spooled successfully to ${windowsPrinterName}`);
      socket.emit('agent:test_print_result', {
        printerName: windowsPrinterName,
        success: true,
      });

      setTimeout(() => {
        try {
          if (fs.existsSync(testPdfPath)) fs.unlinkSync(testPdfPath);
        } catch (e) {}
      }, 3000);
    } catch (err) {
      console.error(`[Agent] Test print error:`, err.message);
      socket.emit('agent:test_print_result', {
        printerName: windowsPrinterName,
        success: false,
        error: err.message,
      });
    }
  });

  socket.on('disconnect', (reason) => {
    console.warn(`[Agent Socket] 🔴 Disconnected from Cloud Engine: ${reason}`);
  });

  return socket;
}

module.exports = {
  startSocketConnection,
};
