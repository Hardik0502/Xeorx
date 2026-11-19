const crypto = require('crypto');
const db = require('../database/db');

let socketHandler = null;

function setSocketHandler(handler) {
  socketHandler = handler;
}

/**
 * Creates print jobs for all approved documents in an order and adds them to their respective printer queues.
 * Supports smart routing across multiple printers (B&W, Color, A3/Special size) and per-document manual overrides.
 *
 * @param {string} orderId
 * @param {string} defaultPrinterId - Primary fallback printer
 * @param {Object} [docPrinterMap={}] - Optional mapping of { [documentId]: printerId }
 */
async function enqueueOrderPrintJobs(orderId, defaultPrinterId, docPrinterMap = {}) {
  // Query all active online printers to resolve smart routing defaults
  const printersRes = await db.query('SELECT * FROM printers WHERE is_online = TRUE');
  const allPrinters = printersRes.rows;

  // Find designated defaults
  const defaultBwPrinter = allPrinters.find(p => p.is_default_bw || p.role === 'bw') ||
                           allPrinters.find(p => p.id === defaultPrinterId) ||
                           allPrinters[0];
  const defaultColourPrinter = allPrinters.find(p => p.is_default_colour || p.role === 'colour') ||
                              allPrinters.find(p => p.id === defaultPrinterId) ||
                              defaultBwPrinter;

  return await db.transaction(async (tx) => {
    // 1. Check order
    const orderRes = await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (orderRes.rows.length === 0) {
      throw new Error(`Order ${orderId} not found`);
    }
    const order = orderRes.rows[0];

    // 2. Fetch documents in order
    const docsRes = await tx.query(
      'SELECT * FROM order_documents WHERE order_id = $1 ORDER BY created_at ASC',
      [orderId]
    );

    if (docsRes.rows.length === 0) {
      throw new Error(`No documents found for order ${orderId}`);
    }

    const createdJobs = [];
    const touchedPrinterIds = new Set();
    const printerMaxOrders = {};

    for (const doc of docsRes.rows) {
      let targetPrinterId = null;

      // Priority 1: Explicit override from owner dashboard for this document
      if (docPrinterMap && docPrinterMap[doc.id]) {
        targetPrinterId = docPrinterMap[doc.id];
      }

      // Priority 2: Smart auto-routing based on document print_settings
      if (!targetPrinterId) {
        let printSettings = {};
        if (typeof doc.print_settings === 'string') {
          try { printSettings = JSON.parse(doc.print_settings); } catch (e) {}
        } else if (doc.print_settings) {
          printSettings = doc.print_settings;
        }

        const isColour = printSettings.colour === 'colour';
        const paperSize = ((printSettings.paperSize || 'A4') + '').toUpperCase();

        if (paperSize !== 'A4') {
          // Find printer supporting this paper size
          const sizePrinter = allPrinters.find(p => {
            let sizes = ['A4', 'A3', 'Legal', 'A5'];
            if (typeof p.supported_sizes === 'string') {
              try { sizes = JSON.parse(p.supported_sizes); } catch (e) {}
            } else if (Array.isArray(p.supported_sizes)) {
              sizes = p.supported_sizes;
            }
            return sizes.includes(paperSize) || p.role === 'special_size';
          });
          if (sizePrinter) {
            targetPrinterId = sizePrinter.id;
          }
        }

        if (!targetPrinterId) {
          if (isColour && defaultColourPrinter) {
            targetPrinterId = defaultColourPrinter.id;
          } else if (!isColour && defaultBwPrinter) {
            targetPrinterId = defaultBwPrinter.id;
          } else {
            targetPrinterId = defaultPrinterId || (allPrinters[0] && allPrinters[0].id);
          }
        }
      }

      if (!targetPrinterId) {
        targetPrinterId = defaultPrinterId;
      }

      touchedPrinterIds.add(targetPrinterId);

      // Fetch or increment queue order for this printer
      if (printerMaxOrders[targetPrinterId] === undefined) {
        const maxQueueRes = await tx.query(
          'SELECT COALESCE(MAX(queue_order), 0) AS max_order FROM printer_job_queue WHERE printer_id = $1',
          [targetPrinterId]
        );
        printerMaxOrders[targetPrinterId] = parseInt(maxQueueRes.rows[0].max_order, 10);
      }

      printerMaxOrders[targetPrinterId] += 1;
      const queueOrder = printerMaxOrders[targetPrinterId];
      const jobId = 'job_' + crypto.randomUUID();

      await tx.query(`
        INSERT INTO print_jobs (
          id, order_id, order_document_id, printer_id, status, retry_count
        ) VALUES ($1, $2, $3, $4, 'queued', 0)
      `, [jobId, orderId, doc.id, targetPrinterId]);

      await tx.query(`
        INSERT INTO printer_job_queue (
          printer_id, print_job_id, queue_order, status
        ) VALUES ($1, $2, $3, 'waiting')
      `, [targetPrinterId, jobId, queueOrder]);

      createdJobs.push({ jobId, documentId: doc.id, printerId: targetPrinterId });
    }

    return { order, createdJobs, touchedPrinterIds: Array.from(touchedPrinterIds) };
  }).then(async (result) => {
    // Trigger dispatch for all unique printers that received jobs
    setTimeout(() => {
      for (const pId of result.touchedPrinterIds) {
        dispatchNextJobForPrinter(pId);
      }
    }, 100);
    return result;
  });
}

