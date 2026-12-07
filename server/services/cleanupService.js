const fs = require('fs');
const path = require('path');
const db = require('../database/db');
const logger = require('../utils/logger');
const storageService = require('./storageService');

let intervalHandle = null;

async function runRetentionCleanup() {
  try {
    // 1. Clean abandoned chunk directories older than 24 hours
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    if (fs.existsSync(storageService.TEMP_CHUNK_DIR)) {
      for (const entry of fs.readdirSync(storageService.TEMP_CHUNK_DIR)) {
        const full = path.join(storageService.TEMP_CHUNK_DIR, entry);
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoffMs) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch (e) {}
      }
    }

    // 2. Clean orphaned processing temp files older than 6 hours
    const tempCutoffMs = Date.now() - 6 * 60 * 60 * 1000;
    if (fs.existsSync(storageService.TEMP_PROCESS_DIR)) {
      for (const entry of fs.readdirSync(storageService.TEMP_PROCESS_DIR)) {
        const full = path.join(storageService.TEMP_PROCESS_DIR, entry);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && stat.mtimeMs < tempCutoffMs) {
            fs.unlinkSync(full);
          }
        } catch (e) {}
      }
    }

    // 3. Mark expired uploaded_documents past retention window and delete stored objects
    const expiredUploadsRes = await db.query(
      `SELECT id, storage_provider, storage_key, raw_storage_key
       FROM uploaded_documents
       WHERE processing_status != 'expired'
         AND expires_at IS NOT NULL
         AND expires_at < CURRENT_TIMESTAMP
         AND id NOT IN (
           SELECT od.uploaded_document_id FROM order_documents od
           JOIN orders o ON od.order_id = o.id
           WHERE od.uploaded_document_id IS NOT NULL
             AND o.status IN ('pending', 'accepted', 'printing')
         )`
    );

    for (const row of expiredUploadsRes.rows) {
      if (row.storage_key) {
        await storageService.deleteObject(row.storage_key, row.storage_provider);
      }
      if (row.raw_storage_key && row.raw_storage_key !== row.storage_key) {
        await storageService.deleteObject(row.raw_storage_key, row.storage_provider);
      }
      await db.query(
        "UPDATE uploaded_documents SET processing_status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [row.id]
      );
    }

    // 4. Delete order_documents binary files whose 5-minute post-print expiry has elapsed
    const expiredOrderDocsRes = await db.query(
      `SELECT od.id, od.order_id, od.uploaded_document_id, od.storage_provider, od.storage_key, od.file_path
       FROM order_documents od
       JOIN orders o ON od.order_id = o.id
       WHERE od.expires_at IS NOT NULL
         AND od.expires_at < CURRENT_TIMESTAMP
         AND o.status IN ('completed', 'ready')
         AND (od.storage_key IS NOT NULL OR od.file_path IS NOT NULL)`
    );

    for (const row of expiredOrderDocsRes.rows) {
      if (row.storage_key) {
        await storageService.deleteObject(row.storage_key, row.storage_provider || 'local');
      }
      if (row.file_path && row.file_path !== row.storage_key && fs.existsSync(row.file_path)) {
        try {
          fs.unlinkSync(row.file_path);
        } catch (e) {}
      }
      await db.query(
        'UPDATE order_documents SET storage_key = NULL, file_path = NULL, expires_at = NULL WHERE id = $1',
        [row.id]
      );
      if (row.uploaded_document_id) {
        await db.query(
          "UPDATE uploaded_documents SET processing_status = 'expired', expires_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
          [row.uploaded_document_id]
        );
      }
    }

    // 5. Mark abandoned uploading sessions older than 24h as expired
    await db.query(
      `UPDATE uploaded_documents
       SET processing_status = 'expired', error_message = 'Upload session expired before completion', updated_at = CURRENT_TIMESTAMP
       WHERE processing_status IN ('uploading', 'uploaded')
         AND created_at < CURRENT_TIMESTAMP - INTERVAL '24 hours'`
    );

    const purgedTotal = expiredUploadsRes.rows.length + expiredOrderDocsRes.rows.length;
    if (purgedTotal > 0) {
      logger.info('CLEANUP', 'Purged expired document blobs per shop retention/post-print policy', {
        purgedCount: purgedTotal,
      });
    }
  } catch (err) {
    logger.warn('CLEANUP', 'Retention cleanup run encountered warning', { error: err.message });
  }
}

async function scheduleOrderDocumentExpiry(orderId, delayMinutes = 5) {
  try {
    const expiresAt = new Date(Date.now() + delayMinutes * 60 * 1000);
    await db.query(
      'UPDATE order_documents SET expires_at = $2 WHERE order_id = $1',
      [orderId, expiresAt]
    );
    await db.query(
      `UPDATE uploaded_documents
       SET expires_at = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id IN (
         SELECT uploaded_document_id FROM order_documents
         WHERE order_id = $1 AND uploaded_document_id IS NOT NULL
       )`,
      [orderId, expiresAt]
    );
    logger.info('CLEANUP', `Scheduled automatic file deletion ${delayMinutes} min after print completion`, {
      orderId,
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err) {
    logger.warn('CLEANUP', 'Failed to schedule post-print file expiry', {
      orderId,
      error: err.message,
    });
  }
}

function startCleanupScheduler(intervalMs = 60 * 1000) {
  if (intervalHandle) return;
  intervalHandle = setInterval(runRetentionCleanup, intervalMs);
  if (typeof intervalHandle.unref === 'function') {
    intervalHandle.unref();
  }
  setTimeout(runRetentionCleanup, 15000).unref?.();
}

function stopCleanupScheduler() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  runRetentionCleanup,
  scheduleOrderDocumentExpiry,
  startCleanupScheduler,
  stopCleanupScheduler,
};
