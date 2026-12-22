// Menu configuration stored in the database (nothing hard-coded): varieties, printer-text aliases, modifiers, tawa compatibility.
const { all, get, run, tx, bad } = require('./db');
const { audit } = require('./audit');

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const parse = r => r && ({ ...r, aliases: JSON.parse(r.aliases), modifiers: JSON.parse(r.modifiers), tawa_ids: JSON.parse(r.tawa_ids), settings: JSON.parse(r.settings), active: !!r.active, production: !!r.production });

const listMenu = db => all(db, 'SELECT * FROM menu_items ORDER BY display_name COLLATE NOCASE').map(parse);
const getMenuItem = (db, id) => parse(get(db, 'SELECT * FROM menu_items WHERE id = ?', id));

function cleanList(v, what) {
  if (v == null) return [];
  if (!Array.isArray(v)) throw bad(`${what} must be a list`);
  const out = [];
  for (const x of v) { const t = String(x).trim(); if (t && !out.some(o => norm(o) === norm(t))) out.push(t.slice(0, 80)); }
  return out;
}

function validateItem(db, body) {
  const name = String(body.name || '').trim();
  if (!name) throw bad('Variety name is required');
  if (name.length > 80) throw bad('Variety name is too long');
  const display = String(body.display_name || name).trim().slice(0, 80);
  const tawaIds = [...new Set((body.tawa_ids || []).map(Number))];
  for (const t of tawaIds) if (!get(db, 'SELECT id FROM tawas WHERE id = ?', t)) throw bad(`Unknown tawa ${t}`);
  const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
  const s = {};
  if (settings.max_per_batch != null && settings.max_per_batch !== '') {
    const n = Number(settings.max_per_batch);
    if (!Number.isInteger(n) || n < 1 || n > 99) throw bad('Max per batch must be a whole number from 1 to 99');
    s.max_per_batch = n;
  }
  if (settings.pieces != null && settings.pieces !== '') {
    const n = Number(settings.pieces);
    if (!Number.isInteger(n) || n < 1 || n > 20) throw bad('Dosas per order must be a whole number from 1 to 20');
    if (n > 1) s.pieces = n;
  }
  if (settings.prep_minutes != null && settings.prep_minutes !== '') {
    const n = Number(settings.prep_minutes);
    if (!(n > 0 && n <= 120)) throw bad('Cooking time must be between 1 and 120 minutes');
    s.prep_minutes = n;
  }
  return { name, display, aliases: cleanList(body.aliases, 'Aliases'), modifiers: cleanList(body.modifiers, 'Modifiers'), tawaIds, settings: s,
    active: body.active === false ? 0 : 1, production: body.production === false ? 0 : 1 };
}

function saveMenuItem(db, actor, body, id) {
  const v = validateItem(db, body);
  return tx(db, () => {
    const dup = get(db, 'SELECT id FROM menu_items WHERE lower(name) = lower(?)', v.name);
    if (dup && dup.id !== id) throw bad('A variety with this name already exists');
    const now = Date.now();
    let rid = id;
    if (id) {
      if (!get(db, 'SELECT id FROM menu_items WHERE id = ?', id)) throw bad('Variety not found');
      run(db, `UPDATE menu_items SET name=?, display_name=?, aliases=?, active=?, production=?, modifiers=?, tawa_ids=?, settings=?, updated_at=? WHERE id=?`,
        v.name, v.display, JSON.stringify(v.aliases), v.active, v.production, JSON.stringify(v.modifiers), JSON.stringify(v.tawaIds), JSON.stringify(v.settings), now, id);
    } else {
      rid = Number(run(db, `INSERT INTO menu_items(name, display_name, aliases, active, production, modifiers, tawa_ids, settings, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        v.name, v.display, JSON.stringify(v.aliases), v.active, v.production, JSON.stringify(v.modifiers), JSON.stringify(v.tawaIds), JSON.stringify(v.settings), now, now).lastInsertRowid);
    }
    audit(db, actor, id ? 'menu_update' : 'menu_create', 'menu_item', rid, { name: v.name });
    remapOpenItems(db);
    return getMenuItem(db, rid);
  });
}

// text -> menu item id, active varieties only (name, display name and printer aliases)
function matcher(db) {
  const m = new Map();
  for (const it of listMenu(db)) {
    if (!it.active) continue;
    for (const t of [it.name, it.display_name, ...it.aliases]) m.set(norm(t), it.id);
  }
  // exact name first; then without the "(variant)" and without a trailing "Dosa", so "Butter Masala Dosa (Classic)" finds the menu item "Butter Masala"
  return raw => {
    const s = String(raw || ''), noVar = s.replace(/\s*\([^)]*\)\s*$/, '');
    for (const t of [s, noVar, noVar.replace(/\s+dos[ae]$/i, '')]) { const id = m.get(norm(t)); if (id) return id; }
    return null;
  };
}

// after the menu changes, unmapped items on open orders may now match
function remapOpenItems(db) {
  const find = matcher(db);
  const rows = all(db, `SELECT oi.id, oi.raw_name FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'open' AND oi.menu_item_id IS NULL`);
  for (const r of rows) { const id = find(r.raw_name); if (id) run(db, 'UPDATE order_items SET menu_item_id = ? WHERE id = ?', id, r.id); }
}

// Splits a free-text note into configured modifiers and other preparation notes.
function splitNote(note, supported) {
  const parts = String(note || '').split(/\s*[,;+\n]\s*|\s+\/\s+/).map(s => s.trim()).filter(Boolean);
  const set = new Set((supported || []).map(norm));
  const modifiers = [], notes = [];
  for (const p of parts) (set.has(norm(p)) ? modifiers : notes).push(p);
  return { modifiers, notes };
}

module.exports = { listMenu, getMenuItem, saveMenuItem, matcher, remapOpenItems, splitNote, norm };
