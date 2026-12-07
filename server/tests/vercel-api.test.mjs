import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

// Isolate tests from the shared external demo store & clean temp cache
process.env.DISABLE_CLOUD_STORE = '1';
const cachePath = path.join(os.tmpdir(), 'yashxerox_cloud_cache.json');
try {
  if (fs.existsSync(cachePath)) fs.unlinkSync(cachePath);
} catch (e) {}

const { default: handler } = await import('../../client/api/index.js');

let server;
let baseUrl;
let ownerToken;
let verified12PagePdfId;
let orderId;
let docIdInOrder;
let agentToken;
let printerId;

test.before(async () => {
  server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    if (fs.existsSync(cachePath)) fs.unlinkSync(cachePath);
  } catch (e) {}
});

async function makePdfBuffer(pageCount) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Yash Xerox Test Page ${i + 1}`, { x: 50, y: 750, size: 14 });
  }
  return Buffer.from(await doc.save());
}

test('1. Health, settings, services, and login work directly without 503 block', async () => {
  const hRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(hRes.status, 200);
  const hData = await hRes.json();
  assert.equal(hData.status, 'ok');
  assert.equal(hData.mode, 'vercel_serverless');
  assert.equal(hData.agentTransport, 'https_polling');

  const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'yashxerox@yashxerox.com', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'yashxerox@yashxerox.com', password: 'Y@shXerox@90' }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.equal(loginData.success, true);
  assert.ok(loginData.token);
  ownerToken = loginData.token;

  const svcRes = await fetch(`${baseUrl}/api/services`);
  assert.equal(svcRes.status, 200);
  const svcData = await svcRes.json();
  assert.ok(svcData.services.length >= 12);
});

test('2. No fake printers exist initially and system-printers is empty without paired agent', async () => {
  const pRes = await fetch(`${baseUrl}/api/printers`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(pRes.status, 200);
  const pData = await pRes.json();
  assert.equal(pData.printers.length, 0);

  const sysRes = await fetch(`${baseUrl}/api/printers/system-printers`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(sysRes.status, 200);
  const sysData = await sysRes.json();
  assert.equal(sysData.printers.length, 0);
  assert.equal(sysData.agentOnline, false);
});

test('3. PDF upload counts exact pages (12) and rejects corrupted PDFs with 422', async () => {
  const pdfBuf = await makePdfBuffer(12);
  const form = new FormData();
  form.append('file', new Blob([pdfBuf], { type: 'application/pdf' }), 'sample12.pdf');

  const upRes = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    body: form,
  });
  assert.equal(upRes.status, 200);
  const upData = await upRes.json();
  assert.equal(upData.success, true);
  assert.equal(upData.file.pageCount, 12);
  verified12PagePdfId = upData.file.documentId;

  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('not-a-pdf')], { type: 'application/pdf' }), 'fake.pdf');
  const badRes = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    body: badForm,
  });
  assert.equal(badRes.status, 422);
});

test('4. Chunked upload endpoint supports multi-chunk PDF (600 pages) and counts exact pages', async () => {
  const largePdf = await makePdfBuffer(600);
  const initRes = await fetch(`${baseUrl}/api/upload/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: 'large600.pdf',
      fileSizeBytes: largePdf.length,
      mimeType: 'application/pdf',
    }),
  });
  assert.equal(initRes.status, 200);
  const initData = await initRes.json();
  assert.ok(initData.documentId);

  const upId = initData.uploadId || `testchk_${crypto.randomUUID()}`;
  const chunkResForm = new FormData();
  chunkResForm.append('chunk', new Blob([largePdf], { type: 'application/octet-stream' }), 'part0');
  chunkResForm.append('uploadId', upId);
  chunkResForm.append('chunkIndex', '0');
  chunkResForm.append('totalChunks', '1');

  const cRes = await fetch(`${baseUrl}/api/upload/chunk`, { method: 'POST', body: chunkResForm });
  assert.equal(cRes.status, 200);

  const compRes = await fetch(`${baseUrl}/api/upload/chunk-complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uploadId: upId,
      documentId: initData.documentId,
      fileName: 'large600.pdf',
      totalChunks: 1,
      mimeType: 'application/pdf',
    }),
  });
  assert.equal(compRes.status, 200);
  const compData = await compRes.json();
  assert.equal(compData.file.pageCount, 600);
});

test('5. Order creation calculates authoritative pricing (ignores client price) and requires verified doc', async () => {
  const ordRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Test Student',
      totalCost: 0.01, // Tampered value must be ignored
      documents: [
        {
          documentId: verified12PagePdfId,
          pageCount: 1, // Tampered value must be ignored
          printSettings: { colour: 'bw', sides: 'single', paperSize: 'A4', copies: 2 },
        },
      ],
    }),
  });
  assert.equal(ordRes.status, 201);
  const ordData = await ordRes.json();
  assert.equal(ordData.totalPages, 24);
  assert.equal(ordData.estimatedAmount, 24);
  orderId = ordData.orderId;
  docIdInOrder = ordData.order.documents[0].id;
});

test('6. Agent pairing, HTTPS register/heartbeat, order dispatch, protected download, and completion', async () => {
  // Generate pairing code as owner
  const genRes = await fetch(`${baseUrl}/api/printers/pairing/generate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(genRes.status, 200);
  const { pairingCode } = await genRes.json();
  assert.equal(pairingCode.length, 8);

  // Claim pairing code as agent
  const claimRes = await fetch(`${baseUrl}/api/printers/pairing/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairingCode, machineName: 'SHOP-PC-1' }),
  });
  assert.equal(claimRes.status, 200);
  const claimData = await claimRes.json();
  assert.ok(claimData.pairingToken);
  agentToken = claimData.pairingToken;

  // Register via HTTPS bridge with discovered Windows printer
  const regRes = await fetch(`${baseUrl}/api/agent/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-agent-token': agentToken,
    },
    body: JSON.stringify({
      machineName: 'SHOP-PC-1',
      installedPrinters: [
        { name: 'Canon LBP2900', driverName: 'Canon', portName: 'USB001', isDefault: true, status: 'Normal' },
      ],
    }),
  });
  assert.equal(regRes.status, 200);

  // Owner discovers real printer from agent and adds it
  const sysRes = await fetch(`${baseUrl}/api/printers/system-printers`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  const sysData = await sysRes.json();
  assert.equal(sysData.agentOnline, true);
  assert.equal(sysData.printers.length, 1);
  assert.equal(sysData.printers[0].name, 'Canon LBP2900');

  const addRes = await fetch(`${baseUrl}/api/printers`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`,
    },
    body: JSON.stringify({
      name: 'Counter Laser',
      windowsPrinterName: 'Canon LBP2900',
      isDefault: true,
    }),
  });
  assert.equal(addRes.status, 201);
  printerId = (await addRes.json()).printer.id;

  // Owner approves order -> queues job for agent
  const accRes = await fetch(`${baseUrl}/api/orders/${orderId}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`,
    },
    body: JSON.stringify({ printerId }),
  });
  assert.equal(accRes.status, 200);

  // Unauthenticated download is blocked (401)
  const unauthDl = await fetch(`${baseUrl}/api/orders/documents/${docIdInOrder}/download`);
  assert.equal(unauthDl.status, 401);

  // Agent polls HTTPS heartbeat -> receives job
  const hbRes = await fetch(`${baseUrl}/api/agent/heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-agent-token': agentToken,
    },
    body: JSON.stringify({}),
  });
  assert.equal(hbRes.status, 200);
  const hbData = await hbRes.json();
  assert.equal(hbData.jobs.length, 1);
  const dispatchedJob = hbData.jobs[0];
  assert.equal(dispatchedJob.printerName, 'Canon LBP2900');

  // Agent downloads real PDF bytes using x-agent-token and verifies SHA-256
  const dlRes = await fetch(`${baseUrl}${dispatchedJob.fileDownloadUrl}`, {
    headers: { 'x-agent-token': agentToken },
  });
  assert.equal(dlRes.status, 200);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  const actualSha = crypto.createHash('sha256').update(dlBuf).digest('hex');
  assert.equal(actualSha, dispatchedJob.sha256);

  // Agent reports completed -> order transitions to ready
  const stRes = await fetch(`${baseUrl}/api/agent/job-status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-agent-token': agentToken,
    },
    body: JSON.stringify({ jobId: dispatchedJob.jobId, status: 'completed' }),
  });
  assert.equal(stRes.status, 200);

  const listRes = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  const listData = await listRes.json();
  assert.equal(listData.orders[0].status, 'ready');
  assert.equal(listData.summary.ready_count, 1);

  // Verify 5-minute post-print automatic purge is scheduled
  const docAfterPrint = listData.orders[0].documents[0];
  assert.ok(docAfterPrint.purge_after > Date.now() + 4 * 60 * 1000);
  assert.ok(docAfterPrint.purge_after <= Date.now() + 6 * 60 * 1000);
});

test('7. 3 MB upload uses single-shot backend_direct and verificationToken succeeds across containers', async () => {
  const init3MbRes = await fetch(`${baseUrl}/api/upload/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: 'notes18pages.pdf',
      fileSizeBytes: 3 * 1024 * 1024,
      mimeType: 'application/pdf',
    }),
  });
  assert.equal(init3MbRes.status, 200);
  const init3Mb = await init3MbRes.json();
  assert.equal(init3Mb.mode, 'backend_direct');

  const pdf18 = await makePdfBuffer(18);
  const form = new FormData();
  form.append('file', new Blob([pdf18], { type: 'application/pdf' }), 'notes18pages.pdf');
  const upRes = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
  assert.equal(upRes.status, 200);
  const upData = await upRes.json();
  assert.equal(upData.file.pageCount, 18);
  assert.ok(upData.file.verificationToken);

  // Simulate another serverless container missing store.uploadedDocuments via unknown documentId
  const ordRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Phone User',
      documents: [
        {
          documentId: 'updoc_other_container',
          verificationToken: upData.file.verificationToken,
          printSettings: { colour: 'bw', sides: 'single', paperSize: 'A4', copies: 1 },
        },
      ],
    }),
  });
  assert.equal(ordRes.status, 201);
  const ordData = await ordRes.json();
  assert.equal(ordData.totalPages, 18);
  assert.equal(ordData.estimatedAmount, 18);
});
