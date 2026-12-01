import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

// Lazy-loaded optional SDKs so cold starts on /api/health, /auth/login, /orders, /agent/*
// never fail at module load even under strict serverless bundlers.
let cachedPdfLib = null;
async function getPdfLib() {
  if (!cachedPdfLib) {
    cachedPdfLib = await import('pdf-lib');
  }
  return cachedPdfLib;
}

let cachedBusboy = null;
async function getBusboy() {
  if (!cachedBusboy) {
    const mod = await import('busboy');
    cachedBusboy = mod.default || mod;
  }
  return cachedBusboy;
}

let cachedS3Sdk = null;
async function getS3Sdk() {
  if (!cachedS3Sdk) {
    const [s3, presigner] = await Promise.all([
      import('@aws-sdk/client-s3'),
      import('@aws-sdk/s3-request-presigner'),
    ]);
    cachedS3Sdk = { ...s3, getSignedUrl: presigner.getSignedUrl };
  }
  return cachedS3Sdk;
}

const SHOP_TIMEZONE = process.env.SHOP_TIMEZONE || 'Asia/Kolkata';
const CLOUD_STORE_URL = 'https://api.restful-api.dev/objects';
const CLOUD_STORE_ID = process.env.CLOUD_STORE_OBJECT_ID || 'ff808181a09d98f701a2224873c671d2';
const TOKEN_SECRET = process.env.JWT_SECRET || 'yash-xerox-vercel-secret-key-2026';

const TMP_ROOT = os.tmpdir();
const LOCAL_STORE_CACHE = path.join(TMP_ROOT, 'yashxerox_cloud_cache.json');
const UPLOAD_ROOT = path.join(TMP_ROOT, 'yx_uploads');
const CHUNK_ROOT = path.join(TMP_ROOT, 'yx_chunks');

const SUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.txt',
]);

const OFFICE_EXTENSIONS_NEEDING_LIBREOFFICE = new Set([
  '.docx',
  '.doc',
  '.pptx',
  '.ppt',
  '.xlsx',
  '.xls',
  '.odt',
  '.rtf',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
]);

const MAX_S3_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB with S3/R2
const MAX_VERCEL_TMP_BYTES = 50 * 1024 * 1024; // 50 MB when running without S3 on Vercel /tmp
const AGENT_HEARTBEAT_TTL_MS = 45000;

let memoryStoreCache = null;

// ---------------------------------------------------------------------------
// Shop Timezone Date Helpers (Asia/Kolkata)
// ---------------------------------------------------------------------------
function getShopDateString(inputDate = new Date()) {
  const date = inputDate instanceof Date ? inputDate : new Date(inputDate);
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: SHOP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (e) {}
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getShopDateOffsetString(daysOffset = 0, baseDate = new Date()) {
  const todayStr = getShopDateString(baseDate);
  const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + daysOffset));
  return dt.toISOString().slice(0, 10);
}

function getShopMonthStartString(baseDate = new Date()) {
  return `${getShopDateString(baseDate).slice(0, 7)}-01`;
}

function getShopHour(inputDate = new Date()) {
  const date = inputDate instanceof Date ? inputDate : new Date(inputDate);
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: SHOP_TIMEZONE,
      hour: 'numeric',
      hour12: false,
    });
    const val = parseInt(formatter.format(date), 10);
    if (!Number.isNaN(val)) return val % 24;
  } catch (e) {}
  return date.getHours();
}

// ---------------------------------------------------------------------------
// S3 / Cloudflare R2 Helper (Optional: enabled when env vars exist on Vercel)
// ---------------------------------------------------------------------------
let s3ClientInstance = null;
function isS3Configured() {
  return Boolean(
    process.env.S3_BUCKET &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY
  );
}

async function getS3Client() {
  if (!isS3Configured()) return null;
  if (!s3ClientInstance) {
    const { S3Client } = await getS3Sdk();
    const cfg = {
      region: process.env.S3_REGION || 'auto',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    };
    if (process.env.S3_ENDPOINT) {
      cfg.endpoint = process.env.S3_ENDPOINT;
    }
    if (process.env.S3_FORCE_PATH_STYLE === 'true') {
      cfg.forcePathStyle = true;
    }
    s3ClientInstance = new S3Client(cfg);
  }
  return s3ClientInstance;
}

async function s3PutBuffer(key, buffer, contentType = 'application/octet-stream') {
  const client = await getS3Client();
  const { PutObjectCommand } = await getS3Sdk();
  await client.send(
    new PutObjectCommand({
      Bucket: process.env.S3_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: contentType,
    })
  );
}

async function s3GetBuffer(key) {
  const client = await getS3Client();
  const { GetObjectCommand } = await getS3Sdk();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: process.env.S3_BUCKET,
      Key: key,
    })
  );
  const chunks = [];
  for await (const chunk of res.Body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Password Hashing & Stateless Signed Owner Tokens
// ---------------------------------------------------------------------------
function hashPassword(plain, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(plain, storedHash) {
  if (!plain || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const expected = crypto.scryptSync(plain, salt, 64);
  const actual = Buffer.from(keyHex, 'hex');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function signToken(payloadObj) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'YX' })).toString('base64url');
  const payload = {
    ...payloadObj,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');
  return `${headerB64}.${payloadB64}.${sig}`;
}

function verifyToken(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    const expectedSig = crypto
      .createHmac('sha256', TOKEN_SECRET)
      .update(`${h}.${p}`)
      .digest('base64url');
    const bufA = Buffer.from(s);
    const bufB = Buffer.from(expectedSig);
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (!decoded.exp || decoded.exp < Date.now()) return null;
    return decoded;
  } catch (e) {
    return null;
  }
}

function parseCookies(cookieHeader = '') {
  const map = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return map;
}

function extractOwnerToken(req, parsedUrl) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const qToken = parsedUrl.searchParams.get('token');
  if (qToken) return qToken;
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies.yx_token || null;
}

function extractAgentToken(req) {
  const hdr = req.headers['x-agent-token'];
  if (hdr) return String(hdr).trim();
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Agent ')) return auth.slice(6).trim();
  return null;
}

function requireOwner(req, res, parsedUrl, store) {
  const token = extractOwnerToken(req, parsedUrl);
  const decoded = verifyToken(token);
  if (!decoded || !decoded.ownerId) {
    res.status(401).json({ success: false, message: 'Authentication required. Please log in again.' });
    return null;
  }
  const owner = store.owners.find((o) => o.id === decoded.ownerId) || store.owners[0];
  return owner;
}

// ---------------------------------------------------------------------------
// Initial Clean Store Seed (Single Shop: Yash Xerox, Zero Fake Printers)
// ---------------------------------------------------------------------------
function createDefaultStore() {
  const today = getShopDateString();
  return {
    version: 3,
    nextIds: {
      printer: 1,
      agent: 1,
      pairing: 1,
      service: 13,
      order: 1,
      orderDoc: 1,
      printJob: 1,
    },
    owners: [
      {
        id: 1,
        name: 'Yash Xerox Owner',
        email: 'yashxerox@yashxerox.com',
        password_hash: hashPassword('Y@shXerox@90'),
        must_change_password: false,
      },
    ],
    settings: {
      id: 1,
      is_open: true,
      shop_name: 'Yash Xerox',
      tagline: 'Your documents, ready to print.',
      contact_phone: '+91 98765 43210',
      contact_address: 'Shop No. 4, College Road, Near University Gate',
      business_hours: '8:00 AM - 9:00 PM',
      max_upload_size_mb: 1024,
      document_retention_days: 7,
      default_printer_ppm: 20,
      announcement: 'Welcome to Yash Xerox! High-speed automated document printing.',
    },
    qrSettings: {
      id: 1,
      qr_destination_url: 'https://xerox-lovat.vercel.app/',
      label: 'Permanent Shop Counter QR Code',
      updated_at: new Date().toISOString(),
    },
    services: [
      { id: 1, name: 'B&W Xerox / A4 Print', code: 'bw_a4', category: 'print', price_per_unit: '1.00', unit_type: 'page', is_enabled: true, is_default: true, min_quantity: 1 },
      { id: 2, name: 'Colour Xerox / A4 Print', code: 'colour_a4', category: 'print', price_per_unit: '10.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 3, name: 'B&W A3 Print', code: 'bw_a3', category: 'print', price_per_unit: '3.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 4, name: 'Colour A3 Print', code: 'colour_a3', category: 'print', price_per_unit: '20.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 5, name: 'B&W A5 Print', code: 'bw_a5', category: 'print', price_per_unit: '1.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 6, name: 'Colour A5 Print', code: 'colour_a5', category: 'print', price_per_unit: '8.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 7, name: 'Legal B&W Print', code: 'bw_legal', category: 'print', price_per_unit: '1.50', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 8, name: 'Legal Colour Print', code: 'colour_legal', category: 'print', price_per_unit: '12.00', unit_type: 'page', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 9, name: 'Document Lamination', code: 'lamination', category: 'lamination', price_per_unit: '20.00', unit_type: 'item', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 10, name: 'Spiral Binding', code: 'spiral_binding', category: 'binding', price_per_unit: '30.00', unit_type: 'item', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 11, name: 'Book Binding', code: 'book_binding', category: 'binding', price_per_unit: '50.00', unit_type: 'item', is_enabled: true, is_default: false, min_quantity: 1 },
      { id: 12, name: 'Hard Binding', code: 'hard_binding', category: 'binding', price_per_unit: '80.00', unit_type: 'item', is_enabled: true, is_default: false, min_quantity: 1 },
    ],
    printers: [], // Never seed fake printers! Must be added via paired Windows Printer Agent.
    printerAgents: [],
    pairingCodes: [],
    testPrints: [],
    uploadedDocuments: [],
    orders: [],
    printJobs: [],
    dailyEarnings: {
      [today]: {
        business_date: today,
        total_orders: 0,
        accepted_orders: 0,
        completed_orders: 0,
        rejected_orders: 0,
        accepted_revenue: 0,
        completed_revenue: 0,
        collected_revenue: 0,
        outstanding_revenue: 0,
        pages_printed: 0,
        copies_printed: 0,
      },
    },
  };
}

function hydrateStoreShape(raw) {
  const def = createDefaultStore();
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.services) || !raw.settings) {
    return def;
  }
  const store = {
    ...def,
    ...raw,
    nextIds: { ...def.nextIds, ...(raw.nextIds || {}) },
    settings: { ...def.settings, ...(raw.settings || {}) },
    qrSettings: { ...def.qrSettings, ...(raw.qrSettings || {}) },
    owners: Array.isArray(raw.owners) && raw.owners.length > 0 ? raw.owners : def.owners,
    services: Array.isArray(raw.services) && raw.services.length > 0 ? raw.services : def.services,
    printers: Array.isArray(raw.printers) ? raw.printers : [],
    printerAgents: Array.isArray(raw.printerAgents) ? raw.printerAgents : [],
    pairingCodes: Array.isArray(raw.pairingCodes) ? raw.pairingCodes : [],
    testPrints: Array.isArray(raw.testPrints) ? raw.testPrints : [],
    uploadedDocuments: Array.isArray(raw.uploadedDocuments) ? raw.uploadedDocuments : [],
    orders: Array.isArray(raw.orders) ? raw.orders : [],
    printJobs: Array.isArray(raw.printJobs) ? raw.printJobs : [],
    dailyEarnings: raw.dailyEarnings && typeof raw.dailyEarnings === 'object' ? raw.dailyEarnings : def.dailyEarnings,
  };

  // Prune stale metadata so cloud JSON store stays lean and fast
  const now = Date.now();
  store.pairingCodes = store.pairingCodes.filter(
    (p) => !p.is_used && new Date(p.expires_at).getTime() > now
  );
  store.testPrints = store.testPrints.filter(
    (tp) => now - new Date(tp.createdAt).getTime() < 5 * 60 * 1000
  );
  if (store.uploadedDocuments.length > 300) {
    store.uploadedDocuments = store.uploadedDocuments.slice(-200);
  }
  if (store.printJobs.length > 500) {
    store.printJobs = store.printJobs.slice(-300);
  }
  if (store.orders.length > 300) {
    store.orders = store.orders.slice(-250);
  }

  return store;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loadStore() {
  if (!process.env.DISABLE_CLOUD_STORE) {
    try {
      const r = await fetchJsonWithTimeout(`${CLOUD_STORE_URL}/${CLOUD_STORE_ID}`);
      if (r.ok) {
        const json = await r.json();
        if (json?.data && json.data.version === 3) {
          const hydrated = hydrateStoreShape(json.data);
          memoryStoreCache = hydrated;
          try {
            fs.writeFileSync(LOCAL_STORE_CACHE, JSON.stringify(hydrated));
          } catch (e) {}
          return hydrated;
        }
      }
    } catch (e) {}
  }

  if (memoryStoreCache) return memoryStoreCache;

  try {
    if (fs.existsSync(LOCAL_STORE_CACHE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_STORE_CACHE, 'utf8'));
      const hydrated = hydrateStoreShape(parsed);
      memoryStoreCache = hydrated;
      return hydrated;
    }
  } catch (e) {}

  const fresh = createDefaultStore();
  await saveStore(fresh);
  return fresh;
}

