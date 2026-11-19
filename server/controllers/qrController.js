const os = require('os');
const db = require('../database/db');

function getLocalNetworkIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// Get QR Code Settings
async function getQRSettings(req, res) {
  try {
    const qrRes = await db.query('SELECT * FROM qr_settings LIMIT 1');
    if (qrRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'QR settings not found.' });
    }
    const localIp = getLocalNetworkIp();
    const networkFrontendUrl = `http://${localIp}:5173`;

    return res.json({
      success: true,
      qr: qrRes.rows[0],
      localIp,
      networkFrontendUrl,
    });
  } catch (err) {
    console.error('Get QR Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve QR settings.' });
  }
}

// Update QR Destination (Owner Only with confirmation)
async function updateQRSettings(req, res) {
  try {
    const { qrDestinationUrl, label } = req.body;

    if (!qrDestinationUrl || !qrDestinationUrl.trim().startsWith('http')) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid URL starting with http:// or https://',
      });
    }

    await db.query(`
      UPDATE qr_settings
      SET qr_destination_url = $1,
          label = COALESCE($2, label),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `, [qrDestinationUrl.trim(), label]);

    // Audit log
    await db.query(`
      INSERT INTO audit_logs (user_id, action, target_type, details)
      VALUES ($1, 'UPDATE_QR_DESTINATION', 'qr_settings', $2)
    `, [req.owner?.id || null, `Updated QR destination URL to ${qrDestinationUrl.trim()}`]);

    const updatedRes = await db.query('SELECT * FROM qr_settings WHERE id = 1');
    return res.json({
      success: true,
      qr: updatedRes.rows[0],
      message: 'Permanent QR destination updated successfully.',
    });
  } catch (err) {
    console.error('Update QR Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update QR settings.' });
  }
}

module.exports = {
  getQRSettings,
  updateQRSettings,
};
