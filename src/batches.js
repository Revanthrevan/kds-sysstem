// Slip records: what was on a tawa when a production slip was printed. Orders move over the board's columns by themselves (src/orders.js);
// nothing here changes them. Rows made by versions before 1.2.0 are kept for the print history.
const { all, get, run, tx, bad } = require('./db');
const { audit } = require('./audit');
const tawasSvc = require('./tawas');

const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function shapeBatch(db, b) {
  const allocs = all(db, `SELECT a.id, a.order_item_id, a.menu_item_id, a.variety_name, a.qty, oi.note, o.token, o.kot_no, o.customer, o.id AS order_id
    FROM batch_allocations a JOIN order_items oi ON oi.id = a.order_item_id JOIN orders o ON o.id = oi.order_id
    WHERE a.batch_id = ? ORDER BY a.id`, b.id);
  return { ...b, allocations: allocs, total: allocs.reduce((s, a) => s + a.qty, 0) };
}

function listBatches(db, { includeFinished = false } = {}) {
  const rows = includeFinished
    ? all(db, 'SELECT * FROM batches ORDER BY id DESC LIMIT 200')
    : all(db, `SELECT * FROM batches WHERE status IN ('PLANNED','CONFIRMED','STARTED') OR (status = 'COMPLETED' AND completed_at > ?) ORDER BY id`, Date.now() - 3600 * 1000);
  return rows.map(b => shapeBatch(db, b));
}
const getBatch = (db, id) => { const b = get(db, 'SELECT * FROM batches WHERE id = ?', id); return b && shapeBatch(db, b); };

function nextNumber(db, day) {
  const r = get(db, 'SELECT MAX(seq) AS m FROM batches WHERE day = ?', day);
  const seq = (r && r.m ? r.m : 0) + 1;
  return { seq, number: 'B-' + String(seq).padStart(3, '0') };
}

// A record of what is on a tawa now, so a production slip can be printed from it. The same dosas give the same record, so a second print is a reprint.
function slipBatch(db, actor, tawaId) {
  return tx(db, () => {
    const tawa = tawasSvc.list(db).find(t => t.id === Number(tawaId));
    if (!tawa) throw bad('Tawa not found');
    const rows = all(db, `SELECT oi.id, oi.menu_item_id, oi.qty, COALESCE(m.display_name, oi.raw_name) AS name FROM order_items oi JOIN orders o ON o.id = oi.order_id
      LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE o.status = 'open' AND oi.ready = 0 AND oi.tawa_id = ? ORDER BY oi.tawa_at, oi.id`, tawa.id);
    if (!rows.length) throw bad(`Nothing is on ${tawa.name}`);
    const last = get(db, `SELECT id FROM batches WHERE tawa_id = ? AND created_by = 'slip' ORDER BY id DESC LIMIT 1`, tawa.id), key = r => r.map(x => `${x.i}:${x.q}`).join();
    if (last && key(all(db, 'SELECT order_item_id AS i, qty AS q FROM batch_allocations WHERE batch_id = ? ORDER BY id', last.id)) === key(rows.map(r => ({ i: r.id, q: r.qty })))) return getBatch(db, last.id);
    const day = dayKey(), n = nextNumber(db, day), now = Date.now();
    const id = Number(run(db, `INSERT INTO batches(day, seq, number, tawa_id, tawa_name, status, created_at, started_at, completed_at, created_by) VALUES(?,?,?,?,?, 'COMPLETED', ?, ?, ?, 'slip')`, day, n.seq, n.number, tawa.id, tawa.name, now, now, now).lastInsertRowid);
    for (const r of rows) run(db, 'INSERT INTO batch_allocations(batch_id, order_item_id, menu_item_id, variety_name, qty) VALUES(?,?,?,?,?)', id, r.id, r.menu_item_id, r.name, r.qty);
    audit(db, actor, 'slip_record', 'batch', id, { number: n.number, tawa: tawa.name });
    return getBatch(db, id);
  });
}

module.exports = { slipBatch, listBatches, getBatch, dayKey };
