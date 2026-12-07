const crypto = require('crypto');
const db = require('../database/db');
const logger = require('../utils/logger');
const cleanupService = require('./cleanupService');

let socketHandler = null;

function setSocketHandler(handler) {
  socketHandler = handler;
}

/**
 * Recovers jobs interrupted by an ungraceful backend restart.
 * - Jobs still in 'assigned' or 'downloading' were NOT sent to Windows Spooler, so they can be re-queued safely.
 * - Jobs in 'printing' / 'spooling' may already be partly printed on paper, so they are flagged for manual owner review
 *   instead of risking duplicate physical printing.
 */
async function recoverInterruptedJobsOnBoot() {
  try {
    const safeRequeue = await db.query(`
      UPDATE print_jobs
      SET status = 'queued', error_message = NULL
      WHERE status IN ('assigned', 'downloading')
      RETURNING id
    `);
    if (safeRequeue.rows.length > 0) {
      const ids = safeRequeue.rows.map((r) => r.id);
      await db.query(
        `UPDATE printer_job_queue SET status = 'waiting', locked_at = NULL WHERE print_job_id = ANY($1::varchar[])`,
        [ids]
      );
      logger.info('QUEUE', 'Re-queued pre-spool interrupted jobs on startup', { count: ids.length });
    }

    const activeSpool = await db.query(`
      UPDATE print_jobs
      SET status = 'failed',
          error_message = 'Backend restarted while document was printing. Verify physical output on printer before retrying to avoid duplicate pages.'
      WHERE status IN ('printing', 'spooling')
      RETURNING id, order_document_id, printer_id
    `);
    if (activeSpool.rows.length > 0) {
      for (const row of activeSpool.rows) {
        await db.query(
          "UPDATE printer_job_queue SET status = 'failed' WHERE print_job_id = $1",
          [row.id]
        );
        if (row.order_document_id) {
          await db.query(
            "UPDATE order_documents SET status = 'failed', error_message = 'Printing interrupted by server restart. Verify physical pages before retry.' WHERE id = $1",
            [row.order_document_id]
          );
        }
      }
      logger.warn('QUEUE', 'Flagged in-progress spool jobs after restart to prevent duplicate pages', {
        count: activeSpool.rows.length,
      });
    }
  } catch (err) {
    logger.warn('QUEUE', 'Failed startup job recovery check', { error: err.message });
  }
}

/**
 * Enqueues print jobs for all documents in an approved order across selected/smart-routed printers.
 */
