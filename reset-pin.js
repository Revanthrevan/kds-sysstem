// Sets a new Admin PIN.   node reset-pin.js 123456      (PIN = 4 to 8 digits)
// Safe to run while the program is running: the change is in force immediately for the next login.
const fs = require('fs');
const path = require('path');
const dbm = require('./src/db');
const auth = require('./src/auth');
const pin = String(process.argv[2] || process.env.NEW_PIN || '').trim();
const file = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'smash.db');
const stop = m => { console.log('\nPIN NOT CHANGED: ' + m); process.exit(1); };
if (!/^\d{4,8}$/.test(pin)) stop('the PIN must be 4 to 8 digits, numbers only.');
if (!fs.existsSync(file)) stop('no data found at ' + file + '. Start the program once with start.bat, then try again.');
try {
  const db = dbm.open(file);
  db.exec('PRAGMA busy_timeout = 8000');
  if (!dbm.get(db, "SELECT id FROM users WHERE name = 'Admin'")) auth.createUser(db, 'Admin', 'admin', pin); else auth.setPin(db, 'Admin', pin);
  dbm.run(db, "UPDATE users SET active = 1 WHERE name = 'Admin'");
  const ok = dbm.get(db, "SELECT pin_hash, salt FROM users WHERE name = 'Admin'");
  if (!ok) stop('could not save.');
  db.close();
  console.log('\nAdmin PIN changed. Use the new PIN the next time you tap the top-right corner 7 times.');
} catch (e) { stop(e.message + (/lock|busy/i.test(e.message) ? ' (close the other black window and try again)' : '')); }
