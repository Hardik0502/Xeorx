const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const db = require('./db');

async function migrate() {
  console.log('🔄 Running Yash Xerox Database Migrations...');
  await db.initDB();

  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');

  try {
    await db.exec(schemaSql);
    // Dynamic column additions for existing installations
    await db.exec(`
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS agent_id INTEGER REFERENCES printer_agents(id) ON DELETE SET NULL;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS driver_name VARCHAR(150);
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS port_name VARCHAR(150);
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS is_default_bw BOOLEAN DEFAULT FALSE;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS is_default_colour BOOLEAN DEFAULT FALSE;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS role VARCHAR(30) DEFAULT 'both';
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS supported_sizes TEXT DEFAULT '["A4","A3","Legal","A5"]';
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN DEFAULT TRUE;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS last_error TEXT;
      ALTER TABLE printer_agents ADD COLUMN IF NOT EXISTS is_revoked BOOLEAN DEFAULT FALSE;
      ALTER TABLE printer_agents ADD COLUMN IF NOT EXISTS agent_version VARCHAR(32);
      ALTER TABLE printer_agents ADD COLUMN IF NOT EXISTS os_info VARCHAR(150);
      ALTER TABLE printer_agents ADD COLUMN IF NOT EXISTS last_ip VARCHAR(64);
      ALTER TABLE printer_agents ADD COLUMN IF NOT EXISTS installed_printers_json TEXT DEFAULT '[]';
      ALTER TABLE order_documents ADD COLUMN IF NOT EXISTS uploaded_document_id VARCHAR(64);
      ALTER TABLE order_documents ADD COLUMN IF NOT EXISTS storage_provider VARCHAR(30) DEFAULT 'local';
      ALTER TABLE order_documents ADD COLUMN IF NOT EXISTS storage_key TEXT;
      ALTER TABLE order_documents ADD COLUMN IF NOT EXISTS sha256_checksum VARCHAR(64);
      ALTER TABLE order_documents ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS agent_id INTEGER REFERENCES printer_agents(id) ON DELETE SET NULL;
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS downloading_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS printing_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;
    `);
    console.log('✅ Database Schema successfully applied!');
  } catch (err) {
    console.error('❌ Migration failed:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  migrate().then(() => {
    console.log('🎉 Migration complete.');
    process.exit(0);
  });
}

module.exports = migrate;
