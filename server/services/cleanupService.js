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

    // 4. Mark abandoned uploading sessions older than 24h as expired
    await db.query(
      `UPDATE uploaded_documents
       SET processing_status = 'expired', error_message = 'Upload session expired before completion', updated_at = CURRENT_TIMESTAMP
       WHERE processing_status IN ('uploading', 'uploaded')
         AND created_at < CURRENT_TIMESTAMP - INTERVAL '24 hours'`
    );

    if (expiredUploadsRes.rows.length > 0) {
      logger.info('CLEANUP', 'Purged expired document blobs per shop retention policy', {
        purgedCount: expiredUploadsRes.rows.length,
      });
    }
  } catch (err) {
    logger.warn('CLEANUP', 'Retention cleanup run encountered warning', { error: err.message });
  }
}

function startCleanupScheduler(intervalMs = 60 * 60 * 1000) {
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
  startCleanupScheduler,
  stopCleanupScheduler,
};