/**
 * Dispatches the next waiting job sequentially to the specified printer.
 * Enforces strictly 1 active job at a time per printer.
 */
async function dispatchNextJobForPrinter(printerId) {
  try {
    // Check if printer is active and connected
    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [printerId]);
    if (printerRes.rows.length === 0) return;
    const printer = printerRes.rows[0];

    if (!printer.is_online || printer.status === 'disconnected') {
      console.warn(`[Queue] Printer ${printer.name} (ID: ${printerId}) is currently disconnected.`);
      return;
    }

    // Check if printer is currently processing a job
    const activeJobRes = await db.query(`
      SELECT pj.id FROM print_jobs pj
      WHERE pj.printer_id = $1 AND pj.status IN ('spooling', 'printing')
      LIMIT 1
    `, [printerId]);

    if (activeJobRes.rows.length > 0) {
      console.log(`[Queue] Printer ${printer.name} is currently printing job ${activeJobRes.rows[0].id}. Awaiting completion.`);
      return;
    }

    // Find the next waiting job in sequential order
    const nextQueueItemRes = await db.query(`
      SELECT q.id AS queue_id, q.print_job_id, q.queue_order,
             pj.id AS job_id, pj.order_id, pj.order_document_id,
             od.original_name, od.stored_filename, od.file_path, od.page_count, od.print_settings,
             o.token_number, o.customer_name, o.tracking_token
      FROM printer_job_queue q
      JOIN print_jobs pj ON q.print_job_id = pj.id
      JOIN order_documents od ON pj.order_document_id = od.id
      JOIN orders o ON pj.order_id = o.id
      WHERE q.printer_id = $1 AND q.status = 'waiting' AND pj.status = 'queued'
      ORDER BY q.queue_order ASC
      LIMIT 1
    `, [printerId]);

    if (nextQueueItemRes.rows.length === 0) {
      // No more waiting jobs, set printer to idle
      await db.query("UPDATE printers SET status = 'idle', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [printerId]);
      if (socketHandler) {
        socketHandler.broadcastPrinterStatus(printerId, 'idle');
      }
      return;
    }

    const job = nextQueueItemRes.rows[0];

    // Lock job & update printer to busy
    await db.query(`
      UPDATE printer_job_queue
      SET status = 'processing', locked_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [job.queue_id]);

    await db.query(`
      UPDATE print_jobs
      SET status = 'spooling', started_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [job.job_id]);

    await db.query(`
      UPDATE order_documents
      SET status = 'spooling'
      WHERE id = $1
    `, [job.order_document_id]);

    await db.query(`
      UPDATE printers
      SET status = 'busy', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [printerId]);

    // Update order status to 'printing' if it was 'accepted'
    await db.query(`
      UPDATE orders
      SET status = 'printing', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND status = 'accepted'
    `, [job.order_id]);

    console.log(`[Queue] 🖨️ Dispatching Job ${job.job_id} (Token: ${job.token_number}, Doc: ${job.original_name}) to Printer: ${printer.name}`);

    // Parse print settings
    const printSettings = typeof job.print_settings === 'string'
      ? JSON.parse(job.print_settings)
      : (job.print_settings || {});

    // Dispatch payload to Windows Printer Agent
    const payload = {
      jobId: job.job_id,
      orderId: job.order_id,
      tokenNumber: job.token_number,
      documentId: job.order_document_id,
      documentName: job.original_name,
      fileDownloadUrl: `/api/orders/documents/${job.order_document_id}/download`,
      filePath: job.file_path,
      printerName: printer.windows_printer_name,
      printerModel: printer.model,
      printerId: printer.id,
      printSettings: {
        colour: printSettings.colour || 'bw',
        sides: printSettings.sides || 'single',
        paperSize: printSettings.paperSize || 'A4',
        copies: parseInt(printSettings.copies, 10) || 1,
        pageSelection: printSettings.pageSelection || 'all',
        pageCount: job.page_count,
      },
    };

    if (socketHandler) {
      socketHandler.emitToPrinterAgent(printerId, payload);
      socketHandler.notifyOrderStatusChange(job.order_id, 'printing', {
        printerName: printer.name,
        currentJobId: job.job_id,
      });
      socketHandler.broadcastPrinterStatus(printerId, 'busy', {
        currentJob: payload,
      });
    }

  } catch (err) {
    console.error(`[Queue Error] dispatchNextJobForPrinter(${printerId}):`, err);
  }
}

/**
 * Called when the Windows Printer Agent reports a job state transition.
 */
async function handleJobStatusUpdate(jobId, status, details = {}) {
  try {
    const jobRes = await db.query(`
      SELECT pj.*, od.order_id, od.original_name, p.windows_printer_name, p.name as printer_name
      FROM print_jobs pj
      JOIN order_documents od ON pj.order_document_id = od.id
      JOIN printers p ON pj.printer_id = p.id
      WHERE pj.id = $1
    `, [jobId]);

    if (jobRes.rows.length === 0) return;
    const job = jobRes.rows[0];

    if (status === 'spooling') {
      await db.query(
        "UPDATE print_jobs SET status = 'spooling', spooler_job_id = $2 WHERE id = $1",
        [jobId, details.spoolerJobId || null]
      );
      await db.query("UPDATE order_documents SET status = 'spooling' WHERE id = $1", [job.order_document_id]);
    } else if (status === 'printing') {
      await db.query("UPDATE print_jobs SET status = 'printing' WHERE id = $1", [jobId]);
      await db.query("UPDATE order_documents SET status = 'printing' WHERE id = $1", [job.order_document_id]);
    } else if (status === 'completed') {
      await db.query(`
        UPDATE print_jobs
        SET status = 'completed', completed_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [jobId]);

      await db.query("UPDATE order_documents SET status = 'completed' WHERE id = $1", [job.order_document_id]);
      await db.query("UPDATE printer_job_queue SET status = 'completed' WHERE print_job_id = $1", [jobId]);
      await db.query("UPDATE printers SET total_jobs_completed = total_jobs_completed + 1 WHERE id = $1", [job.printer_id]);

      console.log(`[Queue] ✅ Job ${jobId} successfully completed on printer ${job.printer_name}`);

      // Check if all documents for this order are completed
      const remainingDocs = await db.query(
        "SELECT id FROM order_documents WHERE order_id = $1 AND status != 'completed'",
        [job.order_id]
      );

      const totalDocsRes = await db.query(
        "SELECT COUNT(*) AS total FROM order_documents WHERE order_id = $1",
        [job.order_id]
      );
      const totalDocsCount = parseInt(totalDocsRes.rows[0].total, 10);
      const completedDocsCount = totalDocsCount - remainingDocs.rows.length;

      if (socketHandler) {
        socketHandler.notifyOwner('order:print_progress', {
          orderId: job.order_id,
          tokenNumber: job.token_number,
          currentFile: completedDocsCount,
          totalFiles: totalDocsCount,
          documentName: job.original_name,
        });
      }

      if (remainingDocs.rows.length === 0) {
        // All documents printed! Mark order directly as 'completed' (No intermediate ready state)
        await db.query(
          "UPDATE orders SET status = 'completed', total_collected_price = total_estimated_price, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
          [job.order_id]
        );

        // Update daily earnings pages & copies count
        const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [job.order_id]);
        let tokenNumber = job.token_number;
        let customerName = job.customer_name;
        if (orderRes.rows.length > 0) {
          const ord = orderRes.rows[0];
          tokenNumber = ord.token_number;
          customerName = ord.customer_name;
          await db.query(`
            UPDATE daily_earnings
            SET completed_orders = completed_orders + 1,
                completed_revenue = completed_revenue + $2,
                collected_revenue = collected_revenue + $2,
                pages_printed = pages_printed + $3,
                copies_printed = copies_printed + $4,
                updated_at = CURRENT_TIMESTAMP
            WHERE business_date = $1
          `, [ord.business_date, parseFloat(ord.total_estimated_price || 0), ord.total_pages || 0, ord.total_copies || 1]);
        }

        // Add history record
        await db.query(`
          INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
          VALUES ($1, 'printing', 'completed', 'agent', $2, 'All documents successfully printed on physical printer. Order completed.')
        `, [job.order_id, job.printer_id]);

        if (socketHandler) {
          socketHandler.notifyOrderStatusChange(job.order_id, 'completed', {
            message: 'All documents successfully printed! Order completed.',
          });
          // Prominent printed popup modal event for owner
          socketHandler.notifyOwner('order:printed_popup', {
            orderId: job.order_id,
            tokenNumber,
            customerName,
            status: 'completed',
            printerName: job.printer_name,
            totalDocuments: totalDocsCount,
          });
        }
      }

      // Dispatch next job for this printer immediately
      dispatchNextJobForPrinter(job.printer_id);

    } else if (status === 'failed') {
      const errorMsg = details.errorMessage || 'Printing error occurred on physical printer.';
      console.error(`[Queue] ❌ Job ${jobId} failed on printer ${job.printer_name}: ${errorMsg}`);

      await db.query(`
        UPDATE print_jobs
        SET status = 'failed', error_message = $2
        WHERE id = $1
      `, [jobId, errorMsg]);

      await db.query("UPDATE order_documents SET status = 'failed', error_message = $2 WHERE id = $1", [job.order_document_id, errorMsg]);
      await db.query("UPDATE printer_job_queue SET status = 'failed' WHERE print_job_id = $1", [jobId]);
      await db.query("UPDATE printers SET total_jobs_failed = total_jobs_failed + 1, status = 'idle' WHERE id = $1", [job.printer_id]);

      // Notify owner dashboard of printer error
      if (socketHandler) {
        socketHandler.notifyOwner('printer:error', {
          printerId: job.printer_id,
          printerName: job.printer_name,
          jobId,
          orderId: job.order_id,
          documentName: job.original_name,
          errorMessage: errorMsg,
        });

        socketHandler.notifyOrderStatusChange(job.order_id, 'printing', {
          warning: `Print issue encountered: ${errorMsg}. Shop owner will resolve shortly.`,
        });
      }
    }
  } catch (err) {
    console.error('[Queue Error] handleJobStatusUpdate:', err);
  }
}

/**
 * Retries a failed print job on the same or reassigned printer.
 */
async function retryPrintJob(jobId, newPrinterId = null) {
  const jobRes = await db.query('SELECT * FROM print_jobs WHERE id = $1', [jobId]);
  if (jobRes.rows.length === 0) throw new Error('Job not found');
  const job = jobRes.rows[0];

  const targetPrinterId = newPrinterId || job.printer_id;

  await db.query(`
    UPDATE print_jobs
    SET status = 'queued', printer_id = $2, retry_count = retry_count + 1, error_message = NULL
    WHERE id = $1
  `, [jobId, targetPrinterId]);

  await db.query(`
    UPDATE printer_job_queue
    SET printer_id = $2, status = 'waiting', locked_at = NULL
    WHERE print_job_id = $1
  `, [jobId, targetPrinterId]);

  dispatchNextJobForPrinter(targetPrinterId);
  return { success: true };
}

module.exports = {
  setSocketHandler,
  enqueueOrderPrintJobs,
  dispatchNextJobForPrinter,
  handleJobStatusUpdate,
  retryPrintJob,
};
