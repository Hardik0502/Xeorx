const path = require('path');
const fs = require('fs');

let pool = null;
let pgliteInstance = null;
let isPGlite = false;

// Initialize Database Connection
async function initDB() {
  const connectionString = process.env.DATABASE_URL;

  if (connectionString) {
    try {
      const { Pool } = require('pg');
      pool = new Pool({
        connectionString,
        ssl: process.env.NODE_ENV === 'production' && !connectionString.includes('localhost') ? { rejectUnauthorized: false } : false,
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      });

      // Test connection
      const client = await pool.connect();
      console.log('✅ Connected to external PostgreSQL database via Pool');
      client.release();
      isPGlite = false;
      return;
    } catch (err) {
      console.warn('⚠️ Could not connect to external PostgreSQL, falling back to embedded PGlite:', err.message);
    }
  }

  // Fallback to PGlite (Embedded persistent PostgreSQL engine)
  try {
    const { PGlite } = require('@electric-sql/pglite');
    const dataDir = process.env.PGDATA_DIR || path.join(__dirname, '..', 'data', 'pgdata');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Auto-clean stale lockfile left over from abrupt termination
    const pidFile = path.join(dataDir, 'postmaster.pid');
    if (fs.existsSync(pidFile)) {
      try {
        fs.unlinkSync(pidFile);
        console.log('🧹 Cleaned up stale postmaster.pid lockfile before initializing PGlite.');
      } catch (cleanErr) {
        console.warn('⚠️ Could not remove postmaster.pid:', cleanErr.message);
      }
    }

    try {
      pgliteInstance = new PGlite(dataDir);
      await pgliteInstance.waitReady;
    } catch (pgErr) {
      console.warn('⚠️ Corrupt or unrecoverable PGlite directory detected:', pgErr.message || pgErr);
      const corruptDir = `${dataDir}_backup_${Date.now()}`;
      try {
        fs.renameSync(dataDir, corruptDir);
        console.log(`📦 Moved corrupt pgdata to: ${corruptDir}`);
      } catch (renameErr) {
        console.warn('⚠️ Could not rename corrupt dir, removing:', renameErr.message);
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
      fs.mkdirSync(dataDir, { recursive: true });
      pgliteInstance = new PGlite(dataDir);
      await pgliteInstance.waitReady;
      console.log('✅ Re-initialized fresh PGlite database cleanly.');
    }

    isPGlite = true;
    console.log(`✅ Initialized persistent embedded PostgreSQL (PGlite) at: ${dataDir}`);
  } catch (err) {
    console.error('❌ Failed to initialize database:', err);
    throw err;
  }
}

// Unified Query Function (single statement with parameterized values)
async function query(text, params = []) {
  if (!pool && !pgliteInstance) {
    await initDB();
  }

  try {
    if (pool && !isPGlite) {
      const res = await pool.query(text, params);
      return res;
    } else {
      // PGlite query
      const res = await pgliteInstance.query(text, params);
      return {
        rows: res.rows || [],
        rowCount: res.rows ? res.rows.length : (res.affectedRows || 0),
        fields: res.fields || [],
      };
    }
  } catch (error) {
    console.error('Database Query Error:', { sql: text, params, error: error.message });
    throw error;
  }
}

// Multi-statement raw script execution (e.g. migrations)
async function exec(text) {
  if (!pool && !pgliteInstance) {
    await initDB();
  }

  try {
    if (pool && !isPGlite) {
      return await pool.query(text);
    } else {
      return await pgliteInstance.exec(text);
    }
  } catch (error) {
    console.error('Database Exec Error:', error.message);
    throw error;
  }
}

// Transaction Helper
async function transaction(callback) {
  if (!pool && !pgliteInstance) {
    await initDB();
  }

  if (pool && !isPGlite) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await callback({
        query: (text, params) => client.query(text, params),
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    // PGlite transaction
    return await pgliteInstance.transaction(async (tx) => {
      return await callback({
        query: (text, params) => tx.query(text, params),
      });
    });
  }
}

async function closeDB() {
  if (pool) {
    await pool.end();
    pool = null;
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
}

module.exports = {
  initDB,
  closeDB,
  query,
  exec,
  transaction,
  getIsPGlite: () => isPGlite,
};
