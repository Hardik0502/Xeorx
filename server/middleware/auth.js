const jwt = require('jsonwebtoken');
const db = require('../database/db');

const JWT_SECRET = process.env.JWT_SECRET || 'yash_xerox_secure_jwt_secret_2026';

function extractOwnerToken(req) {
  if (req.cookies && (req.cookies.yx_token || req.cookies.token)) {
    return req.cookies.yx_token || req.cookies.token;
  }
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.query && req.query.token) {
    return String(req.query.token);
  }
  return null;
}

function extractAgentToken(req) {
  if (req.headers['x-agent-token']) {
    return String(req.headers['x-agent-token']).trim();
  }
  if (req.headers.authorization && req.headers.authorization.startsWith('Agent ')) {
    return req.headers.authorization.slice(6).trim();
  }
  return null;
}

async function requireOwnerAuth(req, res, next) {
  try {
    const token = extractOwnerToken(req);

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Please log in to your Yash Xerox dashboard.',
      });
    }

    const decoded = jwt.verify(token, JWT_SECRET);

    const ownerRes = await db.query(
      'SELECT id, name, email, must_change_password FROM owners WHERE id = $1',
      [decoded.ownerId]
    );

    if (ownerRes.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Owner account not found or has been revoked.',
      });
    }

    req.owner = ownerRes.rows[0];
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
    }
    return res.status(401).json({ success: false, message: 'Invalid authentication credentials.' });
  }
}

async function requireOwnerOrAgentAuth(req, res, next) {
  // 1. Check Printer Agent token
  const agentToken = extractAgentToken(req);
  if (agentToken) {
    try {
      const agentRes = await db.query(
        'SELECT id, machine_name, is_paired, is_revoked FROM printer_agents WHERE pairing_token = $1',
        [agentToken]
      );
      if (agentRes.rows.length > 0 && agentRes.rows[0].is_paired && !agentRes.rows[0].is_revoked) {
        req.agent = agentRes.rows[0];
        return next();
      }
      return res.status(401).json({
        success: false,
        message: 'Printer agent authorization expired or revoked.',
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Failed to authenticate printer agent.' });
    }
  }

  // 2. Otherwise require authenticated owner
  return requireOwnerAuth(req, res, next);
}

module.exports = {
  requireOwnerAuth,
  requireOwnerOrAgentAuth,
  JWT_SECRET,
};
