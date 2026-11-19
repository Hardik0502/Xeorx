const db = require('../database/db');

/**
 * Calculates estimated printing time for a given workload on a specific printer.
 * Accounts for PPM (pages per minute), color overhead, duplex turn time, and overhead.
 */
function calculatePrintJobMinutes(pages, copies, colorMode = 'bw', duplex = 'single', printerPpm = 25) {
  const totalPages = pages * copies;
  // Colour passes and duplex turning usually reduce effective PPM slightly
  let effectivePpm = Math.max(5, printerPpm);
  if (colorMode === 'colour') effectivePpm *= 0.75;
  if (duplex === 'double') effectivePpm *= 0.85;

  const rawMinutes = totalPages / effectivePpm;
  // Add 30 seconds (0.5m) job spooling & paper handling overhead per document
  return rawMinutes + 0.5;
}

/**
 * Calculates queue time and formatted waiting estimate for a specific printer.
 */
async function getPrinterQueueEstimate(printerId) {
  const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [printerId]);
  if (printerRes.rows.length === 0) {
    return { estimatedMinutes: 5, formattedRange: '3–5 minutes' };
  }
  const printer = printerRes.rows[0];
  const ppm = printer.ppm_speed || 25;

  // Fetch all waiting or processing jobs for this printer
  const jobsRes = await db.query(`
    SELECT pj.id, pj.status, od.page_count, od.print_settings
    FROM print_jobs pj
    JOIN order_documents od ON pj.order_document_id = od.id
    WHERE pj.printer_id = $1 AND pj.status IN ('queued', 'spooling', 'printing')
    ORDER BY pj.created_at ASC
  `, [printerId]);

  let totalMinutes = 0;
  for (const job of jobsRes.rows) {
    const settings = typeof job.print_settings === 'string' ? JSON.parse(job.print_settings || '{}') : (job.print_settings || {});
    const pages = parseInt(job.page_count, 10) || 1;
    const copies = parseInt(settings.copies, 10) || 1;
    const color = settings.colour || 'bw';
    const duplex = settings.sides || 'single';
    totalMinutes += calculatePrintJobMinutes(pages, copies, color, duplex, ppm);
  }

  if (jobsRes.rows.length === 0) {
    return {
      queueLength: 0,
      estimatedMinutes: 0,
      formattedRange: 'Few seconds',
    };
  }

  const roundedMin = Math.min(10, Math.max(1, Math.ceil(totalMinutes)));
  const formattedRange = roundedMin === 1 ? '1 minute' : `${roundedMin} minutes`;

  return {
    queueLength: jobsRes.rows.length,
    estimatedMinutes: roundedMin,
    formattedRange,
  };
}

/**
 * Calculates shop-wide provisional waiting time for newly placed orders awaiting approval.
 * Evaluates active approved requests in the physical print queue.
 */
async function getProvisionalWaitingEstimate(orderPages = 1, orderCopies = 1) {
  // Check active approved orders that are currently queued or printing
  const approvedOrdersRes = await db.query(
    "SELECT total_pages, total_copies FROM orders WHERE status IN ('accepted', 'printing')"
  );

  // If no approved orders ahead (first customer in line), return "Few seconds"
  if (approvedOrdersRes.rows.length === 0) {
    return {
      estimatedMinutes: 0,
      formattedRange: 'Few seconds',
      isProvisional: false,
    };
  }

  let totalApprovedPages = 0;
  for (const o of approvedOrdersRes.rows) {
    totalApprovedPages += (parseInt(o.total_pages, 10) || 1) * (parseInt(o.total_copies, 10) || 1);
  }

  const printersRes = await db.query(
    "SELECT * FROM printers WHERE is_online = TRUE AND status != 'disconnected'"
  );
  const activePrinters = printersRes.rows.length > 0 ? printersRes.rows : [{ ppm_speed: 25 }];
  const avgPpm = activePrinters.reduce((acc, p) => acc + (p.ppm_speed || 25), 0) / activePrinters.length;
  const effectivePpm = avgPpm * Math.max(1, activePrinters.length);

  // Cap waiting time to maximum 10 minutes
  const rawMin = Math.ceil(totalApprovedPages / effectivePpm);
  const estMinutes = Math.min(10, Math.max(1, rawMin));
  const formattedRange = estMinutes === 1 ? '1 minute' : `${estMinutes} minutes`;

  return {
    estimatedMinutes: estMinutes,
    formattedRange,
    isProvisional: true,
  };
}

module.exports = {
  calculatePrintJobMinutes,
  getPrinterQueueEstimate,
  getProvisionalWaitingEstimate,
};
