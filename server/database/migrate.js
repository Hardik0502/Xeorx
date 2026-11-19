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
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS is_default_bw BOOLEAN DEFAULT FALSE;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS is_default_colour BOOLEAN DEFAULT FALSE;
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS role VARCHAR(30) DEFAULT 'both';
      ALTER TABLE printers ADD COLUMN IF NOT EXISTS supported_sizes TEXT DEFAULT '["A4","A3","Legal","A5"]';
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
