// Orders read from Petpooja KOTs. Stored in the database so they survive a restart.
const { all, get, run, tx, bad } = require('./db');
const { matcher } = require('./menu');

function ingest(db, parsed) {
  return tx(db, () => {
    const find = matcher(db);
    const oid = Number(run(db, `INSERT INTO orders(kot_no, token, customer, table_no, order_type, received_at, image, unreadable, source_lines, raw, external_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      parsed.kotNo, parsed.token, parsed.customer, parsed.table, parsed.type, Date.now(), parsed.image || null, parsed.unreadable ? 1 : 0, JSON.stringify(parsed.lines || []), parsed.raw || null, parsed.externalId || null).lastInsertRowid);
    for (const it of parsed.items || []) {
      // "Khali Dosa (2pc)" is one order but two dosas on the tawa: the kitchen counts dosas, so the quantity is multiplied by the pieces of that variety
      const mid = find(it.name), mi = mid ? get(db, 'SELECT settings FROM menu_items WHERE id = ?', mid) : null, pcs = mi && mi.settings ? (JSON.parse(mi.settings).pieces || 1) : 1;
      run(db, 'INSERT INTO order_items(order_id, raw_name, menu_item_id, qty, note) VALUES(?,?,?,?,?)', oid, it.name, mid, Math.max(1, it.qty | 0) * pcs, it.note || '');
    }
    return shape(db, oid);
  });
}

// the shape the kitchen screen draws (same fields as the first version of the bridge)
function shape(db, id) {
  const o = get(db, 'SELECT * FROM orders WHERE id = ?', id);
  if (!o) return null;
  const items = all(db, `SELECT oi.id, oi.qty, oi.raw_name AS name, oi.note, oi.ready, oi.menu_item_id AS menuItemId, m.production AS production
    FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ? ORDER BY oi.id`, id)
    .map(i => ({ ...i, ready: !!i.ready, production: i.production == null ? null : !!i.production }));
  return { id: o.id, receivedAt: o.received_at, kotNo: o.kot_no, token: o.token, customer: o.customer, table: o.table_no, type: o.order_type,
    items, lines: JSON.parse(o.source_lines), image: o.image, unreadable: !!o.unreadable, done: o.status !== 'open', cancelled: o.status === 'cancelled', held: !!o.held, readyAt: o.ready_at || null, doneAt: o.done_at || null };
}

const byExternal = (db, ext) => get(db, 'SELECT id, status FROM orders WHERE external_id = ?', ext);

const openOrders = db => all(db, `SELECT id FROM orders WHERE status = 'open' ORDER BY id`).map(r => shape(db, r.id));

// an order is READY the moment its last item switch goes on; it stays on the board until it is dispatched
function syncReadyAt(db, orderId, now = Date.now()) {
  const r = get(db, 'SELECT COUNT(*) AS n, COALESCE(SUM(ready), 0) AS r FROM order_items WHERE order_id = ?', orderId);
  const cur = get(db, 'SELECT ready_at FROM orders WHERE id = ?', orderId);
  const all = r.n > 0 && r.r === r.n;
  if (all && !cur.ready_at) run(db, 'UPDATE orders SET ready_at = ? WHERE id = ?', now, orderId);
  else if (!all && cur.ready_at) run(db, 'UPDATE orders SET ready_at = NULL WHERE id = ?', orderId);
}

function setItemReady(db, orderId, index, ready) {
  const o = get(db, `SELECT id FROM orders WHERE id = ? AND status = 'open'`, orderId);
  const rows = all(db, 'SELECT id FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  if (!o || !rows[index]) return false;
  run(db, 'UPDATE order_items SET ready = ? WHERE id = ?', ready ? 1 : 0, rows[index].id);
  syncReadyAt(db, orderId);
  return true;
}

// every switch on at once; returns the positions that changed, or null if the order is not open
function markAllReady(db, orderId) {
  if (!get(db, `SELECT id FROM orders WHERE id = ? AND status = 'open'`, orderId)) return null;
  const rows = all(db, 'SELECT id, ready FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  const changed = [];
  rows.forEach((r, i) => { if (!r.ready) changed.push(i); });
  run(db, 'UPDATE order_items SET ready = 1 WHERE order_id = ?', orderId);
  syncReadyAt(db, orderId);
  return changed;
}

// dispatch: the order leaves the board and the TV
function markDone(db, id) {
  return run(db, `UPDATE orders SET status = 'done', done_at = ? WHERE id = ? AND status = 'open'`, Date.now(), id).changes > 0;
}

// the customer cancelled: the order leaves the board and the TV, and can be recalled from Past orders like a dispatched one
function cancel(db, id) {
  return run(db, `UPDATE orders SET status = 'cancelled', done_at = ?, ready_at = NULL, held = 0 WHERE id = ? AND status = 'open'`, Date.now(), id).changes > 0;
}
const hold = (db, id, on) => run(db, `UPDATE orders SET held = ? WHERE id = ? AND status = 'open'`, on ? 1 : 0, id).changes > 0;

// recently dispatched or cancelled orders, newest first, so one can be brought back
function recent(db, now = Date.now(), hours = 3, limit = 30) {
  return all(db, `SELECT id FROM orders WHERE status IN ('done', 'cancelled') AND done_at > ? ORDER BY done_at DESC LIMIT ?`, now - hours * 3600000, limit).map(r => shape(db, r.id));
}

function recall(db, id, now = Date.now()) {
  if (run(db, `UPDATE orders SET status = 'open', done_at = NULL, ready_at = NULL, held = 0 WHERE id = ? AND status IN ('done', 'cancelled')`, id).changes === 0) return null;
  syncReadyAt(db, id, now);
  return shape(db, id);
}

// READY orders nobody dispatched within `minutes` (0 = automatic dispatch is off)
function dueForDispatch(db, now, minutes) {
  if (!(minutes > 0)) return [];
  return all(db, `SELECT id FROM orders WHERE status = 'open' AND ready_at IS NOT NULL AND ready_at <= ?`, now - minutes * 60000).map(r => r.id);
}

// dosa quantities still waiting for a batch, per order item (a dosa already marked ready needs no cooking)
function pendingItems(db) {
  return all(db, `
    SELECT oi.id AS order_item_id, oi.order_id, oi.raw_name, oi.note, oi.menu_item_id, oi.qty,
           oi.qty - COALESCE((SELECT SUM(a.qty) FROM batch_allocations a JOIN batches b ON b.id = a.batch_id
                              WHERE a.order_item_id = oi.id AND b.status != 'CANCELLED'), 0) AS remaining,
           o.token, o.kot_no, o.customer, o.received_at, o.held, m.display_name AS variety, m.production, m.tawa_ids, m.settings
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    LEFT JOIN menu_items m ON m.id = oi.menu_item_id
    WHERE o.status = 'open' AND oi.ready = 0
    ORDER BY o.received_at, oi.id`)
    .filter(r => r.remaining > 0)
    .map(r => ({ ...r, tawa_ids: r.tawa_ids ? JSON.parse(r.tawa_ids) : [], settings: r.settings ? JSON.parse(r.settings) : {} }));
}

module.exports = { byExternal, ingest, shape, openOrders, setItemReady, markAllReady, markDone, cancel, hold, recent, recall, dueForDispatch, pendingItems };
