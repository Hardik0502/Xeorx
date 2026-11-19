const bcrypt = require('bcryptjs');
const db = require('./db');

async function resetPassword() {
  await db.initDB();
  const hash = await bcrypt.hash('Y@shXerox@90', 12);
  await db.query(
    'UPDATE owners SET password_hash = $1, must_change_password = FALSE WHERE email = $2',
    [hash, 'yashxerox@yashxerox.com']
  );
  console.log('✅ Password successfully reset to Y@shXerox@90');
  process.exit(0);
}

resetPassword().catch((err) => {
  console.error(err);
  process.exit(1);
});
