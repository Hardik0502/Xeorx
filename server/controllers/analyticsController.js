const db = require('../database/db');

// Analytics Controller - Modern Business Intelligence
async function getAnalytics(req, res) {
  try {
    const { comparison = 'today_vs_yesterday' } = req.query;
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

    // 1. Precise Today vs Yesterday Totals
    const todayAggRes = await db.query(`
      SELECT
        COALESCE(SUM(COALESCE(NULLIF(total_collected_price, 0), total_estimated_price)) FILTER (WHERE status != 'rejected'), 0) AS total_revenue,
        COALESCE(SUM(total_pages) FILTER (WHERE status != 'rejected'), 0) AS total_pages,
        COUNT(*) FILTER (WHERE status != 'rejected') AS total_orders,
        COUNT(*) FILTER (WHERE status = 'completed' OR status = 'ready') AS completed_orders,
        COALESCE(AVG(total_estimated_price) FILTER (WHERE status != 'rejected'), 0) AS avg_order_val
      FROM orders
      WHERE business_date = $1
    `, [todayStr]);

    const yestAggRes = await db.query(`
      SELECT
        COALESCE(SUM(COALESCE(NULLIF(total_collected_price, 0), total_estimated_price)) FILTER (WHERE status != 'rejected'), 0) AS total_revenue,
        COALESCE(SUM(total_pages) FILTER (WHERE status != 'rejected'), 0) AS total_pages,
        COUNT(*) FILTER (WHERE status != 'rejected') AS total_orders,
        COUNT(*) FILTER (WHERE status = 'completed' OR status = 'ready') AS completed_orders,
        COALESCE(AVG(total_estimated_price) FILTER (WHERE status != 'rejected'), 0) AS avg_order_val
      FROM orders
      WHERE business_date = $1
    `, [yesterdayStr]);

    const todayStats = {
      revenue: parseFloat(todayAggRes.rows[0].total_revenue || 0),
      pages: parseInt(todayAggRes.rows[0].total_pages || 0, 10),
      orders: parseInt(todayAggRes.rows[0].total_orders || 0, 10),
      completedOrders: parseInt(todayAggRes.rows[0].completed_orders || 0, 10),
      avgOrderValue: Math.round(parseFloat(todayAggRes.rows[0].avg_order_val || 0) * 100) / 100,
    };

    const yesterdayStats = {
      revenue: parseFloat(yestAggRes.rows[0].total_revenue || 0),
      pages: parseInt(yestAggRes.rows[0].total_pages || 0, 10),
      orders: parseInt(yestAggRes.rows[0].total_orders || 0, 10),
      completedOrders: parseInt(yestAggRes.rows[0].completed_orders || 0, 10),
      avgOrderValue: Math.round(parseFloat(yestAggRes.rows[0].avg_order_val || 0) * 100) / 100,
    };

    // Calculate percentage growths
    const calcGrowth = (current, prev) => {
      if (prev > 0) return Math.round(((current - prev) / prev) * 100);
      return current > 0 ? 100 : 0;
    };

    const growth = {
      revenueChangePct: calcGrowth(todayStats.revenue, yesterdayStats.revenue),
      revenueDiff: todayStats.revenue - yesterdayStats.revenue,
      pagesChangePct: calcGrowth(todayStats.pages, yesterdayStats.pages),
      pagesDiff: todayStats.pages - yesterdayStats.pages,
      ordersChangePct: calcGrowth(todayStats.orders, yesterdayStats.orders),
      ordersDiff: todayStats.orders - yesterdayStats.orders,
    };

    // 2. Hourly Comparison (Today vs Yesterday Side-by-Side: 8 AM - 9 PM)
    const todayHourlyRes = await db.query(`
      SELECT EXTRACT(HOUR FROM created_at) AS hr,
             COALESCE(SUM(COALESCE(NULLIF(total_collected_price, 0), total_estimated_price)), 0) AS revenue,
             COALESCE(SUM(total_pages), 0) AS pages,
             COUNT(*) AS orders
      FROM orders
      WHERE business_date = $1 AND status != 'rejected'
      GROUP BY hr
    `, [todayStr]);

    const yestHourlyRes = await db.query(`
      SELECT EXTRACT(HOUR FROM created_at) AS hr,
             COALESCE(SUM(COALESCE(NULLIF(total_collected_price, 0), total_estimated_price)), 0) AS revenue,
             COALESCE(SUM(total_pages), 0) AS pages,
             COUNT(*) AS orders
      FROM orders
      WHERE business_date = $1 AND status != 'rejected'
      GROUP BY hr
    `, [yesterdayStr]);

    const hourlyMap = {};
    for (let h = 8; h <= 21; h++) {
      const label = `${h > 12 ? h - 12 : h} ${h >= 12 ? 'PM' : 'AM'}`;
      hourlyMap[h] = {
        hour: label,
        todayRevenue: 0,
        yesterdayRevenue: 0,
        todayPages: 0,
        yesterdayPages: 0,
        todayOrders: 0,
        yesterdayOrders: 0,
      };
    }

    for (const r of todayHourlyRes.rows) {
      const h = parseInt(r.hr, 10);
      if (hourlyMap[h]) {
        hourlyMap[h].todayRevenue = parseFloat(r.revenue || 0);
        hourlyMap[h].todayPages = parseInt(r.pages || 0, 10);
        hourlyMap[h].todayOrders = parseInt(r.orders || 0, 10);
      }
    }

    for (const r of yestHourlyRes.rows) {
      const h = parseInt(r.hr, 10);
      if (hourlyMap[h]) {
        hourlyMap[h].yesterdayRevenue = parseFloat(r.revenue || 0);
        hourlyMap[h].yesterdayPages = parseInt(r.pages || 0, 10);
        hourlyMap[h].yesterdayOrders = parseInt(r.orders || 0, 10);
      }
    }

    const hourlyComparison = Object.values(hourlyMap);

    // 3. Trend Data (Last 14 days)
    const trendRes = await db.query(`
      SELECT business_date, collected_revenue, accepted_revenue, total_orders, pages_printed
      FROM daily_earnings
      ORDER BY business_date DESC
      LIMIT 14
    `);
    const trendData = trendRes.rows.reverse().map(r => ({
      date: r.business_date.slice(5), // MM-DD
      revenue: parseFloat(r.collected_revenue || r.accepted_revenue || 0),
      orders: parseInt(r.total_orders || 0, 10),
      pages: parseInt(r.pages_printed || 0, 10),
    }));

    // 4. Colour vs B&W Ratio
    const colourBwRes = await db.query(`
      SELECT
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%"colour":"colour"%' OR od.print_settings LIKE '%"colour":"color"%') AS colour_docs,
        COUNT(*) FILTER (WHERE od.print_settings NOT LIKE '%"colour":"colour"%' AND od.print_settings NOT LIKE '%"colour":"color"%') AS bw_docs
      FROM order_documents od
    `);

    // 5. Paper Sizes Breakdown
    const paperSizeRes = await db.query(`
      SELECT
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%"paperSize":"A4"%') AS a4_count,
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%"paperSize":"A3"%') AS a3_count,
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%"paperSize":"A5"%') AS a5_count,
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%"paperSize":"Legal"%' OR od.print_settings LIKE '%"paperSize":"LEGAL"%') AS legal_count
      FROM order_documents od
    `);

    // 6. Finishing & Binding Breakdown
    const bindingRes = await db.query(`
      SELECT
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%spiral%') AS spiral_count,
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%book%') AS book_count,
        COUNT(*) FILTER (WHERE od.print_settings LIKE '%hard%') AS hard_count
      FROM order_documents od
    `);

    // 7. Printer Fleet Utilization
    const printersUsageRes = await db.query(`
      SELECT id, name, model, total_jobs_completed, total_jobs_failed, status, is_online
      FROM printers
      ORDER BY total_jobs_completed DESC
    `);

    return res.json({
      success: true,
      todayStr,
      yesterdayStr,
      todayStats,
      yesterdayStats,
      growth,
      hourlyComparison,
      trendData,
      colourVsBw: [
        { name: 'Black & White', value: parseInt(colourBwRes.rows[0]?.bw_docs || 0, 10) || 1, color: '#424D32' },
        { name: 'Colour', value: parseInt(colourBwRes.rows[0]?.colour_docs || 0, 10) || 0, color: '#65734A' },
      ],
      paperSizes: [
        { size: 'A4', count: parseInt(paperSizeRes.rows[0]?.a4_count || 0, 10) },
        { size: 'A3', count: parseInt(paperSizeRes.rows[0]?.a3_count || 0, 10) },
        { size: 'A5', count: parseInt(paperSizeRes.rows[0]?.a5_count || 0, 10) },
        { size: 'Legal', count: parseInt(paperSizeRes.rows[0]?.legal_count || 0, 10) },
      ],
      finishing: [
        { name: 'Spiral Binding', count: parseInt(bindingRes.rows[0]?.spiral_count || 0, 10) },
        { name: 'Book Binding', count: parseInt(bindingRes.rows[0]?.book_count || 0, 10) },
        { name: 'Hard Binding', count: parseInt(bindingRes.rows[0]?.hard_count || 0, 10) },
      ],
      printers: printersUsageRes.rows.map(p => ({
        id: p.id,
        name: p.name,
        model: p.model,
        completed: p.total_jobs_completed || 0,
        failed: p.total_jobs_failed || 0,
        status: p.status,
        isOnline: Boolean(p.is_online),
      })),
    });
  } catch (err) {
    console.error('Analytics Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to generate analytics.' });
  }
}

module.exports = {
  getAnalytics,
};
