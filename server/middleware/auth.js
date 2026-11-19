const jwt = require('jsonwebtoken');
const db = require('../database/db');

const JWT_SECRET = process.env.JWT_SECRET || 'yash_xerox_secure_jwt_secret_2026';

async function requireOwnerAuth(req, res, next) {
  try {
    let token = null;

    // Check HTTP-only cookie first
    if (req.cookies && (req.cookies.yx_token || req.cookies.token)) {
      token = req.cookies.yx_token || req.cookies.token;
    }

    // Fallback to Bearer token header
    if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Please log in to your Yash Xerox dashboard.',
      });
    }

    // Verify token
    const decoded = jwt.verify(token, JWT_SECRET);

    // Fetch owner from database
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

    const owner = ownerRes.rows[0];
    req.owner = owner;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
    }
    return res.status(401).json({ success: false, message: 'Invalid authentication credentials.' });
  }
}

module.exports = {
  requireOwnerAuth,
  JWT_SECRET,
};