async function saveStore(store) {
  const hydrated = hydrateStoreShape(store);
  memoryStoreCache = hydrated;
  try {
    fs.writeFileSync(LOCAL_STORE_CACHE, JSON.stringify(hydrated));
  } catch (e) {}

  if (!process.env.DISABLE_CLOUD_STORE) {
    try {
      await fetchJsonWithTimeout(`${CLOUD_STORE_URL}/${CLOUD_STORE_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Yash Xerox Cloud Store v3',
          data: hydrated,
        }),
      });
    } catch (e) {}
  }
  return hydrated;
}

// ---------------------------------------------------------------------------
// Authoritative Integer-Paise Price Calculator (mirrors server/utils/priceCalculator.js)
// ---------------------------------------------------------------------------
function toPaise(rupees) {
  const n = Number(rupees);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function fromPaise(paise) {
  return Number((paise / 100).toFixed(2));
}

function parsePageSelectionCount(pageSelection, totalDocumentPages) {
  if (!Number.isInteger(totalDocumentPages) || totalDocumentPages < 1) {
    throw new Error('Document page count is missing or invalid.');
  }
  if (!pageSelection || String(pageSelection).trim().toLowerCase() === 'all') {
    return totalDocumentPages;
  }
  const parts = String(pageSelection)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const selected = new Set();
  for (const part of parts) {
    if (part.includes('-')) {
      const [sStr, eStr] = part.split('-').map((s) => s.trim());
      const s = Math.max(1, parseInt(sStr, 10) || 1);
      const e = Math.min(totalDocumentPages, parseInt(eStr, 10) || totalDocumentPages);
      for (let i = s; i <= e; i++) selected.add(i);
    } else {
      const pg = parseInt(part, 10);
      if (pg >= 1 && pg <= totalDocumentPages) selected.add(pg);
    }
  }
  return selected.size > 0 ? selected.size : totalDocumentPages;
}

function calculateDocumentPriceSync(doc, servicesMap) {
  const settings =
    typeof doc.printSettings === 'string'
      ? JSON.parse(doc.printSettings || '{}')
      : doc.printSettings || {};

  const verifiedPageCount = parseInt(doc.pageCount, 10);
  if (!Number.isInteger(verifiedPageCount) || verifiedPageCount < 1) {
    throw new Error(
      `Cannot calculate price for "${doc.originalName || 'Document'}": verified page count is missing.`
    );
  }

  const pagesToPrint = parsePageSelectionCount(settings.pageSelection, verifiedPageCount);
  const copies = Math.max(1, parseInt(settings.copies, 10) || 1);
  const colorMode = (settings.colour || 'bw').toLowerCase() === 'colour' ? 'colour' : 'bw';
  const paperSize = (settings.paperSize || 'A4').toUpperCase();
  const sides = (settings.sides || 'single').toLowerCase() === 'double' ? 'double' : 'single';

  let serviceCode = 'bw_a4';
  if (paperSize === 'A3') serviceCode = colorMode === 'colour' ? 'colour_a3' : 'bw_a3';
  else if (paperSize === 'A5') serviceCode = colorMode === 'colour' ? 'colour_a5' : 'bw_a5';
  else if (paperSize === 'LEGAL') serviceCode = colorMode === 'colour' ? 'colour_legal' : 'bw_legal';
  else serviceCode = colorMode === 'colour' ? 'colour_a4' : 'bw_a4';

  const fallbackService = servicesMap[colorMode === 'colour' ? 'colour_a4' : 'bw_a4'];
  const service = servicesMap[serviceCode] || fallbackService;
  if (service && service.is_enabled === false) {
    throw new Error(`Selected service "${service.name}" is currently disabled by shop.`);
  }

  const ratePerPage = service
    ? parseFloat(service.price_per_unit)
    : colorMode === 'colour'
    ? 10.0
    : 1.0;
  const ratePaise = toPaise(ratePerPage);
  const minQty = service ? Math.max(1, parseInt(service.min_quantity, 10) || 1) : 1;

  const logicalPages = pagesToPrint * copies;
  const sheetsPerCopy = sides === 'double' ? Math.ceil(pagesToPrint / 2) : pagesToPrint;
  const physicalSheets = sheetsPerCopy * copies;
  const billableUnits = Math.max(physicalSheets, minQty);
  const printCostPaise = billableUnits * ratePaise;

  let servicesCostPaise = 0;
  const appliedServices = [];
  const processedCodes = new Set();

  if (settings.binding && settings.binding !== 'none') {
    const bindCode = String(settings.binding).toLowerCase().replace(/ /g, '_');
    const bindSvc = servicesMap[bindCode] || servicesMap[settings.binding];
    let bPrice = 0;
    let bName = 'Binding';
    if (bindSvc) {
      if (bindSvc.is_enabled === false) {
        throw new Error(`Binding service "${bindSvc.name}" is currently disabled.`);
      }
      bPrice = parseFloat(bindSvc.price_per_unit);
      bName = bindSvc.name;
    } else if (bindCode.includes('hard')) {
      bPrice = 80;
      bName = 'Hard Binding';
    } else if (bindCode.includes('book')) {
      bPrice = 50;
      bName = 'Book Binding';
    } else if (bindCode.includes('spiral')) {
      bPrice = 30;
      bName = 'Spiral Binding';
    }
    const bindItemPaise = toPaise(bPrice) * copies;
    servicesCostPaise += bindItemPaise;
    processedCodes.add(bindCode);
    appliedServices.push({
      code: bindCode,
      name: bName,
      cost: fromPaise(bindItemPaise),
      unit_type: 'item',
      price_per_unit: bPrice,
    });
  }

  if (Array.isArray(settings.services)) {
    for (const sKey of settings.services) {
      const codeKey = String(sKey).toLowerCase().replace(/ /g, '_');
      if (processedCodes.has(codeKey) || codeKey === 'none') continue;
      const svc = servicesMap[sKey] || servicesMap[codeKey];
      if (svc && svc.is_enabled !== false) {
        const svcPrice = parseFloat(svc.price_per_unit);
        const svcPaise = toPaise(svcPrice);
        let costPaise = copies * svcPaise;
        if (svc.unit_type === 'page') costPaise = logicalPages * svcPaise;
        else if (svc.unit_type === 'sheet') costPaise = physicalSheets * svcPaise;
        servicesCostPaise += costPaise;
        processedCodes.add(codeKey);
        appliedServices.push({
          code: svc.code,
          name: svc.name,
          cost: fromPaise(costPaise),
          unit_type: svc.unit_type,
          price_per_unit: svcPrice,
        });
      }
    }
  }

  const documentTotalPaise = printCostPaise + servicesCostPaise;
  return {
    documentName: doc.originalName || 'Document',
    actualPages: verifiedPageCount,
    pagesToPrint,
    totalPrintedPages: logicalPages,
    physicalSheets,
    billableUnits,
    copies,
    colorMode,
    paperSize,
    sides,
    ratePerPage,
    printCost: fromPaise(printCostPaise),
    appliedServices,
    servicesCost: fromPaise(servicesCostPaise),
    documentTotal: fromPaise(documentTotalPaise),
    documentTotalPaise,
  };
}

function calculateOrderTotalSync(documents, servicesList) {
  const servicesMap = {};
  for (const s of servicesList) {
    servicesMap[s.code] = s;
    servicesMap[s.id] = s;
  }
  let totalPages = 0;
  let totalPhysicalSheets = 0;
  let totalCopies = 0;
  let grandTotalPaise = 0;
  const documentBreakdowns = [];

  for (const doc of documents) {
    const b = calculateDocumentPriceSync(doc, servicesMap);
    totalPages += b.totalPrintedPages;
    totalPhysicalSheets += b.physicalSheets;
    totalCopies += b.copies;
    grandTotalPaise += b.documentTotalPaise;
    documentBreakdowns.push(b);
  }

  return {
    totalPages,
    totalPhysicalSheets,
    totalCopies,
    grandTotal: fromPaise(grandTotalPaise),
    documentBreakdowns,
  };
}

// ---------------------------------------------------------------------------
// Exact Document Processing & Verification (Zero Fake Page Counts)
// ---------------------------------------------------------------------------
class DocumentError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function wrapTextLines(text, maxCharsPerLine = 92) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  const lines = [];
  for (const line of rawLines) {
    if (line.length <= maxCharsPerLine) {
      lines.push(line);
    } else {
      let rem = line;
      while (rem.length > maxCharsPerLine) {
        lines.push(rem.slice(0, maxCharsPerLine));
        rem = rem.slice(maxCharsPerLine);
      }
      if (rem.length > 0) lines.push(rem);
    }
  }
  return lines.length > 0 ? lines : [' '];
}

async function verifyAndNormalizeBuffer(rawBuffer, originalName, mimeType = '') {
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new DocumentError('EMPTY_FILE', `Uploaded file "${originalName}" is empty (0 bytes).`, 400);
  }

  const ext = path.extname(originalName || '').toLowerCase();
  if (OFFICE_EXTENSIONS_NEEDING_LIBREOFFICE.has(ext)) {
    throw new DocumentError(
      'OFFICE_NEEDS_CONVERSION',
      `File "${originalName}" (${ext.toUpperCase()}) requires LibreOffice conversion on a Shop PC Backend. Please export it to PDF (Save As -> PDF) before uploading directly on the web.`,
      415
    );
  }
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw new DocumentError(
      'UNSUPPORTED_FORMAT',
      `Unsupported format "${ext || 'unknown'}". Please upload PDF, PNG, JPG, or TXT files.`,
      415
    );
  }

  // 1. PDF — Exact Page Count Verification
  const { PDFDocument, PageSizes, StandardFonts, rgb } = await getPdfLib();
  if (ext === '.pdf') {
    const header = rawBuffer.subarray(0, 16).toString('latin1');
    if (!header.includes('%PDF-')) {
      throw new DocumentError(
        'CORRUPTED_PDF',
        `File "${originalName}" does not appear to be a valid PDF document.`,
        422
      );
    }
    try {
      const pdfDoc = await PDFDocument.load(rawBuffer, { ignoreEncryption: false });
      const pageCount = pdfDoc.getPageCount();
      if (!Number.isInteger(pageCount) || pageCount < 1) {
        throw new DocumentError('EMPTY_PDF', `PDF "${originalName}" contains 0 pages.`, 422);
      }
      return {
        pageCount,
        isNormalized: false,
        printReadyBuffer: rawBuffer,
        printReadyMimeType: 'application/pdf',
      };
    } catch (err) {
      if (err instanceof DocumentError) throw err;
      const msg = (err.message || '').toLowerCase();
      if (msg.includes('encrypt') || msg.includes('password')) {
        throw new DocumentError(
          'ENCRYPTED_PDF',
          `PDF "${originalName}" is password-protected or encrypted. Please remove the password before uploading.`,
          422
        );
      }
      throw new DocumentError(
        'CORRUPTED_PDF',
        `Could not read exact pages of "${originalName}": PDF may be corrupted (${err.message}).`,
        422
      );
    }
  }

  // 2. Images (PNG / JPG / JPEG) — Wrap on A4 PDF Page (Verified 1 page)
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    try {
      const pdfDoc = await PDFDocument.create();
      const [a4W, a4H] = PageSizes.A4;
      const margin = 36;
      const img =
        ext === '.png' ? await pdfDoc.embedPng(rawBuffer) : await pdfDoc.embedJpg(rawBuffer);
      const maxW = a4W - margin * 2;
      const maxH = a4H - margin * 2;
      const scale = Math.min(maxW / img.width, maxH / img.height, 1);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const page = pdfDoc.addPage([a4W, a4H]);
      page.drawImage(img, {
        x: (a4W - drawW) / 2,
        y: (a4H - drawH) / 2,
        width: drawW,
        height: drawH,
      });
      const outBytes = await pdfDoc.save();
      return {
        pageCount: 1,
        isNormalized: true,
        printReadyBuffer: Buffer.from(outBytes),
        printReadyMimeType: 'application/pdf',
      };
    } catch (err) {
      throw new DocumentError(
        'CORRUPTED_IMAGE',
        `Image "${originalName}" is corrupted or unreadable (${err.message}).`,
        422
      );
    }
  }

  // 3. Plain Text (.txt) — Paginate into A4 PDF and count exact generated pages
  const textContent = rawBuffer.toString('utf8');
  const lines = wrapTextLines(textContent, 90);
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const [a4W, a4H] = PageSizes.A4;
  const margin = 36;
  const fontSize = 10.5;
  const lineHeight = 14;
  const linesPerPage = Math.max(1, Math.floor((a4H - margin * 2) / lineHeight));

  for (let i = 0; i < lines.length; i += linesPerPage) {
    const page = pdfDoc.addPage([a4W, a4H]);
    const slice = lines.slice(i, i + linesPerPage);
    let y = a4H - margin - fontSize;
    for (const line of slice) {
      const safeText = line.replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?');
      page.drawText(safeText, { x: margin, y, size: fontSize, font, color: rgb(0.1, 0.1, 0.1) });
      y -= lineHeight;
    }
  }

  const pdfBytes = await pdfDoc.save();
  return {
    pageCount: pdfDoc.getPageCount(),
    isNormalized: true,
    printReadyBuffer: Buffer.from(pdfBytes),
    printReadyMimeType: 'application/pdf',
  };
}

async function storeAndProcessBuffer({
  store,
  documentId = null,
  rawBuffer,
  originalName,
  mimeType,
  alreadyInS3Key = null,
}) {
  const docId = documentId || `updoc_${crypto.randomUUID()}`;
  const ext = path.extname(originalName || '').toLowerCase();
  const baseId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const storedFilename = `doc-${baseId}${ext}`;
  const rawStorageKey = alreadyInS3Key || `raw/${storedFilename}`;

  const norm = await verifyAndNormalizeBuffer(rawBuffer, originalName, mimeType);
  const printReadyBuffer = norm.printReadyBuffer;
  const sha256 = crypto.createHash('sha256').update(printReadyBuffer).digest('hex');

  const printReadyKey = norm.isNormalized
    ? `documents/normalized-${baseId}.pdf`
    : alreadyInS3Key || `documents/${storedFilename}`;
  const finalStoredFilename = path.basename(printReadyKey);
  const provider = isS3Configured() ? 's3' : 'tmp';

  if (isS3Configured()) {
    if (!alreadyInS3Key) {
      await s3PutBuffer(rawStorageKey, rawBuffer, mimeType || 'application/octet-stream');
    }
    if (norm.isNormalized || (!alreadyInS3Key && printReadyKey !== rawStorageKey)) {
      await s3PutBuffer(printReadyKey, printReadyBuffer, norm.printReadyMimeType);
    }
  } else {
    fs.mkdirSync(path.join(UPLOAD_ROOT, 'raw'), { recursive: true });
    fs.mkdirSync(path.join(UPLOAD_ROOT, 'documents'), { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_ROOT, rawStorageKey), rawBuffer);
    fs.writeFileSync(path.join(UPLOAD_ROOT, printReadyKey), printReadyBuffer);
  }

  const retentionDays = Math.max(1, parseInt(store.settings.document_retention_days, 10) || 7);
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const record = {
    id: docId,
    documentId: docId,
    originalName,
    storedFilename: finalStoredFilename,
    storageProvider: provider,
    storageKey: printReadyKey,
    rawStorageKey,
    sha256Checksum: sha256,
    fileSizeBytes: rawBuffer.length,
    mimeType: mimeType || 'application/octet-stream',
    pageCount: norm.pageCount,
    isNormalized: Boolean(norm.isNormalized),
    processingStatus: 'ready',
    expiresAt,
    createdAt: new Date().toISOString(),
  };

  store.uploadedDocuments = store.uploadedDocuments.filter((d) => d.id !== docId);
  store.uploadedDocuments.push(record);
  await saveStore(store);

  return {
    documentId: docId,
    id: docId,
    originalName,
    storedFilename: finalStoredFilename,
    filePath: printReadyKey,
    storageKey: printReadyKey,
    rawStorageKey,
    storageProvider: provider,
    fileSizeBytes: rawBuffer.length,
    sha256,
    mimeType: record.mimeType,
    pageCount: norm.pageCount,
    isNormalized: Boolean(norm.isNormalized),
    processingStatus: 'ready',
  };
}

// ---------------------------------------------------------------------------
// Request Body & Multipart Parsers
// ---------------------------------------------------------------------------
async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  return JSON.parse(text);
}

async function parseMultipart(req) {
  const Busboy = await getBusboy();
  return new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { fileSize: MAX_VERCEL_TMP_BYTES, files: 2 },
    });
    const fields = {};
    let fileResult = null;
    let fileLimitHit = false;

    bb.on('field', (name, val) => {
      fields[name] = val;
    });

    bb.on('file', (fieldname, stream, info) => {
      const chunks = [];
      stream.on('limit', () => {
        fileLimitHit = true;
      });
      stream.on('data', (d) => chunks.push(d));
      stream.on('end', () => {
        if (!fileResult) {
          fileResult = {
            fieldname,
            filename: info.filename || 'document',
            mimeType: info.mimeType || 'application/octet-stream',
            buffer: Buffer.concat(chunks),
          };
        }
      });
    });

    bb.on('error', reject);
    bb.on('close', () => {
      if (fileLimitHit) {
        return reject(
          new DocumentError(
            'FILE_TOO_LARGE',
            'File exceeds serverless direct limit without S3 configured.',
            413
          )
        );
      }
      resolve({ fields, file: fileResult });
    });

    req.pipe(bb);
  });
}

// ---------------------------------------------------------------------------
// Live Agent & Summary Helpers
// ---------------------------------------------------------------------------
function isAgentLiveOnline(agent) {
  if (!agent || agent.isRevoked || !agent.isPaired || !agent.isActive) return false;
  if (!agent.lastHeartbeatAt) return false;
  return Date.now() - new Date(agent.lastHeartbeatAt).getTime() < AGENT_HEARTBEAT_TTL_MS;
}

function getTodaySummary(store) {
  const todayStr = getShopDateString();
  const todayOrders = store.orders.filter((o) => o.business_date === todayStr);
  return {
    total_today: todayOrders.length,
    pending_count: todayOrders.filter((o) => o.status === 'pending').length,
    accepted_count: todayOrders.filter((o) => o.status === 'accepted').length,
    printing_count: todayOrders.filter((o) => o.status === 'printing').length,
    ready_count: todayOrders.filter((o) => o.status === 'ready').length,
    completed_count: todayOrders.filter((o) => o.status === 'completed').length,
    rejected_count: todayOrders.filter((o) => o.status === 'rejected').length,
  };
}

function ensureDailyEarningsBucket(store, businessDate) {
  if (!store.dailyEarnings[businessDate]) {
    store.dailyEarnings[businessDate] = {
      business_date: businessDate,
      total_orders: 0,
      accepted_orders: 0,
      completed_orders: 0,
      rejected_orders: 0,
      accepted_revenue: 0,
      completed_revenue: 0,
      collected_revenue: 0,
      outstanding_revenue: 0,
      pages_printed: 0,
      copies_printed: 0,
    };
  }
  return store.dailyEarnings[businessDate];
}

function enrichOrderForClient(store, order) {
  const printer = store.printers.find((p) => p.id === order.printer_id);
  const jobs = store.printJobs.filter((j) => j.order_id === order.id);
  return {
    ...order,
    printer_name: printer ? printer.name : order.printer_name || null,
    windows_printer_name: printer ? printer.windows_printer_name : null,
    documents: order.documents || [],
    print_jobs: jobs,
  };
}

function enrichPrinterForClient(store, printer) {
  const agent = store.printerAgents.find((a) => a.id === printer.agent_id);
  const agentOnline = agent ? isAgentLiveOnline(agent) : false;
  const queuedJobs = store.printJobs.filter(
    (j) => j.printer_id === printer.id && j.status === 'queued'
  ).length;
  const activeJob = store.printJobs.find(
    (j) =>
      j.printer_id === printer.id &&
      ['assigned', 'downloading', 'spooling', 'printing'].includes(j.status)
  );
  return {
    ...printer,
    agent_machine_name: agent ? agent.machineName : null,
    agent_is_active: agent ? agent.isActive : false,
    agent_is_revoked: agent ? agent.isRevoked : false,
    agent_online: agentOnline,
    is_online: printer.is_online !== false && printer.status !== 'disconnected',
    queued_jobs_count: queuedJobs,
    current_job: activeJob
      ? {
          jobId: activeJob.id,
          orderId: activeJob.order_id,
          documentId: activeJob.order_document_id,
          status: activeJob.status,
          startedAt: activeJob.started_at,
        }
      : null,
  };
}

function resolvePrinterForOrder(store, printerId) {
  if (store.printers.length === 0) {
    throw new DocumentError(
      'NO_PRINTERS_CONFIGURED',
      'No real physical printer is registered. Pair your Windows PC Printer Agent and add a printer first.',
      400
    );
  }
  let target = null;
  if (printerId) {
    target = store.printers.find((p) => String(p.id) === String(printerId));
    if (!target) {
      throw new DocumentError('PRINTER_NOT_FOUND', 'Selected physical printer was not found.', 404);
    }
  } else {
    target =
      store.printers.find((p) => p.is_default && p.is_enabled && p.status !== 'disconnected') ||
      store.printers.find((p) => p.is_enabled && p.status !== 'disconnected');
    if (!target) {
      throw new DocumentError(
        'NO_ENABLED_PRINTER',
        'No enabled online printer is available. Enable a printer in the Printers dashboard.',
        400
      );
    }
  }

  if (target.is_enabled === false || target.is_online === false || target.status === 'disconnected') {
    throw new DocumentError(
      'PRINTER_DISABLED',
      `Printer "${target.name}" is disabled or disconnected. Enable it before dispatching.`,
      400
    );
  }

  const agent = store.printerAgents.find((a) => a.id === target.agent_id);
  if (!agent || !isAgentLiveOnline(agent)) {
    throw new DocumentError(
      'AGENT_OFFLINE',
      `Cannot print on "${target.name}": Windows Printer Agent PC is offline. Start Yash Xerox Printer Agent on your shop Windows PC.`,
      400
    );
  }
  return target;
}

function enqueueJobsForOrder(store, order, defaultPrinterId, docPrinterMap = {}) {
  const createdJobs = [];
  for (const doc of order.documents || []) {
    const existingActive = store.printJobs.find(
      (j) =>
        j.order_document_id === doc.id &&
        ['queued', 'assigned', 'downloading', 'spooling', 'printing', 'completed'].includes(j.status)
    );
    if (existingActive) continue;

    const mappedPrinterId = docPrinterMap[doc.id] || docPrinterMap[String(doc.id)] || defaultPrinterId;
    const printer = store.printers.find((p) => String(p.id) === String(mappedPrinterId)) ||
      store.printers.find((p) => p.id === defaultPrinterId);

    const jobId = `job_${crypto.randomUUID()}`;
    const job = {
      id: jobId,
      order_id: order.id,
      order_document_id: doc.id,
      printer_id: printer.id,
      agent_id: printer.agent_id,
      token_number: order.token_number,
      document_name: doc.original_name,
      windows_printer_name: printer.windows_printer_name,
      print_settings: doc.print_settings,
      sha256_checksum: doc.sha256_checksum,
      storage_key: doc.storage_key,
      fileDownloadUrl: `/api/orders/documents/${doc.id}/download`,
      idempotency_key: `${order.id}:${doc.id}`,
      status: 'queued',
      retry_count: 0,
      error_message: null,
      assigned_at: null,
      started_at: null,
      completed_at: null,
      created_at: new Date().toISOString(),
    };
    store.printJobs.push(job);
    createdJobs.push(job);
  }
  return createdJobs;
}

function formatJobsForAgent(jobs) {
  return jobs.map((j) => {
    let settings = {};
    try {
      settings =
        typeof j.print_settings === 'string'
          ? JSON.parse(j.print_settings || '{}')
          : j.print_settings || {};
    } catch (e) {}
    return {
      jobId: j.id,
      idempotencyKey: j.idempotency_key || j.id,
      orderId: j.order_id,
      orderDocumentId: j.order_document_id,
      tokenNumber: j.token_number,
      documentName: j.document_name,
      printerId: j.printer_id,
      printerName: j.windows_printer_name,
      printSettings: settings,
      fileDownloadUrl: j.fileDownloadUrl,
      sha256: j.sha256_checksum,
    };
  });
}

// ---------------------------------------------------------------------------
// Main Vercel Serverless API Router
// ---------------------------------------------------------------------------
function attachResponseHelpers(res) {
  if (typeof res.status !== 'function') {
    res.status = function status(code) {
      res.statusCode = code;
      return res;
    };
  }
  if (typeof res.json !== 'function') {
    res.json = function json(obj) {
      if (!res.headersSent) res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(obj));
      return res;
    };
  }
  if (typeof res.send !== 'function') {
    res.send = function send(body) {
      res.end(body);
      return res;
    };
  }
}

export default async function handler(req, res) {
  attachResponseHelpers(res);
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-agent-token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname.replace(/^\/api/, '') || '/';
  const method = (req.method || 'GET').toUpperCase();

  try {
    // 1. Health Check
    if ((pathname === '/health' || pathname === '/') && method === 'GET') {
      return res.status(200).json({
        status: 'ok',
        mode: 'vercel_serverless',
        service: 'Yash Xerox Cloud API (Vercel)',
        s3Configured: isS3Configured(),
        agentTransport: 'https_polling',
        time: new Date().toISOString(),
      });
    }

    const store = await loadStore();

    // -----------------------------------------------------------------------
    // AUTH ROUTES
    // -----------------------------------------------------------------------
    if (pathname === '/auth/login' && method === 'POST') {
      const { email, password } = await readJsonBody(req);
      if (!email || !password) {
        return res.status(400).json({ success: false, message: 'Please provide both email and password.' });
      }
      const owner = store.owners.find(
        (o) => o.email.toLowerCase() === String(email).trim().toLowerCase()
      );
      const passStr = String(password);
      const passMatch =
        owner &&
        (verifyPassword(passStr, owner.password_hash) ||
          (passStr.trim() !== passStr && verifyPassword(passStr.trim(), owner.password_hash)));
      if (!passMatch) {
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
      }
      const token = signToken({ ownerId: owner.id, email: owner.email });
      const isHttps = req.headers['x-forwarded-proto'] === 'https';
      res.setHeader(
        'Set-Cookie',
        `yx_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=${isHttps ? 'None; Secure' : 'Lax'}; Max-Age=${7 * 86400}`
      );
      return res.json({
        success: true,
        token,
        owner: {
          id: owner.id,
          name: owner.name,
          email: owner.email,
          mustChangePassword: Boolean(owner.must_change_password),
        },
        message: 'Login successful.',
      });
    }

    if (pathname === '/auth/logout' && method === 'POST') {
      res.setHeader('Set-Cookie', 'yx_token=; Path=/; HttpOnly; Max-Age=0');
      return res.json({ success: true, message: 'Logged out cleanly.' });
    }

    if (pathname === '/auth/me' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      return res.json({
        success: true,
        owner: {
          id: owner.id,
          name: owner.name,
          email: owner.email,
          mustChangePassword: Boolean(owner.must_change_password),
        },
      });
    }

    if (pathname === '/auth/change-password' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const { oldPassword, newPassword } = await readJsonBody(req);
      if (!newPassword || newPassword.length < 8) {
        return res.status(400).json({
          success: false,
          message: 'New password must be at least 8 characters long.',
        });
      }
      if (!verifyPassword(oldPassword, owner.password_hash)) {
        return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
      }
      owner.password_hash = hashPassword(newPassword);
      owner.must_change_password = false;
      await saveStore(store);
      return res.json({ success: true, message: 'Password updated successfully.' });
    }

    // -----------------------------------------------------------------------
    // SETTINGS, SERVICES & QR ROUTES
    // -----------------------------------------------------------------------
    if (pathname === '/settings' && method === 'GET') {
      return res.json({ success: true, settings: store.settings });
    }

    if (pathname === '/settings' && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const body = await readJsonBody(req);
      const allowed = [
        'is_open',
        'shop_name',
        'tagline',
        'contact_phone',
        'contact_address',
        'business_hours',
        'max_upload_size_mb',
        'document_retention_days',
        'default_printer_ppm',
        'announcement',
      ];
      for (const k of allowed) {
        if (body[k] !== undefined) store.settings[k] = body[k];
      }
      if (body.shopName !== undefined) store.settings.shop_name = body.shopName;
      if (body.isOpen !== undefined) store.settings.is_open = Boolean(body.isOpen);
      await saveStore(store);
      return res.json({ success: true, settings: store.settings, message: 'Settings updated.' });
    }

    if (pathname === '/services' && method === 'GET') {
      return res.json({ success: true, services: store.services });
    }

    if (pathname === '/services' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const body = await readJsonBody(req);
      const code =
        body.code ||
        String(body.name || 'custom')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_');
      const svc = {
        id: store.nextIds.service++,
        name: body.name || 'Custom Service',
        code,
        category: body.category || 'print',
        price_per_unit: String(parseFloat(body.price_per_unit ?? body.price ?? 1).toFixed(2)),
        unit_type: body.unit_type || 'page',
        is_enabled: body.is_enabled !== false,
        is_default: Boolean(body.is_default),
        min_quantity: Math.max(1, parseInt(body.min_quantity, 10) || 1),
      };
      store.services.push(svc);
      await saveStore(store);
      return res.status(201).json({ success: true, service: svc, message: 'Service created.' });
    }

    const serviceIdMatch = pathname.match(/^\/services\/(\d+)$/);
    if (serviceIdMatch && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const sid = parseInt(serviceIdMatch[1], 10);
      const svc = store.services.find((s) => s.id === sid);
      if (!svc) return res.status(404).json({ success: false, message: 'Service not found.' });
      const body = await readJsonBody(req);
      if (body.name !== undefined) svc.name = body.name;
      if (body.price_per_unit !== undefined) svc.price_per_unit = String(parseFloat(body.price_per_unit).toFixed(2));
      if (body.is_enabled !== undefined) svc.is_enabled = Boolean(body.is_enabled);
      if (body.unit_type !== undefined) svc.unit_type = body.unit_type;
      if (body.min_quantity !== undefined) svc.min_quantity = Math.max(1, parseInt(body.min_quantity, 10) || 1);
      await saveStore(store);
      return res.json({ success: true, service: svc, message: 'Service updated.' });
    }

    if (serviceIdMatch && method === 'DELETE') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const sid = parseInt(serviceIdMatch[1], 10);
      store.services = store.services.filter((s) => s.id !== sid);
      await saveStore(store);
      return res.json({ success: true, message: 'Service deleted.' });
    }

    if (pathname === '/bulk-update' && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const body = await readJsonBody(req);
      if (Array.isArray(body.services)) {
        for (const item of body.services) {
          const svc = store.services.find((s) => s.id === item.id || s.code === item.code);
          if (svc) {
            if (item.price_per_unit !== undefined) svc.price_per_unit = String(parseFloat(item.price_per_unit).toFixed(2));
            if (item.is_enabled !== undefined) svc.is_enabled = Boolean(item.is_enabled);
            if (item.name !== undefined) svc.name = item.name;
            if (item.min_quantity !== undefined) svc.min_quantity = Math.max(1, parseInt(item.min_quantity, 10) || 1);
          }
        }
      }
      if (body.settings && typeof body.settings === 'object') {
        const s = body.settings;
        for (const k of [
          'is_open',
          'shop_name',
          'tagline',
          'contact_phone',
          'contact_address',
          'business_hours',
          'max_upload_size_mb',
          'document_retention_days',
          'default_printer_ppm',
          'announcement',
        ]) {
          if (s[k] !== undefined) store.settings[k] = s[k];
        }
      }
      await saveStore(store);
      return res.json({
        success: true,
        services: store.services,
        settings: store.settings,
        message: 'Services and shop settings saved successfully.',
      });
    }

    if (pathname === '/qr' && method === 'GET') {
      const hostUrl = `https://${req.headers.host || 'xerox-lovat.vercel.app'}/`;
      if (!store.qrSettings.qr_destination_url || store.qrSettings.qr_destination_url.includes('localhost')) {
        store.qrSettings.qr_destination_url = hostUrl;
      }
      return res.json({
        success: true,
        qr: store.qrSettings,
        localIp: req.headers.host || 'xerox-lovat.vercel.app',
        networkFrontendUrl: hostUrl,
      });
    }

    if (pathname === '/qr' && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const { qrDestinationUrl, label } = await readJsonBody(req);
      if (!qrDestinationUrl || !String(qrDestinationUrl).trim().startsWith('http')) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid URL starting with http:// or https://',
        });
      }
      store.qrSettings.qr_destination_url = String(qrDestinationUrl).trim();
      if (label !== undefined) store.qrSettings.label = label;
      store.qrSettings.updated_at = new Date().toISOString();
      await saveStore(store);
      return res.json({ success: true, qr: store.qrSettings, message: 'QR destination updated.' });
    }

    // -----------------------------------------------------------------------
    // UPLOAD PIPELINE (Presigned S3/R2 + Resumable 2MB Chunks + Direct Buffer)
    // -----------------------------------------------------------------------
    if (pathname === '/upload/init' && method === 'POST') {
      const { fileName, fileSizeBytes, mimeType } = await readJsonBody(req);
      if (!fileName || !fileSizeBytes) {
        return res.status(400).json({ success: false, message: 'fileName and fileSizeBytes are required.' });
      }
      const ext = path.extname(fileName).toLowerCase();
      if (OFFICE_EXTENSIONS_NEEDING_LIBREOFFICE.has(ext)) {
        return res.status(415).json({
          success: false,
          code: 'OFFICE_NEEDS_CONVERSION',
          message: `File "${fileName}" (${ext.toUpperCase()}) requires LibreOffice on your Shop PC Server. Please export as PDF before uploading on the web.`,
        });
      }
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        return res.status(415).json({
          success: false,
          code: 'UNSUPPORTED_FORMAT',
          message: `Unsupported file format for "${fileName}". Supported on Vercel web host: PDF, PNG, JPG, TXT.`,
        });
      }

      const sizeNum = Number(fileSizeBytes);
      if (Number.isNaN(sizeNum) || sizeNum <= 0) {
        return res.status(400).json({ success: false, message: 'File is empty (0 bytes).' });
      }

      const maxBytes = isS3Configured() ? MAX_S3_FILE_BYTES : MAX_VERCEL_TMP_BYTES;
      if (sizeNum > maxBytes) {
        return res.status(413).json({
          success: false,
          code: 'FILE_TOO_LARGE',
          message: isS3Configured()
            ? 'File exceeds 1 GB limit.'
            : 'Large files over 50 MB (e.g. 500-1000+ page scans) require S3/R2 storage or connecting your Shop PC Backend (START_SHOP_BACKEND.bat).',
        });
      }

      const docId = `updoc_${crypto.randomUUID()}`;
      const storedFilename = `doc-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      const storageKey = `raw/${storedFilename}`;
      const client = await getS3Client();

      if (client) {
        const {
          CreateMultipartUploadCommand,
          UploadPartCommand,
          PutObjectCommand,
          getSignedUrl,
        } = await getS3Sdk();
        if (sizeNum > 20 * 1024 * 1024) {
          const partSize = 10 * 1024 * 1024;
          const totalParts = Math.ceil(sizeNum / partSize);
          const createRes = await client.send(
            new CreateMultipartUploadCommand({
              Bucket: process.env.S3_BUCKET,
              Key: storageKey,
              ContentType: mimeType || 'application/octet-stream',
            })
          );
          const partUrls = [];
          for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
            const url = await getSignedUrl(
              client,
              new UploadPartCommand({
                Bucket: process.env.S3_BUCKET,
                Key: storageKey,
                UploadId: createRes.UploadId,
                PartNumber: partNumber,
              }),
              { expiresIn: 3600 }
            );
            partUrls.push({ partNumber, url });
          }
          store.uploadedDocuments.push({
            id: docId,
            documentId: docId,
            originalName: fileName,
            storedFilename,
            storageProvider: 's3',
            storageKey,
            rawStorageKey: storageKey,
            s3UploadId: createRes.UploadId,
            fileSizeBytes: sizeNum,
            mimeType: mimeType || 'application/octet-stream',
            processingStatus: 'uploading',
            createdAt: new Date().toISOString(),
          });
          await saveStore(store);
          return res.json({
            success: true,
            mode: 's3_multipart',
            documentId: docId,
            storageKey,
            uploadId: createRes.UploadId,
            partSize,
            partUrls,
          });
        }

        const presignedUrl = await getSignedUrl(
          client,
          new PutObjectCommand({
            Bucket: process.env.S3_BUCKET,
            Key: storageKey,
            ContentType: mimeType || 'application/octet-stream',
          }),
          { expiresIn: 3600 }
        );
        store.uploadedDocuments.push({
          id: docId,
          documentId: docId,
          originalName: fileName,
          storedFilename,
          storageProvider: 's3',
          storageKey,
          rawStorageKey: storageKey,
          fileSizeBytes: sizeNum,
          mimeType: mimeType || 'application/octet-stream',
          processingStatus: 'uploading',
          createdAt: new Date().toISOString(),
        });
        await saveStore(store);
        return res.json({
          success: true,
          mode: 's3_put',
          documentId: docId,
          storageKey,
          presignedUrl,
        });
      }

      // Serverless without S3: keep chunk payload <= 2 MB so Vercel's 4.5 MB limit is never hit
      const safeChunkBytes = 2 * 1024 * 1024;
      if (sizeNum > safeChunkBytes) {
        const uploadId = `chk_${crypto.randomUUID()}`;
        const totalChunks = Math.ceil(sizeNum / safeChunkBytes);
        return res.json({
          success: true,
          mode: 'backend_chunked',
          documentId: docId,
          uploadId,
          chunkSize: safeChunkBytes,
          totalChunks,
        });
      }

      return res.json({
        success: true,
        mode: 'backend_direct',
        documentId: docId,
      });
    }

    if (pathname === '/upload/complete' && method === 'POST') {
      const { documentId, parts } = await readJsonBody(req);
      const pending = store.uploadedDocuments.find((d) => d.id === documentId);
      if (!pending) {
        return res.status(404).json({ success: false, message: 'Upload session not found.' });
      }
      const client = await getS3Client();
      if (!client) {
        return res.status(400).json({ success: false, message: 'S3 storage is not configured.' });
      }
      if (pending.s3UploadId && Array.isArray(parts) && parts.length > 0) {
        const { CompleteMultipartUploadCommand } = await getS3Sdk();
        await client.send(
          new CompleteMultipartUploadCommand({
            Bucket: process.env.S3_BUCKET,
            Key: pending.rawStorageKey,
            UploadId: pending.s3UploadId,
            MultipartUpload: {
              Parts: parts.sort((a, b) => a.PartNumber - b.PartNumber),
            },
          })
        );
      }
      const rawBuffer = await s3GetBuffer(pending.rawStorageKey);
      const file = await storeAndProcessBuffer({
        store,
        documentId: pending.id,
        rawBuffer,
        originalName: pending.originalName,
        mimeType: pending.mimeType,
        alreadyInS3Key: pending.rawStorageKey,
      });
      return res.json({ success: true, file });
    }

    const chunkStatusMatch = pathname.match(/^\/upload\/chunk-status\/([^/]+)$/);
    if (chunkStatusMatch && method === 'GET') {
      const uploadId = path.basename(chunkStatusMatch[1]);
      const dir = path.join(CHUNK_ROOT, uploadId);
      let uploadedChunks = [];
      if (fs.existsSync(dir)) {
        uploadedChunks = fs
          .readdirSync(dir)
          .filter((f) => f.startsWith('part_'))
          .map((f) => parseInt(f.replace('part_', ''), 10))
          .filter((n) => !Number.isNaN(n));
      }
      return res.json({ success: true, uploadedChunks });
    }

    if (pathname === '/upload/chunk' && method === 'POST') {
      const { fields, file } = await parseMultipart(req);
      if (!file || !fields.uploadId) {
        return res.status(400).json({ success: false, message: 'Missing chunk file or uploadId.' });
      }
      const cleanId = path.basename(String(fields.uploadId));
      const chunkIdx = parseInt(fields.chunkIndex, 10);
      if (Number.isNaN(chunkIdx) || chunkIdx < 0) {
        return res.status(400).json({ success: false, message: 'Invalid chunkIndex.' });
      }
      const dir = path.join(CHUNK_ROOT, cleanId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `part_${chunkIdx}`), file.buffer);
      return res.json({ success: true, chunkIndex: chunkIdx });
    }

    if (pathname === '/upload/chunk-complete' && method === 'POST') {
      const { uploadId, documentId, fileName, totalChunks, mimeType } = await readJsonBody(req);
      const cleanId = path.basename(String(uploadId || ''));
      const dir = path.join(CHUNK_ROOT, cleanId);
      const parts = [];
      for (let i = 0; i < Number(totalChunks); i++) {
        const partPath = path.join(dir, `part_${i}`);
        if (!fs.existsSync(partPath)) {
          return res.status(409).json({
            success: false,
            code: 'MISSING_CHUNK',
            message: `Chunk #${i} missing during serverless upload. Please retry uploading "${fileName}".`,
          });
        }
        parts.push(fs.readFileSync(partPath));
      }
      const fullBuffer = Buffer.concat(parts);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {}

      const file = await storeAndProcessBuffer({
        store,
        documentId,
        rawBuffer: fullBuffer,
        originalName: fileName,
        mimeType,
      });
      return res.json({ success: true, file });
    }

    if (pathname === '/upload/abort' && method === 'POST') {
      const { documentId } = await readJsonBody(req);
      const doc = store.uploadedDocuments.find((d) => d.id === documentId);
      if (doc && doc.s3UploadId && isS3Configured()) {
        try {
          const client = await getS3Client();
          const { AbortMultipartUploadCommand } = await getS3Sdk();
          await client.send(
            new AbortMultipartUploadCommand({
              Bucket: process.env.S3_BUCKET,
              Key: doc.rawStorageKey,
              UploadId: doc.s3UploadId,
            })
          );
        } catch (e) {}
      }
      return res.json({ success: true });
    }

    if (pathname === '/upload' && method === 'POST') {
      const { fields, file } = await parseMultipart(req);
      if (!file) {
        return res.status(400).json({ success: false, message: 'No file uploaded.' });
      }
      const processed = await storeAndProcessBuffer({
        store,
        documentId: fields.documentId || null,
        rawBuffer: file.buffer,
        originalName: file.filename,
        mimeType: file.mimeType,
      });
      return res.json({ success: true, file: processed });
    }

    // -----------------------------------------------------------------------
    // ORDERS ROUTES
    // -----------------------------------------------------------------------
    if (pathname === '/orders' && method === 'POST') {
      const { customerName, customerPhone, customerEmail, documents } = await readJsonBody(req);
      if (!Array.isArray(documents) || documents.length === 0) {
        return res.status(400).json({ success: false, message: 'Please upload at least one document.' });
      }
      if (store.settings.is_open === false) {
        return res.status(403).json({
          success: false,
          message: 'The shop is currently closed for printing orders. Please check business hours.',
        });
      }

      const verifiedDocuments = [];
      for (let i = 0; i < documents.length; i++) {
        const clientDoc = documents[i];
        const lookupId = clientDoc.documentId || clientDoc.id || null;
        const lookupFilename = clientDoc.storedFilename || null;
        const uploaded = store.uploadedDocuments.find(
          (d) => (lookupId && d.id === lookupId) || (lookupFilename && d.storedFilename === lookupFilename)
        );
        if (!uploaded) {
          return res.status(400).json({
            success: false,
            code: 'DOCUMENT_NOT_VERIFIED',
            message: `Document "${clientDoc.originalName || clientDoc.name || `#${i + 1}`}" has not been verified on the server. Please re-upload it.`,
          });
        }
        if (uploaded.processingStatus !== 'ready' || !Number.isInteger(uploaded.pageCount) || uploaded.pageCount < 1) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_PAGE_COUNT',
            message: `Verified page count missing for "${uploaded.originalName}". Please re-upload.`,
          });
        }
        verifiedDocuments.push({
          uploadedDocumentId: uploaded.id,
          originalName: uploaded.originalName,
          storedFilename: uploaded.storedFilename,
          storageProvider: uploaded.storageProvider,
          storageKey: uploaded.storageKey,
          filePath: uploaded.storageKey,
          sha256Checksum: uploaded.sha256Checksum,
          fileSizeBytes: Number(uploaded.fileSizeBytes),
          mimeType: uploaded.mimeType,
          pageCount: uploaded.pageCount,
          isNormalized: Boolean(uploaded.isNormalized),
          expiresAt: uploaded.expiresAt || null,
          printSettings: clientDoc.printSettings || {},
        });
      }

      const priceCalculation = calculateOrderTotalSync(verifiedDocuments, store.services);
      const businessDate = getShopDateString();
      const todayCount = store.orders.filter((o) => o.business_date === businessDate).length;
      const tokenNumber = `YX-${todayCount + 1}`;
      const trackingToken = crypto.randomBytes(16).toString('hex');
      const orderId = store.nextIds.order++;
      const nowIso = new Date().toISOString();

      const orderDocs = verifiedDocuments.map((doc) => ({
        id: store.nextIds.orderDoc++,
        order_id: orderId,
        uploaded_document_id: doc.uploadedDocumentId,
        original_name: doc.originalName,
        stored_filename: doc.storedFilename,
        file_path: doc.filePath,
        storage_provider: doc.storageProvider,
        storage_key: doc.storageKey,
        sha256_checksum: doc.sha256Checksum,
        file_size_bytes: doc.fileSizeBytes,
        mime_type: doc.mimeType,
        page_count: doc.pageCount,
        is_normalized: Boolean(doc.isNormalized),
        print_settings: JSON.stringify(doc.printSettings || {}),
        expires_at: doc.expiresAt,
      }));

      const ppm = Math.max(5, parseInt(store.settings.default_printer_ppm, 10) || 20);
      const minMins = Math.max(1, Math.ceil(priceCalculation.totalPages / ppm));
      const waitRange = `${minMins}-${minMins + 2} mins`;

      const newOrder = {
        id: orderId,
        token_number: tokenNumber,
        tracking_token: trackingToken,
        business_date: businessDate,
        customer_name: customerName && customerName.trim() ? customerName.trim() : 'Customer',
        customer_phone: customerPhone && customerPhone.trim() ? customerPhone.trim() : 'N/A',
        customer_email: customerEmail && customerEmail.trim() ? customerEmail.trim() : null,
        total_documents: verifiedDocuments.length,
        total_pages: priceCalculation.totalPages,
        total_physical_sheets: priceCalculation.totalPhysicalSheets,
        total_copies: priceCalculation.totalCopies,
        total_estimated_price: String(priceCalculation.grandTotal.toFixed(2)),
        total_collected_price: '0.00',
        status: 'pending',
        printer_id: null,
        rejection_reason: null,
        estimated_wait_range: waitRange,
        documents: orderDocs,
        created_at: nowIso,
        updated_at: nowIso,
      };

      store.orders.push(newOrder);
      const bucket = ensureDailyEarningsBucket(store, businessDate);
      bucket.total_orders += 1;
      bucket.accepted_revenue = Number((bucket.accepted_revenue + priceCalculation.grandTotal).toFixed(2));
      await saveStore(store);

      return res.status(201).json({
        success: true,
        order: enrichOrderForClient(store, newOrder),
        tokenNumber,
        trackingToken,
        orderId,
        estimatedAmount: priceCalculation.grandTotal,
        estimatedWaitRange: waitRange,
        totalDocuments: verifiedDocuments.length,
        totalPages: priceCalculation.totalPages,
        totalPhysicalSheets: priceCalculation.totalPhysicalSheets,
        totalCopies: priceCalculation.totalCopies,
        documentBreakdowns: priceCalculation.documentBreakdowns,
        customerName: newOrder.customer_name,
        message: 'Congrats! Thank you! Your print request has been sent.',
      });
    }

    const trackMatch = pathname.match(/^\/orders\/track\/([^/]+)$/);
    if (trackMatch && method === 'GET') {
      const tToken = trackMatch[1];
      const order = store.orders.find((o) => o.tracking_token === tToken);
      if (!order) {
        return res.status(404).json({ success: false, message: 'Order tracking token not found.' });
      }
      return res.json({
        success: true,
        order: {
          ...enrichOrderForClient(store, order),
          estimatedWaitRange: order.estimated_wait_range || '2-5 mins',
        },
      });
    }

    // Protected Document Download (Owner Token OR Paired Windows Agent Token ONLY)
    const docDownloadMatch = pathname.match(/^\/orders\/documents\/(\d+)\/download$/);
    if (docDownloadMatch && method === 'GET') {
      const agentToken = extractAgentToken(req);
      let authorized = false;
      if (agentToken) {
        const agent = store.printerAgents.find(
          (a) => a.pairingToken === agentToken && a.isPaired && !a.isRevoked
        );
        if (agent) authorized = true;
      }
      if (!authorized) {
        const ownerToken = extractOwnerToken(req, parsedUrl);
        if (verifyToken(ownerToken)) authorized = true;
      }
      if (!authorized) {
        return res.status(401).json({
          success: false,
          message: 'Unauthorized document download. Owner login or paired printer agent required.',
        });
      }

      const docIdNum = parseInt(docDownloadMatch[1], 10);
      let foundDoc = null;
      for (const ord of store.orders) {
        foundDoc = (ord.documents || []).find((d) => d.id === docIdNum);
        if (foundDoc) break;
      }
      if (!foundDoc) {
        return res.status(404).json({ success: false, message: 'Document record not found.' });
      }

      let fileBuffer = null;
      if (foundDoc.storage_provider === 's3' && isS3Configured()) {
        try {
          fileBuffer = await s3GetBuffer(foundDoc.storage_key);
        } catch (e) {
          fileBuffer = null;
        }
      } else {
        const localPath = path.join(UPLOAD_ROOT, foundDoc.storage_key);
        if (fs.existsSync(localPath)) {
          fileBuffer = fs.readFileSync(localPath);
        }
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return res.status(410).json({
          success: false,
          code: 'DOCUMENT_FILE_UNAVAILABLE',
          message:
            'Stored document file is no longer in temporary serverless cache. For guaranteed cross-restart persistence, configure S3/R2 env vars or run START_SHOP_BACKEND.bat.',
        });
      }

      const outName = foundDoc.is_normalized
        ? `${path.parse(foundDoc.original_name || 'document').name}.pdf`
        : foundDoc.original_name || foundDoc.stored_filename || 'document.pdf';

      res.setHeader(
        'Content-Type',
        outName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : foundDoc.mime_type || 'application/octet-stream'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${outName.replace(/"/g, '')}"`);
      res.setHeader('Content-Length', String(fileBuffer.length));
      return res.status(200).send(fileBuffer);
    }

    if (pathname === '/orders' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;

      const status = parsedUrl.searchParams.get('status');
      const search = parsedUrl.searchParams.get('search') || '';
      const date = parsedUrl.searchParams.get('date');
      const sortBy = parsedUrl.searchParams.get('sortBy') || 'newest';
      const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(parsedUrl.searchParams.get('limit') || '50', 10) || 50));

      const todayStr = getShopDateString();
      let list = [...store.orders];

      if (date && date !== 'all') {
        list = list.filter((o) => o.business_date === date);
      } else if (!date) {
        list = list.filter((o) => o.business_date === todayStr);
      }

      if (status && status !== 'all') {
        list = list.filter((o) => o.status === status);
      }

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const cleanQ = q.replace(/[^a-z0-9]/g, '').replace(/^yx/, '');
        list = list.filter(
          (o) =>
            (o.token_number || '').toLowerCase().includes(q) ||
            (cleanQ && (o.token_number || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes(cleanQ)) ||
            (o.customer_name || '').toLowerCase().includes(q) ||
            (o.customer_phone || '').toLowerCase().includes(q)
        );
      }

      list.sort((a, b) => {
        const diff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return sortBy === 'oldest' ? diff : -diff;
      });

      const totalCount = list.length;
      const offset = (page - 1) * limit;
      const paged = list.slice(offset, offset + limit).map((o) => enrichOrderForClient(store, o));

      return res.json({
        success: true,
        orders: paged,
        pagination: {
          page,
          limit,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        },
        summary: getTodaySummary(store),
      });
    }

    if (pathname === '/orders/export-csv' && (method === 'GET' || method === 'POST')) {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const rows = ['Token,Date,Customer,Pages,Copies,Amount,Status'];
      for (const o of store.orders) {
        rows.push(
          `"${o.token_number}","${o.business_date}","${(o.customer_name || '').replace(/"/g, '""')}",${o.total_pages},${o.total_copies},${o.total_estimated_price},"${o.status}"`
        );
      }
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="yash-xerox-orders.csv"');
      return res.status(200).send(rows.join('\n'));
    }

    if (pathname === '/orders/delete-operational-history' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const { beforeDate, statuses } = await readJsonBody(req);
      const removedIds = new Set();
      store.orders = store.orders.filter((o) => {
        const statusOk = !Array.isArray(statuses) || statuses.length === 0 || statuses.includes(o.status);
        const dateOk = !beforeDate || o.business_date <= beforeDate;
        if (statusOk && dateOk && o.status !== 'pending' && o.status !== 'printing') {
          removedIds.add(o.id);
          return false;
        }
        return true;
      });
      store.printJobs = store.printJobs.filter((j) => !removedIds.has(j.order_id));
      await saveStore(store);
      return res.json({
        success: true,
        deletedCount: removedIds.size,
        message: `Cleaned ${removedIds.size} historical order(s).`,
      });
    }

    const acceptMatch = pathname.match(/^\/orders\/(\d+)\/(accept|reaccept)$/);
    if (acceptMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const orderId = parseInt(acceptMatch[1], 10);
      const { printerId, docPrinterMap } = await readJsonBody(req);
      const order = store.orders.find((o) => o.id === orderId);
      if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
      if (order.status !== 'pending' && order.status !== 'rejected') {
        return res.status(400).json({
          success: false,
          message: `Order cannot be accepted because it is already "${order.status}".`,
        });
      }

      const printer = resolvePrinterForOrder(store, printerId);
      order.status = 'accepted';
      order.printer_id = printer.id;
      order.printer_name = printer.name;
      order.rejection_reason = null;
      order.updated_at = new Date().toISOString();

      enqueueJobsForOrder(store, order, printer.id, docPrinterMap || {});
      await saveStore(store);
      return res.json({
        success: true,
        message: `Order #${order.token_number} approved and queued for "${printer.name}". Windows agent will pull & print shortly.`,
      });
    }

    const rejectMatch = pathname.match(/^\/orders\/(\d+)\/reject$/);
    if (rejectMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const orderId = parseInt(rejectMatch[1], 10);
      const { rejectionReason } = await readJsonBody(req);
      if (!rejectionReason || !String(rejectionReason).trim()) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a clear rejection reason for the customer.',
        });
      }
      const order = store.orders.find((o) => o.id === orderId);
      if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
      order.status = 'rejected';
      order.rejection_reason = String(rejectionReason).trim();
      order.updated_at = new Date().toISOString();
      const b = ensureDailyEarningsBucket(store, order.business_date);
      b.rejected_orders += 1;
      await saveStore(store);
      return res.json({ success: true, message: `Order #${order.token_number} rejected.` });
    }

    const resumeMatch = pathname.match(/^\/orders\/(\d+)\/resume-printing$/);
    if (resumeMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const orderId = parseInt(resumeMatch[1], 10);
      const { printerId } = await readJsonBody(req);
      const order = store.orders.find((o) => o.id === orderId);
      if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
      const printer = resolvePrinterForOrder(store, printerId || order.printer_id);
      const created = enqueueJobsForOrder(store, order, printer.id, {});
      order.status = 'accepted';
      order.printer_id = printer.id;
      order.updated_at = new Date().toISOString();
      await saveStore(store);
      return res.json({
        success: true,
        message: created.length
          ? `Resumed printing (${created.length} job(s) queued).`
          : 'All documents in this order are already printed or queued.',
      });
    }

    const completeMatch = pathname.match(/^\/orders\/(\d+)\/(mark-completed|mark-ready)$/);
    if (completeMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const orderId = parseInt(completeMatch[1], 10);
      const isReadyOnly = completeMatch[2] === 'mark-ready';
      const order = store.orders.find((o) => o.id === orderId);
      if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

      if (order.status === 'completed' && !isReadyOnly) {
        return res.json({ success: true, message: `Order #${order.token_number} is already completed.` });
      }
      const prevStatus = order.status;
      order.status = isReadyOnly ? 'ready' : 'completed';
      const collected = parseFloat(order.total_estimated_price || 0);
      if (!isReadyOnly) {
        order.total_collected_price = String(collected.toFixed(2));
      }
      order.updated_at = new Date().toISOString();

      if (prevStatus !== 'completed' && prevStatus !== 'ready') {
        const b = ensureDailyEarningsBucket(store, order.business_date);
        b.completed_orders += 1;
        b.completed_revenue = Number((b.completed_revenue + collected).toFixed(2));
        b.collected_revenue = Number((b.collected_revenue + collected).toFixed(2));
        b.pages_printed += Number(order.total_pages || 0);
        b.copies_printed += Number(order.total_copies || 0);
      }

      await saveStore(store);
      return res.json({
        success: true,
        message: isReadyOnly
          ? `Order #${order.token_number} marked as Ready for Pickup.`
          : `Order #${order.token_number} marked as Completed (₹${collected.toFixed(2)}).`,
      });
    }

    if (pathname === '/orders/print-jobs/failed' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const failed = store.printJobs
        .filter((j) => j.status === 'failed')
        .map((j) => {
          const p = store.printers.find((pr) => pr.id === j.printer_id);
          return { ...j, printer_name: p ? p.name : j.windows_printer_name };
        });
      return res.json({ success: true, jobs: failed });
    }

    const retryJobMatch = pathname.match(/^\/orders\/print-jobs\/([^/]+)\/retry$/);
    if (retryJobMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const jobId = retryJobMatch[1];
      const { printerId } = await readJsonBody(req);
      const job = store.printJobs.find((j) => j.id === jobId);
      if (!job) return res.status(404).json({ success: false, message: 'Print job not found.' });
      const printer = resolvePrinterForOrder(store, printerId || job.printer_id);
      job.printer_id = printer.id;
      job.agent_id = printer.agent_id;
      job.windows_printer_name = printer.windows_printer_name;
      job.status = 'queued';
      job.retry_count = (job.retry_count || 0) + 1;
      job.error_message = null;
      await saveStore(store);
      return res.json({ success: true, message: 'Print job re-queued for printing.' });
    }

    const cancelJobMatch = pathname.match(/^\/orders\/print-jobs\/([^/]+)\/cancel$/);
    if (cancelJobMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const job = store.printJobs.find((j) => j.id === cancelJobMatch[1]);
      if (job) job.status = 'cancelled';
      await saveStore(store);
      return res.json({ success: true, message: 'Print job cancelled.' });
    }

    // -----------------------------------------------------------------------
    // PRINTERS & WINDOWS AGENT PAIRING + HTTPS POLLING BRIDGE
    // -----------------------------------------------------------------------
    if (pathname === '/printers/pairing/generate' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 8; i++) code += chars[crypto.randomInt(chars.length)];
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const agentId = store.nextIds.agent++;
      const pairingToken = `agt_${crypto.randomBytes(32).toString('hex')}`;

      store.printerAgents.push({
        id: agentId,
        agentName: 'Windows Print Host',
        machineName: null,
        pairingToken,
        isPaired: false,
        isActive: false,
        isRevoked: false,
        installedPrinters: [],
        osInfo: null,
        agentVersion: '1.1.0',
        lastIp: null,
        lastHeartbeatAt: null,
        createdAt: new Date().toISOString(),
      });
      store.pairingCodes.push({
        id: store.nextIds.pairing++,
        pairing_code: code,
        expires_at: expiresAt,
        is_used: false,
        agent_id: agentId,
      });
      await saveStore(store);

      return res.json({
        success: true,
        pairingCode: code,
        expiresAt,
        message: 'Pairing code generated (expires in 15 minutes). Enter it in Yash Xerox Windows Printer Agent.',
      });
    }

    if (pathname === '/printers/pairing/claim' && method === 'POST') {
      const { pairingCode, machineName, osInfo, agentVersion } = await readJsonBody(req);
      if (!pairingCode) {
        return res.status(400).json({ success: false, message: 'Pairing code is required.' });
      }
      const cleanCode = String(pairingCode).trim().toUpperCase();
      const pairRec = store.pairingCodes.find(
        (p) => p.pairing_code === cleanCode && !p.is_used && new Date(p.expires_at).getTime() > Date.now()
      );
      if (!pairRec) {
        return res.status(400).json({
          success: false,
          message: 'Invalid, already used, or expired pairing code. Generate a new code from the dashboard.',
        });
      }
      const agent = store.printerAgents.find((a) => a.id === pairRec.agent_id);
      if (!agent) {
        return res.status(400).json({ success: false, message: 'Agent record not found.' });
      }

      pairRec.is_used = true;
      agent.isPaired = true;
      agent.isActive = true;
      agent.isRevoked = false;
      agent.machineName = machineName || 'Windows Host';
      agent.osInfo = osInfo || 'Windows';
      agent.agentVersion = agentVersion || '1.1.0';
      agent.lastHeartbeatAt = new Date().toISOString();
      await saveStore(store);

      return res.json({
        success: true,
        agentId: agent.id,
        pairingToken: agent.pairingToken,
        machineName: agent.machineName,
        message: 'Successfully paired with Yash Xerox Cloud Website!',
      });
    }

    // HTTPS Agent Transport Endpoints (Lets Windows PC work directly with xerox-lovat.vercel.app)
    if (pathname === '/agent/register' && method === 'POST') {
      const body = await readJsonBody(req);
      const token = extractAgentToken(req) || body.pairingToken;
      const agent = store.printerAgents.find((a) => a.pairingToken === token && a.isPaired);
      if (!agent) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          message: 'Invalid agent pairing token. Run pairing again from the dashboard.',
        });
      }
      if (agent.isRevoked) {
        return res.status(403).json({
          success: false,
          code: 'AGENT_REVOKED',
          message: 'Agent access was revoked by owner.',
        });
      }

      agent.isActive = true;
      agent.machineName = body.machineName || agent.machineName;
      agent.osInfo = body.osInfo || agent.osInfo;
      agent.agentVersion = body.agentVersion || agent.agentVersion;
      agent.installedPrinters = Array.isArray(body.installedPrinters) ? body.installedPrinters : [];
      agent.lastIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || null;
      agent.lastHeartbeatAt = new Date().toISOString();
      await saveStore(store);

      return res.json({
        success: true,
        agentId: agent.id,
        machineName: agent.machineName,
        message: `Connected to Yash Xerox Cloud (${agent.installedPrinters.length} printer(s) synced).`,
      });
    }

    if (pathname === '/agent/heartbeat' && method === 'POST') {
      const body = await readJsonBody(req);
      const token = extractAgentToken(req) || body.pairingToken;
      const agent = store.printerAgents.find((a) => a.pairingToken === token && a.isPaired);
      if (!agent || agent.isRevoked) {
        return res.status(401).json({
          success: false,
          code: agent?.isRevoked ? 'AGENT_REVOKED' : 'INVALID_TOKEN',
          message: 'Agent token is invalid or revoked.',
        });
      }

      agent.isActive = true;
      agent.lastHeartbeatAt = new Date().toISOString();
      if (Array.isArray(body.installedPrinters)) {
        agent.installedPrinters = body.installedPrinters;
      }

      // Collect any pending print jobs & test prints for this agent
      const pendingJobs = store.printJobs.filter(
        (j) => j.agent_id === agent.id && j.status === 'queued'
      );
      const nowIso = new Date().toISOString();
      for (const j of pendingJobs) {
        j.status = 'assigned';
        j.assigned_at = nowIso;
        j.started_at = nowIso;
      }

      const pendingTests = store.testPrints.filter((tp) => tp.agentId === agent.id);
      store.testPrints = store.testPrints.filter((tp) => tp.agentId !== agent.id);

      await saveStore(store);

      return res.json({
        success: true,
        agentId: agent.id,
        jobs: formatJobsForAgent(pendingJobs),
        testPrints: pendingTests,
      });
    }

    if (pathname === '/agent/job-status' && method === 'POST') {
      const body = await readJsonBody(req);
      const token = extractAgentToken(req) || body.pairingToken;
      const agent = store.printerAgents.find(
        (a) => a.pairingToken === token && a.isPaired && !a.isRevoked
      );
      if (!agent) {
        return res.status(401).json({ success: false, message: 'Unauthorized agent.' });
      }

      const { jobId, status, details = {} } = body;
      const job = store.printJobs.find((j) => j.id === jobId && j.agent_id === agent.id);
      if (!job) {
        return res.status(404).json({ success: false, message: 'Print job not found.' });
      }

      job.status = status;
      if (details.errorMessage) job.error_message = details.errorMessage;
      if (status === 'completed' || status === 'failed') {
        job.completed_at = new Date().toISOString();
      }

      const order = store.orders.find((o) => o.id === job.order_id);
      const printer = store.printers.find((p) => p.id === job.printer_id);

      if (status === 'completed') {
        if (printer) printer.total_jobs_completed = (printer.total_jobs_completed || 0) + 1;
        if (order) {
          const allOrderJobs = store.printJobs.filter((j) => j.order_id === order.id);
          const allDone =
            allOrderJobs.length >= (order.documents || []).length &&
            allOrderJobs.every((j) => j.status === 'completed');
          if (allDone && order.status !== 'completed') {
            order.status = 'ready';
            order.updated_at = new Date().toISOString();
          }
        }
      } else if (status === 'printing' || status === 'downloading') {
        if (order && order.status === 'accepted') {
          order.status = 'printing';
          order.updated_at = new Date().toISOString();
        }
      } else if (status === 'failed') {
        if (printer) printer.total_jobs_failed = (printer.total_jobs_failed || 0) + 1;
      }

      await saveStore(store);
      return res.json({ success: true });
    }

    if (pathname === '/agent/test-print-result' && method === 'POST') {
      const token = extractAgentToken(req);
      const agent = store.printerAgents.find((a) => a.pairingToken === token && a.isPaired);
      if (!agent) return res.status(401).json({ success: false, message: 'Unauthorized agent.' });
      const { printerId, success, error } = await readJsonBody(req);
      const printer = store.printers.find((p) => String(p.id) === String(printerId));
      if (printer) {
        printer.last_test_print = {
          success: Boolean(success),
          error: error || null,
          at: new Date().toISOString(),
        };
        await saveStore(store);
      }
      return res.json({ success: true });
    }

    if (pathname === '/printers/agents' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const agents = store.printerAgents
        .filter((a) => a.isPaired)
        .map((a) => ({
          id: a.id,
          agentName: a.agentName,
          machineName: a.machineName,
          isPaired: a.isPaired,
          isActive: a.isActive,
          isRevoked: a.isRevoked,
          isOnline: isAgentLiveOnline(a),
          agentVersion: a.agentVersion,
          osInfo: a.osInfo,
          lastIp: a.lastIp,
          installedPrinters: a.installedPrinters || [],
          lastHeartbeatAt: a.lastHeartbeatAt,
          createdAt: a.createdAt,
        }));
      return res.json({ success: true, agents });
    }

    const revokeMatch = pathname.match(/^\/printers\/agents\/(\d+)\/revoke$/);
    if (revokeMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const agId = parseInt(revokeMatch[1], 10);
      const agent = store.printerAgents.find((a) => a.id === agId);
      if (!agent) return res.status(404).json({ success: false, message: 'Agent not found.' });
      agent.isRevoked = true;
      agent.isActive = false;
      await saveStore(store);
      return res.json({ success: true, message: `Agent "${agent.machineName || agent.id}" revoked.` });
    }

    if (pathname === '/printers/system-printers' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const type = parsedUrl.searchParams.get('type');
      const agentId = parsedUrl.searchParams.get('agentId');

      const candidates = store.printerAgents.filter(
        (a) => a.isPaired && !a.isRevoked && (!agentId || String(a.id) === String(agentId))
      );

      let discovered = [];
      let hasOnlineAgent = false;
      for (const ag of candidates) {
        const online = isAgentLiveOnline(ag);
        if (online) hasOnlineAgent = true;
        for (const p of ag.installedPrinters || []) {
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
          discovered.push({
            name: p.name,
            driverName: p.driverName || p.name,
            portName: p.portName || '',
            isDefault: Boolean(p.isDefault),
            suggestedType: connType,
            agentId: ag.id,
            machineName: ag.machineName,
            agentOnline: online,
            hardwareStatus: p.status || 'Unknown',
          });
        }
      }

      if (type === 'usb') {
        discovered = discovered.filter((p) => p.suggestedType === 'usb');
      } else if (type === 'wifi' || type === 'network') {
        discovered = discovered.filter(
          (p) => p.suggestedType === 'network' || p.suggestedType === 'wifi'
        );
      }

      return res.json({
        success: true,
        agentOnline: hasOnlineAgent,
        printers: discovered,
        message:
          discovered.length === 0 && !hasOnlineAgent
            ? 'No Windows Printer Agent is currently connected. Install and pair Yash Xerox Windows Printer Agent on your shop PC to discover real installed printers.'
            : undefined,
      });
    }

    if (pathname === '/printers/test-network' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      return res.status(400).json({
        success: false,
        message:
          'Cloud servers cannot directly reach printers inside your local shop Wi-Fi router. Add the Wi-Fi printer inside Windows ("Printers & scanners") on your shop PC, then discover it here via the paired Windows Printer Agent.',
      });
    }

    if (pathname === '/printers' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const printers = store.printers.map((p) => enrichPrinterForClient(store, p));
      return res.json({ success: true, printers });
    }

    if (pathname === '/printers' && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const body = await readJsonBody(req);
      if (!body.name || !body.windowsPrinterName) {
        return res.status(400).json({
          success: false,
          message: 'Printer nickname and Windows printer name are required.',
        });
      }

      let agentId = body.agentId ? parseInt(body.agentId, 10) : null;
      if (!agentId) {
        const activeAgent = store.printerAgents.find((a) => isAgentLiveOnline(a)) ||
          store.printerAgents.find((a) => a.isPaired && !a.isRevoked);
        agentId = activeAgent ? activeAgent.id : null;
      }

      const existing = store.printers.find(
        (p) => p.windows_printer_name === body.windowsPrinterName && p.agent_id === agentId
      );
      if (existing) {
        return res.status(400).json({
          success: false,
          message: `Printer "${body.windowsPrinterName}" is already registered.`,
        });
      }

      if (body.isDefault || store.printers.length === 0) {
        store.printers.forEach((p) => {
          p.is_default = false;
        });
      }

      const printer = {
        id: store.nextIds.printer++,
        name: String(body.name).trim(),
        model: body.model || body.windowsPrinterName,
        windows_printer_name: body.windowsPrinterName,
        agent_id: agentId,
        ppm_speed: Math.max(1, parseInt(body.ppmSpeed, 10) || 20),
        is_default: Boolean(body.isDefault) || store.printers.length === 0,
        is_default_bw: Boolean(body.isDefaultBw),
        is_default_colour: Boolean(body.isDefaultColour),
        is_enabled: true,
        is_online: true,
        status: 'idle',
        role: body.role || 'both',
        connection_type: body.connectionType || 'usb',
        ip_address: body.ipAddress || null,
        port: parseInt(body.port, 10) || 9100,
        capabilities: body.capabilities || {
          bw: true,
          colour: true,
          duplex: true,
          sizes: body.supportedSizes || ['A4', 'A3', 'Legal', 'A5'],
        },
        supported_sizes: body.supportedSizes || ['A4', 'A3', 'Legal', 'A5'],
        total_jobs_completed: 0,
        total_jobs_failed: 0,
        created_at: new Date().toISOString(),
      };
      store.printers.push(printer);
      await saveStore(store);

      return res.status(201).json({
        success: true,
        printer: enrichPrinterForClient(store, printer),
        message: `Printer "${printer.name}" added successfully.`,
      });
    }

    const printerTestMatch = pathname.match(/^\/printers\/(\d+)\/test-print$/);
    if (printerTestMatch && method === 'POST') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const pId = parseInt(printerTestMatch[1], 10);
      const printer = store.printers.find((p) => p.id === pId);
      if (!printer) return res.status(404).json({ success: false, message: 'Printer not found.' });
      if (!printer.is_enabled) {
        return res.status(400).json({
          success: false,
          message: `Printer "${printer.name}" is disabled. Enable it before running a test print.`,
        });
      }
      const agent = store.printerAgents.find((a) => a.id === printer.agent_id);
      if (!agent || !isAgentLiveOnline(agent)) {
        return res.status(400).json({
          success: false,
          code: 'AGENT_OFFLINE',
          message: `Cannot send test print: Windows Printer Agent for "${printer.name}" is currently offline.`,
        });
      }
      store.testPrints.push({
        printerId: printer.id,
        agentId: agent.id,
        windowsPrinterName: printer.windows_printer_name,
        createdAt: new Date().toISOString(),
      });
      await saveStore(store);
      return res.json({
        success: true,
        message: `Real test print queued for "${printer.windows_printer_name}". Your Windows PC Agent will spool it within 2-3 seconds.`,
      });
    }

    const printerToggleMatch = pathname.match(/^\/printers\/(\d+)\/toggle-status$/);
    if (printerToggleMatch && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const pId = parseInt(printerToggleMatch[1], 10);
      const printer = store.printers.find((p) => p.id === pId);
      if (!printer) return res.status(404).json({ success: false, message: 'Printer not found.' });
      const currentlyOnline = printer.is_online !== false && printer.status !== 'disconnected';
      printer.is_online = !currentlyOnline;
      printer.is_enabled = !currentlyOnline;
      printer.status = !currentlyOnline ? 'idle' : 'disconnected';
      await saveStore(store);
      return res.json({
        success: true,
        printer: enrichPrinterForClient(store, printer),
        message: `Printer "${printer.name}" is now ${printer.is_online ? 'Online' : 'Disconnected'}.`,
      });
    }

    const printerIdMatch = pathname.match(/^\/printers\/(\d+)$/);
    if (printerIdMatch && method === 'PUT') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const pId = parseInt(printerIdMatch[1], 10);
      const printer = store.printers.find((p) => p.id === pId);
      if (!printer) return res.status(404).json({ success: false, message: 'Printer not found.' });
      const body = await readJsonBody(req);
      if (body.name !== undefined) printer.name = body.name;
      if (body.model !== undefined) printer.model = body.model;
      if (body.ppmSpeed !== undefined) printer.ppm_speed = Math.max(1, parseInt(body.ppmSpeed, 10) || 20);
      if (body.isEnabled !== undefined) printer.is_enabled = Boolean(body.isEnabled);
      if (body.isOnline !== undefined) {
        printer.is_online = Boolean(body.isOnline);
        printer.status = printer.is_online ? 'idle' : 'disconnected';
      }
      if (body.role !== undefined) printer.role = body.role;
      if (body.supportedSizes !== undefined) printer.supported_sizes = body.supportedSizes;
      if (body.capabilities !== undefined) printer.capabilities = body.capabilities;
      if (body.isDefault) {
        store.printers.forEach((p) => {
          p.is_default = p.id === printer.id;
        });
      }
      await saveStore(store);
      return res.json({
        success: true,
        printer: enrichPrinterForClient(store, printer),
        message: 'Printer updated successfully.',
      });
    }

    if (printerIdMatch && method === 'DELETE') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const pId = parseInt(printerIdMatch[1], 10);
      store.printers = store.printers.filter((p) => p.id !== pId);
      await saveStore(store);
      return res.json({
        success: true,
        message: 'Printer disconnected and removed. Orders and documents remain intact.',
      });
    }

    // -----------------------------------------------------------------------
    // EARNINGS & ANALYTICS ROUTES
    // -----------------------------------------------------------------------
    if (pathname === '/earnings' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const timeFilter = parsedUrl.searchParams.get('timeFilter') || 'today';
      const startDate = parsedUrl.searchParams.get('startDate');
      const endDate = parsedUrl.searchParams.get('endDate');

      const todayStr = getShopDateString();
      let computedStart = todayStr;
      let computedEnd = todayStr;

      if (timeFilter === 'this_week') {
        const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
        const dt = new Date(Date.UTC(y, m - 1, d));
        computedStart = getShopDateOffsetString(-dt.getUTCDay());
      } else if (timeFilter === 'this_month') {
        computedStart = getShopMonthStartString();
      } else if (timeFilter === 'last_month') {
        const [y, m] = todayStr.split('-').map((n) => parseInt(n, 10));
        computedStart = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
        computedEnd = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      } else if (timeFilter === 'custom' && startDate && endDate) {
        computedStart = startDate;
        computedEnd = endDate;
      } else if (timeFilter !== 'today') {
        computedStart = getShopDateOffsetString(-30);
      }

      const rows = Object.values(store.dailyEarnings)
        .filter((r) => r.business_date >= computedStart && r.business_date <= computedEnd)
        .sort((a, b) => b.business_date.localeCompare(a.business_date));

      const summary = rows.reduce(
        (acc, r) => ({
          total_orders: acc.total_orders + (r.total_orders || 0),
          total_accepted_orders: acc.total_accepted_orders + (r.accepted_orders || 0),
          total_completed_orders: acc.total_completed_orders + (r.completed_orders || 0),
          total_rejected_orders: acc.total_rejected_orders + (r.rejected_orders || 0),
          total_accepted_revenue: acc.total_accepted_revenue + (r.accepted_revenue || 0),
          total_completed_revenue: acc.total_completed_revenue + (r.completed_revenue || 0),
          total_collected_revenue: acc.total_collected_revenue + (r.collected_revenue || 0),
          total_outstanding_revenue: acc.total_outstanding_revenue + (r.outstanding_revenue || 0),
          total_pages_printed: acc.total_pages_printed + (r.pages_printed || 0),
          total_copies_printed: acc.total_copies_printed + (r.copies_printed || 0),
        }),
        {
          total_orders: 0,
          total_accepted_orders: 0,
          total_completed_orders: 0,
          total_rejected_orders: 0,
          total_accepted_revenue: 0,
          total_completed_revenue: 0,
          total_collected_revenue: 0,
          total_outstanding_revenue: 0,
          total_pages_printed: 0,
          total_copies_printed: 0,
        }
      );

      return res.json({
        success: true,
        timeFilter,
        dateRange: { start: computedStart, end: computedEnd },
        summary,
        dailyEarnings: rows,
      });
    }

    if (pathname === '/earnings/export-csv' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const lines = ['Date,Orders,Completed,Pages,CollectedRevenue'];
      for (const r of Object.values(store.dailyEarnings)) {
        lines.push(`${r.business_date},${r.total_orders},${r.completed_orders},${r.pages_printed},${r.collected_revenue}`);
      }
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="yash-xerox-earnings.csv"');
      return res.status(200).send(lines.join('\n'));
    }

    if (pathname === '/analytics' && method === 'GET') {
      const owner = requireOwner(req, res, parsedUrl, store);
      if (!owner) return;
      const todayStr = getShopDateString();
      const yesterdayStr = getShopDateOffsetString(-1);

      const calcDayStats = (dStr) => {
        const list = store.orders.filter((o) => o.business_date === dStr && o.status !== 'rejected');
        const revenue = list.reduce(
          (s, o) => s + (parseFloat(o.total_collected_price) > 0 ? parseFloat(o.total_collected_price) : parseFloat(o.total_estimated_price || 0)),
          0
        );
        const pages = list.reduce((s, o) => s + Number(o.total_pages || 0), 0);
        const completedOrders = list.filter((o) => o.status === 'completed' || o.status === 'ready').length;
        return {
          revenue: Number(revenue.toFixed(2)),
          pages,
          orders: list.length,
          completedOrders,
          avgOrderValue: list.length ? Math.round((revenue / list.length) * 100) / 100 : 0,
        };
      };

      const todayStats = calcDayStats(todayStr);
      const yesterdayStats = calcDayStats(yesterdayStr);
      const calcGrowth = (curr, prev) => (prev > 0 ? Math.round(((curr - prev) / prev) * 100) : curr > 0 ? 100 : 0);

      const hourlyMap = {};
      for (let h = 8; h <= 21; h++) {
        hourlyMap[h] = {
          hour: `${h > 12 ? h - 12 : h} ${h >= 12 ? 'PM' : 'AM'}`,
          todayRevenue: 0,
          yesterdayRevenue: 0,
          todayPages: 0,
          yesterdayPages: 0,
          todayOrders: 0,
          yesterdayOrders: 0,
        };
      }
      for (const o of store.orders) {
        if (o.status === 'rejected') continue;
        const h = getShopHour(o.created_at);
        if (!hourlyMap[h]) continue;
        const amt = parseFloat(o.total_collected_price) > 0 ? parseFloat(o.total_collected_price) : parseFloat(o.total_estimated_price || 0);
        if (o.business_date === todayStr) {
          hourlyMap[h].todayRevenue += amt;
          hourlyMap[h].todayPages += Number(o.total_pages || 0);
          hourlyMap[h].todayOrders += 1;
        } else if (o.business_date === yesterdayStr) {
          hourlyMap[h].yesterdayRevenue += amt;
          hourlyMap[h].yesterdayPages += Number(o.total_pages || 0);
          hourlyMap[h].yesterdayOrders += 1;
        }
      }

      let bwDocs = 0;
      let colourDocs = 0;
      const sizeCounts = { A4: 0, A3: 0, A5: 0, Legal: 0 };
      const bindCounts = { spiral: 0, book: 0, hard: 0 };

      for (const o of store.orders) {
        for (const doc of o.documents || []) {
          let ps = {};
          try {
            ps = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : doc.print_settings || {};
          } catch (e) {}
          if ((ps.colour || 'bw').toLowerCase().startsWith('col')) colourDocs++;
          else bwDocs++;
          const sz = (ps.paperSize || 'A4').toUpperCase();
          if (sz === 'A3') sizeCounts.A3++;
          else if (sz === 'A5') sizeCounts.A5++;
          else if (sz === 'LEGAL') sizeCounts.Legal++;
          else sizeCounts.A4++;
          const b = String(ps.binding || '').toLowerCase();
          if (b.includes('spiral')) bindCounts.spiral++;
          if (b.includes('book')) bindCounts.book++;
          if (b.includes('hard')) bindCounts.hard++;
        }
      }

      const trendData = Object.values(store.dailyEarnings)
        .sort((a, b) => a.business_date.localeCompare(b.business_date))
        .slice(-14)
        .map((r) => ({
          date: r.business_date.slice(5),
          revenue: parseFloat(r.collected_revenue || r.accepted_revenue || 0),
          orders: parseInt(r.total_orders || 0, 10),
          pages: parseInt(r.pages_printed || 0, 10),
        }));

      return res.json({
        success: true,
        todayStr,
        yesterdayStr,
        todayStats,
        yesterdayStats,
        growth: {
          revenueChangePct: calcGrowth(todayStats.revenue, yesterdayStats.revenue),
          revenueDiff: todayStats.revenue - yesterdayStats.revenue,
          pagesChangePct: calcGrowth(todayStats.pages, yesterdayStats.pages),
          pagesDiff: todayStats.pages - yesterdayStats.pages,
          ordersChangePct: calcGrowth(todayStats.orders, yesterdayStats.orders),
          ordersDiff: todayStats.orders - yesterdayStats.orders,
        },
        hourlyComparison: Object.values(hourlyMap),
        trendData,
        colourVsBw: [
          { name: 'Black & White', value: bwDocs || 1, color: '#424D32' },
          { name: 'Colour', value: colourDocs, color: '#65734A' },
        ],
        paperSizes: [
          { size: 'A4', count: sizeCounts.A4 },
          { size: 'A3', count: sizeCounts.A3 },
          { size: 'A5', count: sizeCounts.A5 },
          { size: 'Legal', count: sizeCounts.Legal },
        ],
        finishing: [
          { name: 'Spiral Binding', count: bindCounts.spiral },
          { name: 'Book Binding', count: bindCounts.book },
          { name: 'Hard Binding', count: bindCounts.hard },
        ],
        printers: store.printers.map((p) => ({
          id: p.id,
          name: p.name,
          model: p.model,
          completed: p.total_jobs_completed || 0,
          failed: p.total_jobs_failed || 0,
          status: p.status,
          isOnline: Boolean(p.is_online),
        })),
      });
    }

    return res.status(404).json({
      success: false,
      message: `API endpoint "${method} ${pathname}" not found.`,
    });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({
      success: false,
      code: err.code || 'INTERNAL_ERROR',
      message: err.message || 'Server error processing request.',
    });
  }
}