async function enqueueOrderPrintJobs(orderId, defaultPrinterId, docPrinterMap = {}) {
  const printersRes = await db.query('SELECT * FROM printers WHERE is_enabled = TRUE AND is_online = TRUE');
  const allPrinters = printersRes.rows;

  const defaultBwPrinter =
    allPrinters.find((p) => p.is_default_bw || p.role === 'bw') ||
    allPrinters.find((p) => String(p.id) === String(defaultPrinterId)) ||
    allPrinters[0];
  const defaultColourPrinter =
    allPrinters.find((p) => p.is_default_colour || p.role === 'colour') ||
    allPrinters.find((p) => String(p.id) === String(defaultPrinterId)) ||
    defaultBwPrinter;

  return db
    .transaction(async (tx) => {
      const orderRes = await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      if (orderRes.rows.length === 0) {
        throw new Error(`Order ${orderId} not found`);
      }
      const order = orderRes.rows[0];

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

        if (docPrinterMap && docPrinterMap[doc.id]) {
          targetPrinterId = parseInt(docPrinterMap[doc.id], 10);
        }

        if (!targetPrinterId) {
          let printSettings = {};
          try {
            printSettings =
              typeof doc.print_settings === 'string'
                ? JSON.parse(doc.print_settings)
                : doc.print_settings || {};
          } catch (e) {}

          const isColour = printSettings.colour === 'colour';
          const paperSize = ((printSettings.paperSize || 'A4') + '').toUpperCase();

          if (paperSize !== 'A4') {
            const sizePrinter = allPrinters.find((p) => {
              let sizes = ['A4', 'A3', 'Legal', 'A5'];
              if (typeof p.supported_sizes === 'string') {
                try {
                  sizes = JSON.parse(p.supported_sizes);
                } catch (e) {}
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
              targetPrinterId = parseInt(defaultPrinterId, 10) || (allPrinters[0] && allPrinters[0].id);
            }
          }
        }

        if (!targetPrinterId) {
          targetPrinterId = parseInt(defaultPrinterId, 10);
        }

        const printerMeta = allPrinters.find((p) => Number(p.id) === Number(targetPrinterId));
        const agentId = printerMeta ? printerMeta.agent_id : null;
        touchedPrinterIds.add(targetPrinterId);

        if (printerMaxOrders[targetPrinterId] === undefined) {
          const maxQueueRes = await tx.query(
            'SELECT COALESCE(MAX(queue_order), 0) AS max_order FROM printer_job_queue WHERE printer_id = $1',
            [targetPrinterId]
          );
          printerMaxOrders[targetPrinterId] = parseInt(maxQueueRes.rows[0].max_order, 10);
        }

        printerMaxOrders[targetPrinterId] += 1;
        const queueOrder = printerMaxOrders[targetPrinterId];

        const idempotencyKey = `${orderId}:${doc.id}:0`;
        const existingJobRes = await tx.query(
          'SELECT id FROM print_jobs WHERE idempotency_key = $1',
          [idempotencyKey]
        );

        if (existingJobRes.rows.length > 0) {
          createdJobs.push({
            jobId: existingJobRes.rows[0].id,
            documentId: doc.id,
            printerId: targetPrinterId,
            deduplicated: true,
          });
          continue;
        }

        const jobId = 'job_' + crypto.randomUUID();
        await tx.query(
          `
          INSERT INTO print_jobs (
            id, idempotency_key, order_id, order_document_id, printer_id, agent_id, status, retry_count
          ) VALUES ($1, $2, $3, $4, $5, $6, 'queued', 0)
        `,
          [jobId, idempotencyKey, orderId, doc.id, targetPrinterId, agentId]
        );

        await tx.query(
          `
          INSERT INTO printer_job_queue (
            printer_id, print_job_id, queue_order, status
          ) VALUES ($1, $2, $3, 'waiting')
        `,
          [targetPrinterId, jobId, queueOrder]
        );

        createdJobs.push({ jobId, documentId: doc.id, printerId: targetPrinterId });
      }

      return { order, createdJobs, touchedPrinterIds: Array.from(touchedPrinterIds) };
    })
    .then(async (result) => {
      setTimeout(() => {
        for (const pId of result.touchedPrinterIds) {
          dispatchNextJobForPrinter(pId);
        }
      }, 50);
      return result;
    });
}

/**
 * Dispatches the next waiting job sequentially to the specified printer.
 * Enforces strictly 1 active job at a time per printer and requires an online connected agent.
 */
async function dispatchNextJobForPrinter(printerId) {
  try {
    const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [printerId]);
    if (printerRes.rows.length === 0) return;
    const printer = printerRes.rows[0];

    if (!printer.is_enabled || !printer.is_online || printer.status === 'disconnected') {
      logger.warn('QUEUE', 'Printer unavailable for dispatch', {
        printerId,
        printerName: printer.name,
        isEnabled: printer.is_enabled,
        isOnline: printer.is_online,
      });
      return;
    }

    if (!socketHandler || !socketHandler.isAgentOnline(printer.agent_id)) {
      logger.warn('QUEUE', 'Cannot dispatch print job: Windows Printer Agent is offline', {
        printerId,
        printerName: printer.name,
        agentId: printer.agent_id,
      });
      if (socketHandler) {
        socketHandler.notifyOwner('printer:error', {
          printerId: printer.id,
          printerName: printer.name,
          code: 'AGENT_OFFLINE',
          errorMessage: `Windows PC agent for "${printer.name}" is offline. Jobs remain safely queued until the PC reconnects.`,
        });
      }
      return;
    }

    // Enforce 1 active job per printer
    const activeJobRes = await db.query(
      `SELECT pj.id FROM print_jobs pj
       WHERE pj.printer_id = $1 AND pj.status IN ('assigned', 'downloading', 'spooling', 'printing')
       LIMIT 1`,
      [printerId]
    );

    if (activeJobRes.rows.length > 0) {
      return;
    }

    const nextQueueItemRes = await db.query(
      `SELECT q.id AS queue_id, q.print_job_id, q.queue_order,
              pj.id AS job_id, pj.idempotency_key, pj.order_id, pj.order_document_id, pj.retry_count,
              od.original_name, od.stored_filename, od.file_path, od.storage_key, od.sha256_checksum, od.page_count, od.print_settings,
              o.token_number, o.customer_name, o.tracking_token, o.status AS order_status
       FROM printer_job_queue q
       JOIN print_jobs pj ON q.print_job_id = pj.id
       JOIN order_documents od ON pj.order_document_id = od.id
       JOIN orders o ON pj.order_id = o.id
       WHERE q.printer_id = $1 AND q.status = 'waiting' AND pj.status = 'queued'
       ORDER BY q.queue_order ASC
       LIMIT 1`,
      [printerId]
    );

    if (nextQueueItemRes.rows.length === 0) {
      await db.query(
        "UPDATE printers SET status = 'idle', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [printerId]
      );
      if (socketHandler) {
        socketHandler.broadcastPrinterStatus(printerId, 'idle');
      }
      return;
    }

    const job = nextQueueItemRes.rows[0];

    await db.query(
      "UPDATE printer_job_queue SET status = 'processing', locked_at = CURRENT_TIMESTAMP WHERE id = $1",
      [job.queue_id]
    );

    await db.query(
      "UPDATE print_jobs SET status = 'assigned', assigned_at = CURRENT_TIMESTAMP WHERE id = $1",
      [job.job_id]
    );

    await db.query("UPDATE order_documents SET status = 'assigned' WHERE id = $1", [
      job.order_document_id,
    ]);

    await db.query(
      "UPDATE printers SET status = 'busy', last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [printerId]
    );

    let printSettings = {};
    try {
      printSettings =
        typeof job.print_settings === 'string'
          ? JSON.parse(job.print_settings)
          : job.print_settings || {};
    } catch (e) {}

    const payload = {
      jobId: job.job_id,
      idempotencyKey: job.idempotency_key || `${job.job_id}:${job.retry_count || 0}`,
      orderId: job.order_id,
      tokenNumber: job.token_number,
      documentId: job.order_document_id,
      documentName: job.original_name,
      sha256: job.sha256_checksum || null,
      fileDownloadUrl: `/api/orders/documents/${job.order_document_id}/download`,
      printerName: printer.windows_printer_name,
      printerFriendlyName: printer.name,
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

    const emitted = socketHandler.emitToPrinterAgent(printer.agent_id, payload);
    if (!emitted) {
      // Revert back to queued because agent dropped before delivery
      await db.query("UPDATE printer_job_queue SET status = 'waiting', locked_at = NULL WHERE id = $1", [
        job.queue_id,
      ]);
      await db.query("UPDATE print_jobs SET status = 'queued' WHERE id = $1", [job.job_id]);
      await db.query("UPDATE order_documents SET status = 'pending' WHERE id = $1", [
        job.order_document_id,
      ]);
      await db.query("UPDATE printers SET status = 'idle' WHERE id = $1", [printerId]);
      logger.warn('QUEUE', 'Agent went offline during job dispatch; reverted job to queued', {
        jobId: job.job_id,
        printerId,
      });
      return;
    }

    const prevOrderStatus = job.order_status;
    if (prevOrderStatus === 'accepted' || prevOrderStatus === 'pending') {
      await db.query(
        "UPDATE orders SET status = 'printing', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status IN ('accepted', 'pending')",
        [job.order_id]
      );
      await db.query(
        `INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
         VALUES ($1, $2, 'printing', 'system', $3, $4)`,
        [job.order_id, prevOrderStatus, printer.id, `Dispatched ${job.original_name} to ${printer.name}`]
      );
    }

    logger.info('PRINT_JOB', 'Dispatched print job to Windows Printer Agent', {
      jobId: job.job_id,
      orderId: job.order_id,
      tokenNumber: job.token_number,
      printerId: printer.id,
      windowsPrinterName: printer.windows_printer_name,
    });

    socketHandler.notifyOrderStatusChange(job.order_id, 'printing', {
      previousStatus: prevOrderStatus,
      printerName: printer.name,
      currentJobId: job.job_id,
    });
    socketHandler.broadcastPrinterStatus(printerId, 'busy', {
      currentJob: payload,
    });
  } catch (err) {
    logger.error('QUEUE', 'dispatchNextJobForPrinter error', { printerId, error: err.message });
  }
}

async function dispatchQueuedJobsForAgent(agentId) {
  const printersRes = await db.query(
    'SELECT id FROM printers WHERE agent_id = $1 AND is_enabled = TRUE AND is_online = TRUE',
    [agentId]
  );
  for (const row of printersRes.rows) {
    await dispatchNextJobForPrinter(row.id);
  }
}

/**
 * Handles status transitions reported by the Windows Printer Agent.
 * Idempotent: ignores duplicate terminal updates so counters never double-count.
 */
async function handleJobStatusUpdate(jobId, rawStatus, details = {}, reportingAgentId = null) {
  const status = rawStatus === 'spooling' ? 'printing' : rawStatus;
  try {
    const jobRes = await db.query(
      `SELECT pj.*, od.order_id, od.original_name, p.windows_printer_name, p.name as printer_name
       FROM print_jobs pj
       JOIN order_documents od ON pj.order_document_id = od.id
       LEFT JOIN printers p ON pj.printer_id = p.id
       WHERE pj.id = $1`,
      [jobId]
    );

    if (jobRes.rows.length === 0) return;
    const job = jobRes.rows[0];

    // Prevent double-processing terminal states
    if (job.status === 'completed' || job.status === 'cancelled') {
      logger.warn('PRINT_JOB', 'Ignoring duplicate status update for terminal job', {
        jobId,
        currentStatus: job.status,
        reportedStatus: status,
      });
      return;
    }

    if (status === 'downloading') {
      await db.query(
        "UPDATE print_jobs SET status = 'downloading', downloading_at = CURRENT_TIMESTAMP WHERE id = $1",
        [jobId]
      );
      await db.query("UPDATE order_documents SET status = 'downloading' WHERE id = $1", [
        job.order_document_id,
      ]);
    } else if (status === 'printing') {
      await db.query(
        `UPDATE print_jobs
         SET status = 'printing',
             spooler_job_id = COALESCE($2, spooler_job_id),
             printing_at = COALESCE(printing_at, CURRENT_TIMESTAMP),
             started_at = COALESCE(started_at, CURRENT_TIMESTAMP)
         WHERE id = $1`,
        [jobId, details.spoolerJobId || null]
      );
      await db.query("UPDATE order_documents SET status = 'printing' WHERE id = $1", [
        job.order_document_id,
      ]);
      await db.query(
        "UPDATE orders SET status = 'printing', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status IN ('accepted', 'pending')",
        [job.order_id]
      );
      if (socketHandler) {
        socketHandler.notifyOrderStatusChange(job.order_id, 'printing', {
          printerName: job.printer_name,
          currentJobId: jobId,
        });
      }
    } else if (status === 'completed') {
      // Atomic check-and-set so duplicate completion messages can never double count
      const updateRes = await db.query(
        `UPDATE print_jobs
         SET status = 'completed', completed_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status != 'completed'
         RETURNING id`,
        [jobId]
      );
      if (updateRes.rowCount === 0) return;

      await db.query(
        "UPDATE order_documents SET status = 'completed', error_message = NULL WHERE id = $1",
        [job.order_document_id]
      );
      await db.query("UPDATE printer_job_queue SET status = 'completed' WHERE print_job_id = $1", [
        jobId,
      ]);
      if (job.printer_id) {
        await db.query(
          "UPDATE printers SET total_jobs_completed = total_jobs_completed + 1, last_error = NULL WHERE id = $1",
          [job.printer_id]
        );
      }

      logger.info('PRINT_JOB', 'Physical print job completed cleanly', {
        jobId,
        orderId: job.order_id,
        printerId: job.printer_id,
        printerName: job.printer_name,
      });

      const remainingDocs = await db.query(
        "SELECT id FROM order_documents WHERE order_id = $1 AND status != 'completed'",
        [job.order_id]
      );
      const totalDocsRes = await db.query(
        'SELECT COUNT(*)::int AS total FROM order_documents WHERE order_id = $1',
        [job.order_id]
      );
      const totalDocsCount = totalDocsRes.rows[0].total;
      const completedDocsCount = totalDocsCount - remainingDocs.rows.length;

      if (socketHandler) {
        socketHandler.notifyOwner('order:print_progress', {
          orderId: job.order_id,
          currentFile: completedDocsCount,
          totalFiles: totalDocsCount,
          documentName: job.original_name,
        });
      }

      if (remainingDocs.rows.length === 0) {
        const ordRes = await db.query(
          `UPDATE orders
           SET status = 'completed',
               total_collected_price = CASE WHEN total_collected_price > 0 THEN total_collected_price ELSE total_estimated_price END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND status != 'completed'
           RETURNING *`,
          [job.order_id]
        );

        if (ordRes.rows.length > 0) {
          const ord = ordRes.rows[0];
          await cleanupService.scheduleOrderDocumentExpiry(job.order_id, 5);
          await db.query(
            `INSERT INTO daily_earnings (
               business_date, total_orders, completed_orders, completed_revenue, collected_revenue, pages_printed, copies_printed
             ) VALUES ($1, 1, 1, $2, $2, $3, $4)
             ON CONFLICT (business_date) DO UPDATE
             SET completed_orders = daily_earnings.completed_orders + 1,
                 completed_revenue = daily_earnings.completed_revenue + $2,
                 collected_revenue = daily_earnings.collected_revenue + $2,
                 pages_printed = daily_earnings.pages_printed + $3,
                 copies_printed = daily_earnings.copies_printed + $4,
                 updated_at = CURRENT_TIMESTAMP`,
            [ord.business_date, parseFloat(ord.total_estimated_price || 0), ord.total_pages || 0, ord.total_copies || 1]
          );

          await db.query(
            `INSERT INTO order_status_history (order_id, previous_status, new_status, action_by, printer_id, remarks)
             VALUES ($1, 'printing', 'completed', 'agent', $2, 'All documents printed on physical printer. Order completed.')`,
            [job.order_id, job.printer_id]
          );

          if (socketHandler) {
            await socketHandler.notifyOrderStatusChange(job.order_id, 'completed', {
              previousStatus: 'printing',
              message: 'All documents successfully printed! Order completed.',
            });
            socketHandler.notifyOwner('order:printed_popup', {
              orderId: job.order_id,
              tokenNumber: ord.token_number,
              customerName: ord.customer_name,
              status: 'completed',
              printerName: job.printer_name,
              totalDocuments: totalDocsCount,
            });
          }
        }
      }

      if (job.printer_id) {
        dispatchNextJobForPrinter(job.printer_id);
      }
    } else if (status === 'failed') {
      const errorMsg = details.errorMessage || 'Printing error occurred on physical printer.';
      logger.error('PRINT_JOB', 'Physical print job failed', {
        jobId,
        orderId: job.order_id,
        printerId: job.printer_id,
        printerName: job.printer_name,
        error: errorMsg,
      });

      await db.query(
        "UPDATE print_jobs SET status = 'failed', error_message = $2 WHERE id = $1",
        [jobId, errorMsg]
      );
      await db.query(
        "UPDATE order_documents SET status = 'failed', error_message = $2 WHERE id = $1",
        [job.order_document_id, errorMsg]
      );
      await db.query("UPDATE printer_job_queue SET status = 'failed' WHERE print_job_id = $1", [
        jobId,
      ]);
      if (job.printer_id) {
        await db.query(
          "UPDATE printers SET total_jobs_failed = total_jobs_failed + 1, status = 'idle', last_error = $2 WHERE id = $1",
          [job.printer_id, errorMsg]
        );
      }

      if (socketHandler) {
        socketHandler.notifyOwner('printer:error', {
          printerId: job.printer_id,
          printerName: job.printer_name,
          jobId,
          orderId: job.order_id,
          documentName: job.original_name,
          errorMessage: errorMsg,
        });
        await socketHandler.notifyOrderStatusChange(job.order_id, 'printing', {
          previousStatus: 'printing',
          warning: `Print issue encountered on ${job.printer_name || 'printer'}: ${errorMsg}`,
        });
      }

      // Advance queue for next non-blocked jobs if printer isn't completely offline
      if (job.printer_id) {
        dispatchNextJobForPrinter(job.printer_id);
      }
    } else if (status === 'cancelled') {
      await db.query(
        "UPDATE print_jobs SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP WHERE id = $1",
        [jobId]
      );
      await db.query("UPDATE printer_job_queue SET status = 'failed' WHERE print_job_id = $1", [
        jobId,
      ]);
      if (job.printer_id) {
        dispatchNextJobForPrinter(job.printer_id);
      }
    }
  } catch (err) {
    logger.error('QUEUE', 'handleJobStatusUpdate error', { jobId, status, error: err.message });
  }
}

async function retryPrintJob(jobId, newPrinterId = null) {
  const jobRes = await db.query('SELECT * FROM print_jobs WHERE id = $1', [jobId]);
  if (jobRes.rows.length === 0) throw new Error('Job not found');
  const job = jobRes.rows[0];

  const targetPrinterId = newPrinterId || job.printer_id;
  if (!targetPrinterId) {
    throw new Error('No printer selected for retry.');
  }

  const printerRes = await db.query('SELECT * FROM printers WHERE id = $1', [targetPrinterId]);
  if (printerRes.rows.length === 0) {
    throw new Error('Selected printer not found.');
  }
  const printer = printerRes.rows[0];
  if (!printer.is_enabled || !printer.is_online) {
    throw new Error(`Printer "${printer.name}" is currently offline or disabled.`);
  }

  const nextRetryCount = (parseInt(job.retry_count, 10) || 0) + 1;
  const newIdempotencyKey = `${job.order_id}:${job.order_document_id}:retry_${nextRetryCount}`;

  await db.query(
    `UPDATE print_jobs
     SET status = 'queued',
         printer_id = $2,
         agent_id = $3,
         idempotency_key = $4,
         retry_count = $5,
         error_message = NULL
     WHERE id = $1`,
    [jobId, targetPrinterId, printer.agent_id, newIdempotencyKey, nextRetryCount]
  );

  await db.query(
    `UPDATE printer_job_queue
     SET printer_id = $2, status = 'waiting', locked_at = NULL
     WHERE print_job_id = $1`,
    [jobId, targetPrinterId]
  );

  if (job.order_document_id) {
    await db.query(
      "UPDATE order_documents SET status = 'pending', error_message = NULL WHERE id = $1",
      [job.order_document_id]
    );
  }

  await dispatchNextJobForPrinter(targetPrinterId);
  return { success: true };
}

async function cancelPrintJob(jobId) {
  await db.query(
    "UPDATE print_jobs SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP WHERE id = $1",
    [jobId]
  );
  await db.query("UPDATE printer_job_queue SET status = 'failed' WHERE print_job_id = $1", [jobId]);
  return { success: true };
}

module.exports = {
  setSocketHandler,
  recoverInterruptedJobsOnBoot,
  enqueueOrderPrintJobs,
  dispatchNextJobForPrinter,
  dispatchQueuedJobsForAgent,
  handleJobStatusUpdate,
  retryPrintJob,
  cancelPrintJob,
};
