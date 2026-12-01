const bcrypt = require('bcryptjs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const db = require('./db');
const migrate = require('./migrate');
const { getShopDateString } = require('../utils/dateUtils');

async function seed() {
  console.log('🌱 Seeding Yash Xerox Database...');
  await migrate();

  // 1. Seed Owner Account
  const ownerEmail = 'yashxerox@yashxerox.com';
  const ownerPlainPassword = 'Y@shXerox@90';
  const passwordHash = await bcrypt.hash(ownerPlainPassword, 12);

  const existingOwner = await db.query('SELECT id FROM owners WHERE email = $1', [ownerEmail]);
  if (existingOwner.rows.length === 0) {
    await db.query(
      `INSERT INTO owners (name, email, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4)`,
      ['Yash Xerox Owner', ownerEmail, passwordHash, false]
    );
    console.log(`✅ Seeded Owner Account: ${ownerEmail}`);
  } else {
    console.log(`ℹ️ Owner Account already exists: ${ownerEmail}`);
  }

  // 2. Seed Shop Settings
  const existingSettings = await db.query('SELECT id FROM shop_settings LIMIT 1');
  if (existingSettings.rows.length === 0) {
    await db.query(`
      INSERT INTO shop_settings (
        is_open, shop_name, tagline, contact_phone, contact_address, business_hours, max_upload_size_mb, document_retention_days, default_printer_ppm, announcement
      ) VALUES (
        TRUE, 'Yash Xerox', 'Your documents, ready to print.', '+91 98765 43210',
        'Shop No. 4, College Road, Near University Gate', '8:00 AM - 9:00 PM',
        1024, 7, 20, 'Welcome to Yash Xerox! High-speed automated document printing.'
      )
    `);
    console.log('✅ Seeded Shop Settings');
  }

  // 3. Seed QR Code Settings
  const existingQR = await db.query('SELECT id FROM qr_settings LIMIT 1');
  if (existingQR.rows.length === 0) {
    const defaultUrl = process.env.CLIENT_URL || 'http://localhost:5173/';
    await db.query(`
      INSERT INTO qr_settings (qr_destination_url, label)
      VALUES ($1, $2)
    `, [defaultUrl, 'Permanent Shop Counter QR Code']);
    console.log('✅ Seeded QR Code Settings');
  }

  // 4. Seed Services
  const defaultServices = [
    { name: 'B&W Xerox / A4 Print', code: 'bw_a4', category: 'print', price: 1.00, unit: 'page', is_default: true, min_qty: 1 },
    { name: 'Colour Xerox / A4 Print', code: 'colour_a4', category: 'print', price: 10.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'B&W A3 Print', code: 'bw_a3', category: 'print', price: 3.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'Colour A3 Print', code: 'colour_a3', category: 'print', price: 20.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'B&W A5 Print', code: 'bw_a5', category: 'print', price: 1.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'Colour A5 Print', code: 'colour_a5', category: 'print', price: 8.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'Legal B&W Print', code: 'bw_legal', category: 'print', price: 1.50, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'Legal Colour Print', code: 'colour_legal', category: 'print', price: 12.00, unit: 'page', is_default: false, min_qty: 1 },
    { name: 'Document Lamination', code: 'lamination', category: 'lamination', price: 20.00, unit: 'item', is_default: false, min_qty: 1 },
    { name: 'Spiral Binding', code: 'spiral_binding', category: 'binding', price: 30.00, unit: 'item', is_default: false, min_qty: 1 },
    { name: 'Book Binding', code: 'book_binding', category: 'binding', price: 50.00, unit: 'item', is_default: false, min_qty: 1 },
    { name: 'Hard Binding', code: 'hard_binding', category: 'binding', price: 80.00, unit: 'item', is_default: false, min_qty: 1 },
  ];

  for (const s of defaultServices) {
    const existing = await db.query('SELECT id FROM services WHERE code = $1', [s.code]);
    if (existing.rows.length === 0) {
      await db.query(
        `INSERT INTO services (name, code, category, price_per_unit, unit_type, is_enabled, is_default, min_quantity)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)`,
        [s.name, s.code, s.category, s.price, s.unit, s.is_default, s.min_qty]
      );
    }
  }
  console.log('✅ Seeded Default Printing & Finishing Services');

  // 5. Note: Do NOT seed fake physical printers or hardcoded static agent tokens.
  // Physical printers must come from real discovery via paired Windows Printer Agent.

  // 6. Ensure initial daily earnings record exists for today (in shop timezone)
  const today = getShopDateString();
  const existingToday = await db.query('SELECT id FROM daily_earnings WHERE business_date = $1', [today]);
  if (existingToday.rows.length === 0) {
    await db.query(`
      INSERT INTO daily_earnings (
        business_date, total_orders, accepted_orders, completed_orders, rejected_orders,
        accepted_revenue, completed_revenue, collected_revenue, outstanding_revenue, pages_printed, copies_printed
      ) VALUES ($1, 0, 0, 0, 0, 0.00, 0.00, 0.00, 0.00, 0, 0)
    `, [today]);
    console.log(`✅ Seeded Daily Earnings Record for ${today}`);
  }

  console.log('🌟 Seeding Completed Successfully!');
}

if (require.main === module) {
  seed().then(() => process.exit(0)).catch((err) => {
    console.error('Seed Error:', err);
    process.exit(1);
  });
}

module.exports = seed;
