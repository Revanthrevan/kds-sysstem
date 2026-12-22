// PIN login for the people who change settings or run the tawa. Kitchen screens can watch without logging in.
const crypto = require('crypto');
const { get, all, run, HttpError, bad, getSetting, setSetting } = require('./db');
const { audit } = require('./audit');

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const sessions = new Map();          // token -> { user, expires }
const TTL = 12 * 3600 * 1000;
const rank = { master: 1, admin: 2 };  // admin can do everything a master can

function createUser(db, name, role, pin) {
  if (!name || !/^\d{4,8}$/.test(String(pin))) throw bad('PIN must be 4 to 8 digits');
  if (!rank[role]) throw bad('Unknown role');
  const salt = crypto.randomBytes(16).toString('hex');
  run(db, 'INSERT INTO users(name, role, salt, pin_hash) VALUES(?,?,?,?)', name, role, salt, hashPin(pin, salt));
}

function setPin(db, name, pin) {
  if (!/^\d{4,8}$/.test(String(pin))) throw bad('PIN must be 4 to 8 digits');
  const salt = crypto.randomBytes(16).toString('hex');
  run(db, 'UPDATE users SET salt = ?, pin_hash = ? WHERE name = ?', salt, hashPin(pin, salt), name);
}

// The kitchen (employee) screens need no PIN. Only the Admin has one. First run makes the Admin and returns the PIN so the console can show it once.
// An old install may still hold a "Dosa Master" login: it is switched off here and can no longer sign in.
const EMPLOYEE = Object.freeze({ id: 0, name: 'Employee', role: 'master' });
function seedUsers(db, env = process.env) {
  run(db, `UPDATE users SET active = 0 WHERE role = 'master'`);
  if (get(db, `SELECT id FROM users WHERE role = 'admin' LIMIT 1`)) return null;
  const made = { admin: env.ADMIN_PIN || String(crypto.randomInt(100000, 999999)) };
  createUser(db, 'Admin', 'admin', made.admin);
  return made;
}

const attempts = new Map();
function login(db, who, pin) {
  const name = String(who == null ? '' : who), key = name;
  const a = attempts.get(key) || { n: 0, until: 0 };
  if (Date.now() < a.until) throw new HttpError(429, 'Too many wrong PINs. Wait a minute and try again.');
  const u = get(db, `SELECT * FROM users WHERE name = ? AND active = 1 AND role = 'admin'`, name);
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPin(pin, u.salt)), Buffer.from(u.pin_hash));
  if (!ok) {
    a.n++; if (a.n >= 5) { a.until = Date.now() + 60000; a.n = 0; }
    attempts.set(key, a);
    audit(db, name, 'login_failed', 'user', name);
    throw new HttpError(401, 'Wrong name or PIN');
  }
  attempts.delete(key);
  const token = crypto.randomBytes(24).toString('hex');
  const user = { id: u.id, name: u.name, role: u.role };
  sessions.set(token, { user, expires: Date.now() + TTL });
  audit(db, u.name, 'login', 'user', u.id);
  return { token, user };
}

function userFrom(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const s = sessions.get(t);
  if (!s) return null;
  if (s.expires < Date.now()) { sessions.delete(t); return null; }
  return s.user;
}

// what an employee (the dosa master login) may do besides running the board; the admin switches these on or off
const DEFAULT_PERMS = { menu: false, tawas: false, tv: true };
const perms = db => ({ ...DEFAULT_PERMS, ...(getSetting(db, 'employee_perms', {}) || {}) });
function savePerms(db, body) {
  const cur = perms(db), out = {};
  for (const k of Object.keys(DEFAULT_PERMS)) out[k] = body[k] === undefined ? cur[k] : body[k] === true;
  setSetting(db, 'employee_perms', out); return out;
}
function changePin(db, pin) {
  const name = 'Admin';
  if (!get(db, 'SELECT id FROM users WHERE name = ?', name)) throw bad('Unknown user');
  setPin(db, name, pin);
  attempts.delete(name);
  for (const [t, s] of sessions) if (s.user.name === name) sessions.delete(t);   // anyone logged in with the old PIN has to sign in again
  audit(db, 'Admin', 'pin_changed', 'user', name);
}

// role 'master' = the kitchen screens: no login. 'perm:menu' = the admin, or the kitchen when the admin allowed that area. 'admin' = a signed-in admin.
function require_(req, role, db) {
  const u = userFrom(req), admin = u && u.role === 'admin' ? u : null;
  if (role === 'admin') { if (!admin) throw new HttpError(u ? 403 : 401, u ? 'Your role is not allowed to do this' : 'Please enter the admin PIN'); return admin; }
  if (admin) return admin;
  if (String(role).startsWith('perm:')) {
    if (db && perms(db)[role.slice(5)]) return EMPLOYEE;
    throw new HttpError(403, 'Contact Admin');
  }
  return EMPLOYEE;
}

const logout = req => { const h = req.headers.authorization || ''; sessions.delete(h.slice(7)); };
const listUsers = db => all(db, 'SELECT id, name, role, active FROM users');

module.exports = { EMPLOYEE, perms, savePerms, changePin, DEFAULT_PERMS, createUser, setPin, seedUsers, login, logout, userFrom, requireRole: require_, listUsers, sessions };
