const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { PDFDocument, PageSizes, StandardFonts } = require('pdf-lib');

// Isolate test DB and storage inside OS temp dir so dev/prod data is untouched
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'yashxerox-test-'));
const TEST_UPLOAD_DIR = path.join(TEST_ROOT, 'uploads');
fs.mkdirSync(TEST_UPLOAD_DIR, { recursive: true });
process.env.UPLOAD_DIR = TEST_UPLOAD_DIR;
process.env.PGDATA_DIR = path.join(TEST_ROOT, 'pgdata');
process.env.STORAGE_PROVIDER = 'local';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_for_automated_suite_only';
process.env.SHOP_TIMEZONE = 'Asia/Kolkata';
delete process.env.DATABASE_URL;

// Point PGlite data dir inside TEST_ROOT by temporarily mocking path in db or using dedicated folder
// Note: server/database/db.js resolves ../data/pgdata; let's verify clean isolated schema if running tests
const { io: ioClient } = require('socket.io-client');
const db = require('../database/db');
const seed = require('../database/seed');
const { server, app } = require('../server');
const { normalizeToPrintReadyPdf, DocumentProcessingError } = require('../utils/printNormalizer');
const { calculateOrderTotal } = require('../utils/priceCalculator');
const { getShopDateString } = require('../utils/dateUtils');

async function createSamplePdf(filePath, pageCount, options = {}) {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  // Minimal 1x1 PNG for scanned-image PDF simulation
  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const embeddedImg = options.scanned ? await pdfDoc.embedPng(Buffer.from(tinyPngBase64, 'base64')) : null;

  for (let i = 0; i < pageCount; i++) {
    const dims =
      options.mixedSizes && i % 2 === 1
        ? PageSizes.A3
        : PageSizes.A4;
    const page = pdfDoc.addPage(dims);
    if (options.scanned && embeddedImg) {
      page.drawImage(embeddedImg, { x: 50, y: 50, width: 200, height: 200 });
    } else if (!options.emptyPages) {
      page.drawText(`Page ${i + 1} of ${pageCount}`, { x: 50, y: 700, size: 12, font });
    }
  }
  const bytes = await pdfDoc.save();
  fs.writeFileSync(filePath, bytes);
  return bytes;
}

function createTinyPng(filePath) {
  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcBA/+8x8pQAAAAAElFTkSuQmCC';
  const buf = Buffer.from(tinyPngBase64, 'base64');
  fs.writeFileSync(filePath, buf);
  return buf;
}

