// Used by the installer: creates the database with the Admin PIN the person chose (environment variable NEW_PIN).
// An existing database keeps its PIN.
const fs = require('fs');
const path = require('path');
const dbm = require('../src/db');
const auth = require('../src/auth');
const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });
const db = dbm.open(path.join(dir, 'smash.db'));
const made = auth.seedUsers(db, { ADMIN_PIN: process.env.NEW_PIN });
db.close();
console.log(made ? 'Admin PIN saved' : 'Existing data kept');
