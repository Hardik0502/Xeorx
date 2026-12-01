const SHOP_TIMEZONE = process.env.SHOP_TIMEZONE || 'Asia/Kolkata';

/**
 * Formats a Date into YYYY-MM-DD in the configured shop timezone (defaults to Asia/Kolkata).
 * Ensures UTC vs local date boundaries never split orders across days inaccurately.
 */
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
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch (e) {
    // Fallback if invalid timezone env is passed
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getShopDateOffsetString(daysOffset = 0, baseDate = new Date()) {
  const todayStr = getShopDateString(baseDate);
  const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + daysOffset));
  return dt.toISOString().slice(0, 10);
}

function getShopMonthStartString(baseDate = new Date()) {
  const todayStr = getShopDateString(baseDate);
  return `${todayStr.slice(0, 7)}-01`;
}

module.exports = {
  SHOP_TIMEZONE,
  getShopDateString,
  getShopDateOffsetString,
  getShopMonthStartString,
};