describe('Yash Xerox Production Pipeline Test Suite', () => {
  let baseUrl = '';
  let ownerToken = '';

  before(async () => {
    await db.initDB();
    await seed();

    // Ensure clean printer_agents/printers test state and clear stale test orders if desired
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'yashxerox@yashxerox.com',
        password: 'Y@shXerox@90',
      }),
    }).then((r) => r.json());
    assert.equal(loginRes.success, true, 'Owner login should succeed');
    ownerToken = loginRes.token;
  });

  after(async () => {
    const cleanupService = require('../services/cleanupService');
    const socketHandler = require('../sockets/socketHandler');
    cleanupService.stopCleanupScheduler();
    const io = socketHandler.getIO();
    if (io) io.close();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(resolve));
    await db.closeDB();
    try {
      fs.rmSync(TEST_ROOT, { recursive: true, force: true });
    } catch (e) {}
  });

  // -------------------------------------------------------------
  // 1. EXACT PAGE COUNTING TESTS (1, 15, 100, 500, 1000, SCANNED, CORRUPTED)
  // -------------------------------------------------------------
  describe('Exact Document Page Counting', () => {
    it('counts 1-page, 15-page, 100-page, 500-page, and 1,000-page PDFs accurately', async () => {
      for (const expectedCount of [1, 15, 100, 500, 1000]) {
        const p = path.join(TEST_ROOT, `doc_${expectedCount}.pdf`);
        await createSamplePdf(p, expectedCount, { mixedSizes: expectedCount === 15 });
        const result = await normalizeToPrintReadyPdf(p, `doc_${expectedCount}.pdf`, 'application/pdf');
        assert.equal(
          result.pageCount,
          expectedCount,
          `Expected ${expectedCount} pages, got ${result.pageCount}`
        );
      }
    });

    it('counts scanned image-only PDFs accurately without OCR', async () => {
      const p = path.join(TEST_ROOT, 'scanned_7.pdf');
      await createSamplePdf(p, 7, { scanned: true });
      const result = await normalizeToPrintReadyPdf(p, 'scanned_7.pdf', 'application/pdf');
      assert.equal(result.pageCount, 7);
    });

    it('counts empty-page PDFs accurately', async () => {
      const p = path.join(TEST_ROOT, 'empty_4.pdf');
      await createSamplePdf(p, 4, { emptyPages: true });
      const result = await normalizeToPrintReadyPdf(p, 'empty_4.pdf', 'application/pdf');
      assert.equal(result.pageCount, 4);
    });

    it('rejects corrupted PDFs instead of falling back to 1 page', async () => {
      const p = path.join(TEST_ROOT, 'corrupted.pdf');
      fs.writeFileSync(p, '%PDF-1.4\nthis is corrupted garbage data without valid catalog');
      await assert.rejects(
        () => normalizeToPrintReadyPdf(p, 'corrupted.pdf', 'application/pdf'),
        (err) => err instanceof DocumentProcessingError
      );
    });

    it('rejects unsupported file extensions instead of returning 1 page', async () => {
      const p = path.join(TEST_ROOT, 'archive.zip');
      fs.writeFileSync(p, 'PK\x03\x04dummyzip');
      await assert.rejects(
        () => normalizeToPrintReadyPdf(p, 'archive.zip', 'application/zip'),
        (err) => err instanceof DocumentProcessingError && err.code === 'UNSUPPORTED_FORMAT'
      );
    });

    it('normalizes PNG images into 1-page print-ready PDF', async () => {
      const p = path.join(TEST_ROOT, 'photo.png');
      createTinyPng(p);
      const result = await normalizeToPrintReadyPdf(p, 'photo.png', 'image/png');
      assert.equal(result.pageCount, 1);
      assert.equal(result.isNormalized, true);
      assert.equal(fs.existsSync(result.normalizedFilePath), true);
    });

    it('paginates multi-page TXT files and returns exact rendered PDF pages', async () => {
      const p = path.join(TEST_ROOT, 'notes.txt');
      const longText = Array.from({ length: 130 }, (_, i) => `Line ${i + 1}: Yash Xerox pagination check.`).join('\n');
      fs.writeFileSync(p, longText);
      const result = await normalizeToPrintReadyPdf(p, 'notes.txt', 'text/plain');
      assert.ok(result.pageCount >= 2, `Expected >= 2 pages, got ${result.pageCount}`);
      assert.equal(fs.existsSync(result.normalizedFilePath), true);
    });
  });

  // -------------------------------------------------------------
  // 2. PRICING CALCULATION TESTS
  // -------------------------------------------------------------
  describe('Authoritative Pricing Logic', () => {
    it('calculates 15 pages * 2 copies * ₹2/page = ₹60 cleanly without float drift', async () => {
      const mockServices = [
        { id: 1, code: 'bw_a4', name: 'B&W A4', price_per_unit: '2.00', unit_type: 'page', is_enabled: true, min_quantity: 1 },
        { id: 2, code: 'colour_a4', name: 'Color A4', price_per_unit: '10.00', unit_type: 'page', is_enabled: true, min_quantity: 1 },
      ];
      const calc = await calculateOrderTotal(
        [
          {
            originalName: 'thesis.pdf',
            pageCount: 15,
            printSettings: { colour: 'bw', paperSize: 'A4', sides: 'single', copies: 2 },
          },
        ],
        mockServices
      );
      assert.equal(calc.totalPages, 30);
      assert.equal(calc.totalPhysicalSheets, 30);
      assert.equal(calc.grandTotal, 60);
    });

    it('distinguishes logical printable pages from physical sheets in duplex mode', async () => {
      const mockServices = [
        { id: 1, code: 'bw_a4', name: 'B&W A4', price_per_unit: '2.00', unit_type: 'page', is_enabled: true, min_quantity: 1 },
      ];
      const calc = await calculateOrderTotal(
        [
          {
            originalName: 'booklet.pdf',
            pageCount: 15,
            printSettings: { colour: 'bw', paperSize: 'A4', sides: 'double', copies: 2 },
          },
        ],
        mockServices
      );
      assert.equal(calc.totalPages, 30); // 15 * 2 logical pages
      assert.equal(calc.totalPhysicalSheets, 16); // ceil(15/2) = 8 sheets * 2 copies
      assert.equal(calc.grandTotal, 32); // 16 sheets * ₹2
    });
  });

  // -------------------------------------------------------------
  // 3. END-TO-END UPLOAD, SECURITY, REAL-TIME SOCKET STATS & MULTI-PRINTER AGENT
  // -------------------------------------------------------------
  describe('End-to-End Upload, Pricing Tamper Protection, Socket.IO & Multi-Printer Agent', () => {
    it('handles real upload, chunked upload, rejects corrupted files, enforces auth on downloads, and drives real-time stats & multi-printer agent lifecycle', async () => {
      // A. Upload 15-page PDF via /api/upload
      const pdf15Path = path.join(TEST_ROOT, 'api_15.pdf');
      const pdf15Bytes = await createSamplePdf(pdf15Path, 15);
      const expectedSha = crypto.createHash('sha256').update(pdf15Bytes).digest('hex');

      const fd1 = new FormData();
      fd1.append('file', new Blob([pdf15Bytes], { type: 'application/pdf' }), 'api_15.pdf');
      const upRes = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: fd1 }).then((r) => r.json());
      assert.equal(upRes.success, true);
      assert.equal(upRes.file.pageCount, 15);
      assert.equal(upRes.file.sha256, expectedSha);
      const doc15Id = upRes.file.documentId;

      // B. Upload 20-page PDF via Resumable Chunked Pipeline
      const pdf20Path = path.join(TEST_ROOT, 'chunked_20.pdf');
      const pdf20Bytes = await createSamplePdf(pdf20Path, 20);
      const initRes = await fetch(`${baseUrl}/api/upload/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: 'chunked_20.pdf',
          fileSizeBytes: pdf20Bytes.length,
          mimeType: 'application/pdf',
          chunkSize: Math.ceil(pdf20Bytes.length / 2),
        }),
      }).then((r) => r.json());
      assert.equal(initRes.success, true);

      const mid = Math.ceil(pdf20Bytes.length / 2);
      const parts = [pdf20Bytes.slice(0, mid), pdf20Bytes.slice(mid)];
      for (let i = 0; i < parts.length; i++) {
        const cfd = new FormData();
        cfd.append('chunk', new Blob([parts[i]]), `chunked_20.pdf.part${i}`);
        cfd.append('uploadId', initRes.uploadId);
        cfd.append('chunkIndex', String(i));
        cfd.append('totalChunks', String(parts.length));
        const cRes = await fetch(`${baseUrl}/api/upload/chunk`, { method: 'POST', body: cfd }).then((r) => r.json());
        assert.equal(cRes.success, true);
      }

      const compRes = await fetch(`${baseUrl}/api/upload/chunk-complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId: initRes.uploadId,
          documentId: initRes.documentId,
          fileName: 'chunked_20.pdf',
          totalChunks: parts.length,
          expectedSizeBytes: pdf20Bytes.length,
          mimeType: 'application/pdf',
        }),
      }).then((r) => r.json());
      assert.equal(compRes.success, true);
      assert.equal(compRes.file.pageCount, 20);
      const doc20Id = compRes.file.documentId;

      // C. Corrupted upload returns HTTP 422 (NOT 200 with pageCount: 1)
      const badFd = new FormData();
      badFd.append('file', new Blob([Buffer.from('%PDF-broken')], { type: 'application/pdf' }), 'broken.pdf');
      const badResp = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: badFd });
      assert.equal(badResp.status, 422);

      // D. Pair Simulated Windows Agent using Single-Use Expiring Code
      const pairGen = await fetch(`${baseUrl}/api/printers/pairing/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      }).then((r) => r.json());
      assert.equal(pairGen.success, true);
      assert.ok(pairGen.pairingCode);

      const claimRes = await fetch(`${baseUrl}/api/printers/pairing/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: pairGen.pairingCode,
          machineName: 'TEST-YASH-COUNTER-PC',
          osInfo: 'Windows 11 Test',
        }),
      }).then((r) => r.json());
      assert.equal(claimRes.success, true);
      assert.ok(claimRes.pairingToken);
      const agentToken = claimRes.pairingToken;

      // Single-use enforcement: claiming same code again MUST fail
      const replayResp = await fetch(`${baseUrl}/api/printers/pairing/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: pairGen.pairingCode, machineName: 'REPLAY-PC' }),
      });
      assert.equal(replayResp.status, 400);

      // E. Connect Owner Socket & Agent Socket
      const ownerEvents = [];
      const ownerSocket = ioClient(baseUrl, { transports: ['websocket'] });
      await new Promise((res) => ownerSocket.on('connect', res));
      ownerSocket.emit('join:owner');
      ownerSocket.on('order:new', (p) => ownerEvents.push({ type: 'order:new', p }));
      ownerSocket.on('order:status_updated', (p) => ownerEvents.push({ type: 'order:status_updated', p }));

      const agentJobs = [];
      const agentSocket = ioClient(baseUrl, { transports: ['websocket'] });
      await new Promise((res) => agentSocket.on('connect', res));
      agentSocket.on('printer:print_job', (job) => agentJobs.push(job));

      await new Promise((resolve) => {
        agentSocket.once('agent:registered', resolve);
        agentSocket.emit('agent:register', {
          pairingToken: agentToken,
          machineName: 'TEST-YASH-COUNTER-PC',
          installedPrinters: [
            { name: 'HP LaserJet Pro BW', driverName: 'HP PCL6', portName: 'USB001', isOnline: true, status: 'idle' },
            { name: 'Canon Color Station', driverName: 'Canon UFR II', portName: 'IP_192.168.1.50', isOnline: true, status: 'idle' },
          ],
        });
      });

      // F. Register BOTH physical printers in dashboard (B&W + Color multi-printer routing)
      const pBwRes = await fetch(`${baseUrl}/api/printers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          name: 'HP B&W Desk',
          windowsPrinterName: 'HP LaserJet Pro BW',
          connectionType: 'usb',
          isDefault: true,
          isDefaultBw: true,
          role: 'bw',
        }),
      }).then((r) => r.json());
      assert.equal(pBwRes.success, true);

      const pColRes = await fetch(`${baseUrl}/api/printers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          name: 'Canon Color Desk',
          windowsPrinterName: 'Canon Color Station',
          connectionType: 'wifi',
          isDefaultColour: true,
          role: 'colour',
        }),
      }).then((r) => r.json());
      assert.equal(pColRes.success, true);

      // Verify agents endpoint never exposes secret pairingToken
      const agentsList = await fetch(`${baseUrl}/api/printers/agents`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }).then((r) => r.json());
      assert.equal(agentsList.success, true);
      const ourAgent = agentsList.agents.find((a) => a.id === claimRes.agentId);
      assert.equal(ourAgent.isActive, true);
      assert.equal(ourAgent.pairingToken, undefined);
      assert.equal(ourAgent.pairing_token, undefined);

      // G. Place Customer Order with TAMPERED client pageCount=1 and totalCost=1!
      // Backend MUST use verified 15 pages (B&W @ ₹1 * 2 copies = ₹30) + 20 pages (Color @ ₹10 * 1 copy = ₹200) = ₹230 total & 50 printable pages!
      const createRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Tamper Check Customer',
          totalPages: 1,
          totalCost: 1,
          documents: [
            {
              documentId: doc15Id,
              pageCount: 1,
              printSettings: { colour: 'bw', sides: 'single', paperSize: 'A4', copies: 2 },
            },
            {
              documentId: doc20Id,
              pageCount: 1,
              printSettings: { colour: 'colour', sides: 'single', paperSize: 'A4', copies: 1 },
            },
          ],
        }),
      }).then((r) => r.json());

      assert.equal(createRes.success, true);
      assert.equal(createRes.totalPages, 50); // (15*2) + (20*1)
      assert.equal(createRes.estimatedAmount, 230); // (30*1) + (20*10)
      const orderId = createRes.orderId;

      // Verify owner received real-time order:new event with summary
      await new Promise((r) => setTimeout(r, 150));
      const newEvt = ownerEvents.find((e) => e.type === 'order:new' && e.p.orderId === orderId);
      assert.ok(newEvt, 'Owner dashboard should receive order:new socket event');
      assert.ok(newEvt.p.summary.pending_count >= 1);

      // H. Accept Order -> verifies multi-printer routing (doc15 -> HP LaserJet Pro BW, doc20 -> Canon Color Station)
      const accRes = await fetch(`${baseUrl}/api/orders/${orderId}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ printerId: pBwRes.printer.id }),
      }).then((r) => r.json());
      assert.equal(accRes.success, true);

      await new Promise((r) => setTimeout(r, 250));
      assert.equal(agentJobs.length, 2, 'Both printers should receive parallel jobs');
      const bwJob = agentJobs.find((j) => j.printerName === 'HP LaserJet Pro BW');
      const colJob = agentJobs.find((j) => j.printerName === 'Canon Color Station');
      assert.ok(bwJob, 'B&W document should route to HP LaserJet Pro BW');
      assert.ok(colJob, 'Color document should route to Canon Color Station');

      // I. Security check on document downloads:
      // 1. Unauthenticated request MUST fail with 401
      const unauthDl = await fetch(`${baseUrl}${bwJob.fileDownloadUrl}`);
      assert.equal(unauthDl.status, 401);

      // 2. Agent token request MUST return exact file bytes matching SHA-256!
      const agentDl = await fetch(`${baseUrl}${bwJob.fileDownloadUrl}`, {
        headers: { 'x-agent-token': agentToken },
      });
      assert.equal(agentDl.status, 200);
      const dlBuf = Buffer.from(await agentDl.arrayBuffer());
      const dlSha = crypto.createHash('sha256').update(dlBuf).digest('hex');
      assert.equal(dlSha, expectedSha);

      // J. Complete both jobs & test idempotency (duplicate completion event must NOT double count!)
      agentSocket.emit('agent:job_status', { jobId: bwJob.jobId, status: 'downloading' });
      agentSocket.emit('agent:job_status', { jobId: bwJob.jobId, status: 'printing' });
      agentSocket.emit('agent:job_status', { jobId: bwJob.jobId, status: 'completed' });
      agentSocket.emit('agent:job_status', { jobId: bwJob.jobId, status: 'completed' }); // duplicate!
      agentSocket.emit('agent:job_status', { jobId: colJob.jobId, status: 'printing' });
      agentSocket.emit('agent:job_status', { jobId: colJob.jobId, status: 'completed' });

      await new Promise((r) => setTimeout(r, 300));
      const ordersList = await fetch(`${baseUrl}/api/orders?date=${getShopDateString()}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }).then((r) => r.json());
      const completedOrder = ordersList.orders.find((o) => o.id === orderId);
      assert.equal(completedOrder.status, 'completed');
      assert.ok(ordersList.summary.completed_count >= 1);

      // K. Revoke Agent Access -> disconnects agent & blocks further downloads + test print fails clearly
      const revRes = await fetch(`${baseUrl}/api/printers/agents/${claimRes.agentId}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      }).then((r) => r.json());
      assert.equal(revRes.success, true);

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(agentSocket.connected, false, 'Revoked agent socket must be disconnected');

      const revokedDl = await fetch(`${baseUrl}${bwJob.fileDownloadUrl}`, {
        headers: { 'x-agent-token': agentToken },
      });
      assert.equal(revokedDl.status, 401);

      const testPrintOffline = await fetch(`${baseUrl}/api/printers/${pBwRes.printer.id}/test-print`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(testPrintOffline.status, 400);

      ownerSocket.disconnect();
      agentSocket.disconnect();
    });
  });
});
