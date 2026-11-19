const crypto = require('crypto');
const db = require('../database/db');

/**
 * Atomically generates a daily token (e.g. YX-1, YX-2...) for the given business date.
 * Guarantees no duplicates even under concurrent requests using database transaction.
 */
async function generateDailyToken(businessDate) {
  // If no date supplied, use local date in YYYY-MM-DD
  const dateStr = businessDate || new Date().toISOString().slice(0, 10);

  return await db.transaction(async (client) => {
    // Upsert or lock row for this business date
    const selectRes = await client.query(
      'SELECT last_number FROM daily_token_counters WHERE business_date = $1 FOR UPDATE',
      [dateStr]
    );

    let nextNumber = 1;
    if (selectRes.rows.length === 0) {
      await client.query(
        'INSERT INTO daily_token_counters (business_date, last_number) VALUES ($1, $2)',
        [dateStr, 1]
      );
      nextNumber = 1;
    } else {
      nextNumber = parseInt(selectRes.rows[0].last_number, 10) + 1;
      await client.query(
        'UPDATE daily_token_counters SET last_number = $1 WHERE business_date = $2',
        [nextNumber, dateStr]
      );
    }

    const tokenNumber = `YX-${nextNumber}`;
    return {
      tokenNumber,
      tokenIndex: nextNumber,
      businessDate: dateStr,
    };
  });
}

/**
 * Generates a random secure tracking token for customer order status.
 */
function generateTrackingToken() {
  return 'yx_trk_' + crypto.randomBytes(16).toString('hex');
}

/**
 * Generates an 8-character pairing code for Windows Printer Agent.
 */
function generatePairingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'YX-';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

module.exports = {
  generateDailyToken,
  generateTrackingToken,
  generatePairingCode,
};
