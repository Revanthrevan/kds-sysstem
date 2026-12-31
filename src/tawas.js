const { all, get, run, bad } = require('./db');
const { audit } = require('./audit');

// capacity = what the tawa normally cooks at once; max_capacity = how far the kitchen may stretch it by hand
const list = db => all(db, 'SELECT * FROM tawas ORDER BY sort, id').map(t => ({ ...t, active: !!t.active, max_capacity: Math.max(t.capacity, t.max_capacity || t.capacity) }));

function save(db, actor, body, id) {
  const name = String(body.name || '').trim();
  const cap = Number(body.capacity);
  if (!name) throw bad('Tawa name is required');
  if (!Number.isInteger(cap) || cap < 1 || cap > 99) throw bad('Capacity must be a whole number from 1 to 99');
  const cur = id ? get(db, 'SELECT max_capacity FROM tawas WHERE id = ?', id) : null;
  let maxCap = cur ? cur.max_capacity : null;
  if (body.max_capacity !== undefined && body.max_capacity !== '' && body.max_capacity !== null) {
    maxCap = Number(body.max_capacity);
    if (!Number.isInteger(maxCap) || maxCap < cap || maxCap > 99) throw bad('The most it can stretch to must be a whole number, at least the normal capacity and at most 99');
  } else if (body.max_capacity === '' || body.max_capacity === null) maxCap = null;
  const active = body.active === false ? 0 : 1;
  const dup = get(db, 'SELECT id FROM tawas WHERE lower(name) = lower(?)', name);
  if (dup && dup.id !== id) throw bad('A tawa with this name already exists');
  if (id) {
    if (!get(db, 'SELECT id FROM tawas WHERE id = ?', id)) throw bad('Tawa not found');
    if (!active && get(db, `SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'open' AND oi.ready = 0 AND oi.tawa_id = ?`, id)) throw bad('Dosas are still cooking on this tawa. Mark them ready first.');
    run(db, 'UPDATE tawas SET name=?, capacity=?, max_capacity=?, active=?, sort=? WHERE id=?', name, cap, maxCap, active, Number(body.sort) || 0, id);
  } else {
    id = Number(run(db, 'INSERT INTO tawas(name, capacity, max_capacity, active, sort) VALUES(?,?,?,?,?)', name, cap, maxCap, active, Number(body.sort) || 0).lastInsertRowid);
  }
  audit(db, actor, 'tawa_save', 'tawa', id, { name, capacity: cap, max_capacity: maxCap, active: !!active });
  return list(db).find(t => t.id === id);
}

// the number of tawas is configuration; three is only the starting set
function seedDefaults(db) {
  if (get(db, 'SELECT id FROM tawas LIMIT 1')) return;
  ['Tawa 1', 'Tawa 2', 'Tawa 3'].forEach((n, i) => run(db, 'INSERT INTO tawas(name, capacity, active, sort) VALUES(?,?,?,?)', n, 4, 1, i));
}

module.exports = { list, save, seedDefaults };
