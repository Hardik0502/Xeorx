const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'pairingtoken',
  'pairing_token',
  'secret',
  'authorization',
  'cookie',
  'accesskey',
  'secretaccesskey',
  'filebytes',
]);

function sanitizeMeta(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeMeta);
  const cleaned = {};
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_KEYS.has(lower) || lower.includes('secret') || lower.includes('password')) {
      cleaned[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !(v instanceof Date)) {
      cleaned[k] = sanitizeMeta(v);
    } else {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function writeLog(level, category, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    category,
    message,
    ...sanitizeMeta(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

module.exports = {
  info: (category, message, meta) => writeLog('info', category, message, meta),
  warn: (category, message, meta) => writeLog('warn', category, message, meta),
  error: (category, message, meta) => writeLog('error', category, message, meta),
};
