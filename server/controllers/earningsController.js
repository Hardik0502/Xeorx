const db = require('../database/db');
const { getShopDateString, getShopDateOffsetString, getShopMonthStartString } = require('../utils/dateUtils');

// 1. Get Date-wise Earnings with Time Filter
async function getEarnings(req, res) {
  try {
    const { timeFilter = 'today', startDate, endDate } = req.query;

    const todayStr = getShopDateString();
    let computedStart = todayStr;
    let computedEnd = todayStr;

    if (timeFilter === 'today') {
      computedStart = todayStr;
    } else if (timeFilter === 'this_week') {
      const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
      const dt = new Date(Date.UTC(y, m - 1, d));
      computedStart = getShopDateOffsetString(-dt.getUTCDay());
    } else if (timeFilter === 'this_month') {
      computedStart = getShopMonthStartString();
    } else if (timeFilter === 'last_month') {
      const [y, m] = todayStr.split('-').map((n) => parseInt(n, 10));
      const prevMonth = new Date(Date.UTC(y, m - 2, 1));
      const lastDayPrevMonth = new Date(Date.UTC(y, m - 1, 0));
      computedStart = prevMonth.toISOString().slice(0, 10);
      computedEnd = lastDayPrevMonth.toISOString().slice(0, 10);
    } else if (timeFilter === 'last_3_months') {
      const [y, m] = todayStr.split('-').map((n) => parseInt(n, 10));
      computedStart = new Date(Date.UTC(y, m - 4, 1)).toISOString().slice(0, 10);
    } else if (timeFilter === 'last_6_months') {
      const [y, m] = todayStr.split('-').map((n) => parseInt(n, 10));
      computedStart = new Date(Date.UTC(y, m - 7, 1)).toISOString().slice(0, 10);
    } else if (timeFilter === 'last_year') {
      const yearNum = parseInt(todayStr.slice(0, 4), 10);
      computedStart = `${yearNum - 1}-01-01`;
      computedEnd = `${yearNum - 1}-12-31`;
    } else if (timeFilter === 'custom' && startDate && endDate) {
      computedStart = startDate;
      computedEnd = endDate;
    } else {
      computedStart = getShopDateOffsetString(-30);
    }

    // Sync daily earnings from orders table to ensure completed orders, pages printed, and collected revenue are 100% accurate
    try {
      await db.query(`
        UPDATE daily_earnings de
        SET completed_orders = GREATEST(de.completed_orders, COALESCE(sub.comp_count, 0)),
            pages_printed = GREATEST(de.pages_printed, COALESCE(sub.tot_pages, 0)),
            copies_printed = GREATEST(de.copies_printed, COALESCE(sub.tot_copies, 0)),
            collected_revenue = GREATEST(de.collected_revenue, COALESCE(sub.tot_revenue, 0)),
            completed_revenue = GREATEST(de.completed_revenue, COALESCE(sub.tot_revenue, 0))
        FROM (
          SELECT business_date,
                 COUNT(*) FILTER (WHERE status = 'completed' OR status = 'ready') AS comp_count,
                 COALESCE(SUM(total_pages) FILTER (WHERE status = 'completed' OR status = 'ready'), 0) AS tot_pages,
                 COALESCE(SUM(total_copies) FILTER (WHERE status = 'completed' OR status = 'ready'), 0) AS tot_copies,
                 COALESCE(SUM(COALESCE(NULLIF(total_collected_price, 0), total_estimated_price)) FILTER (WHERE status = 'completed' OR status = 'ready'), 0) AS tot_revenue
          FROM orders
          GROUP BY business_date
        ) sub
        WHERE de.business_date = sub.business_date
      `);
    } catch (syncErr) {
      console.warn('[Earnings Sync Warning]:', syncErr.message);
    }

    // Query daily earnings table (which is permanent and survives operational order cleanup)
    const dailyEarningsRes = await db.query(`
      SELECT business_date, total_orders, accepted_orders, completed_orders, rejected_orders,
             accepted_revenue, completed_revenue, collected_revenue, outstanding_revenue,
             pages_printed, copies_printed
      FROM daily_earnings
      WHERE business_date >= $1 AND business_date <= $2
      ORDER BY business_date DESC
    `, [computedStart, computedEnd]);

    // Aggregate summary cards
    const summaryRes = await db.query(`
      SELECT
        COALESCE(SUM(total_orders), 0) AS total_orders,
        COALESCE(SUM(accepted_orders), 0) AS total_accepted_orders,
        COALESCE(SUM(completed_orders), 0) AS total_completed_orders,
        COALESCE(SUM(rejected_orders), 0) AS total_rejected_orders,
        COALESCE(SUM(accepted_revenue), 0) AS total_accepted_revenue,
        COALESCE(SUM(completed_revenue), 0) AS total_completed_revenue,
        COALESCE(SUM(collected_revenue), 0) AS total_collected_revenue,
        COALESCE(SUM(outstanding_revenue), 0) AS total_outstanding_revenue,
        COALESCE(SUM(pages_printed), 0) AS total_pages_printed,
        COALESCE(SUM(copies_printed), 0) AS total_copies_printed
      FROM daily_earnings
      WHERE business_date >= $1 AND business_date <= $2
    `, [computedStart, computedEnd]);

    return res.json({
      success: true,
      timeFilter,
      dateRange: { start: computedStart, end: computedEnd },
      summary: summaryRes.rows[0],
      dailyEarnings: dailyEarningsRes.rows,
    });
  } catch (err) {
    console.error('Get Earnings Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve earnings.' });
  }
}

// 2. Export Earnings CSV
async function exportEarningsCSV(req, res) {
  try {
    const { startDate, endDate } = req.query;

    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (startDate && endDate) {
      conditions.push(`business_date >= $${paramIndex++} AND business_date <= $${paramIndex++}`);
      params.push(startDate, endDate);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const recordsRes = await db.query(`
      SELECT business_date, total_orders, accepted_orders, completed_orders, rejected_orders,
             accepted_revenue, completed_revenue, collected_revenue, outstanding_revenue,
             pages_printed, copies_printed
      FROM daily_earnings
      ${whereClause}
      ORDER BY business_date DESC
    `, params);

    const headers = [
      'Date', 'Total Orders', 'Accepted Orders', 'Completed Orders', 'Rejected Orders',
      'Accepted Revenue (INR)', 'Completed Revenue (INR)', 'Collected Revenue (INR)', 'Outstanding (INR)',
      'Pages Printed', 'Copies'
    ];

    const rows = recordsRes.rows.map(r => [
      `"${r.business_date}"`,
      r.total_orders,
      r.accepted_orders,
      r.completed_orders,
      r.rejected_orders,
      r.accepted_revenue,
      r.completed_revenue,
      r.collected_revenue,
      r.outstanding_revenue,
      r.pages_printed,
      r.copies_printed,
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="YashXerox-DailyEarnings-${Date.now()}.csv"`);
    return res.send(csvContent);
  } catch (err) {
    console.error('Export Earnings CSV Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to export earnings CSV.' });
  }
}

module.exports = {
  getEarnings,
  exportEarningsCSV,
};
