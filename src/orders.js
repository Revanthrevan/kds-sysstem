// Orders read from Petpooja KOTs. Stored in the database so they survive a restart.
const { all, get, run, tx, bad } = require('./db');
const { matcher } = require('./menu');
const { printedAt } = require('./kot');

function ingest(db, parsed) {
  return tx(db, () => {
    const find = matcher(db), now = Date.now();
    const oid = Number(run(db, `INSERT INTO orders(kot_no, token, customer, table_no, order_type, received_at, image, unreadable, source_lines, raw, external_id, arrived_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      parsed.kotNo, parsed.token, parsed.customer, parsed.table, parsed.type, parsed.externalId ? now : printedAt(parsed.lines, now), parsed.image || null, parsed.unreadable ? 1 : 0, JSON.stringify(parsed.lines || []), parsed.raw || null, parsed.externalId || null, now).lastInsertRowid);
    for (const it of parsed.items || []) {
      // "Khali Dosa (2pc)" is one order but two dosas on the tawa: the kitchen counts dosas, so the quantity is multiplied by the pieces of that variety
      const mid = find(it.name), mi = mid ? get(db, 'SELECT settings FROM menu_items WHERE id = ?', mid) : null, pcs = mi && mi.settings ? (JSON.parse(mi.settings).pieces || 1) : 1;
      run(db, 'INSERT INTO order_items(order_id, raw_name, menu_item_id, qty, note) VALUES(?,?,?,?,?)', oid, it.name, mid, Math.max(1, it.qty | 0) * pcs, it.note || '');
    }
    return shape(db, oid);
  });
}

// tawas that may cook a dosa: the ones chosen in the menu, or any active one (also when the chosen ones are all switched off, so an order never gets stuck)
function allowedTawas(active, tawaIds) {
  const own = tawaIds ? JSON.parse(tawaIds).filter(id => active.includes(id)) : [];
  return own.length ? own : active;
}
const activeTawas = db => all(db, 'SELECT id FROM tawas WHERE active = 1 ORDER BY sort, id').map(t => t.id);

// the shape the kitchen screen draws (same fields as the first version of the bridge)
function shape(db, id) {
  const o = get(db, 'SELECT * FROM orders WHERE id = ?', id);
  if (!o) return null;
  const active = activeTawas(db);
  const items = all(db, `SELECT oi.id, oi.qty, oi.raw_name AS name, oi.note, oi.ready, oi.menu_item_id AS menuItemId, m.production AS production, oi.tawa_id AS tawa, oi.tawa_at AS tawaAt, oi.sent_at AS sent, m.display_name AS variety, m.tawa_ids
    FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ? ORDER BY oi.id`, id)
    .map(({ tawa_ids, ...i }) => ({ ...i, tawas: allowedTawas(active, tawa_ids), ready: !!i.ready, sent: !!i.sent, production: i.production == null ? null : !!i.production }));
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
  run(db, 'UPDATE order_items SET ready = ?, sent_at = CASE WHEN ? THEN sent_at END WHERE id = ?', ready ? 1 : 0, ready ? 1 : 0, rows[index].id);   // not ready after all: not handed out either
  syncReadyAt(db, orderId);
  return true;
}

// READY on one dosa. Items no tawa makes (coffee) turn ready with the order's last dosa. Returns the positions that changed, or null.
function readyItem(db, orderId, index) {
  return tx(db, () => {
    if (!setItemReady(db, orderId, index, true)) return null;
    const rows = all(db, 'SELECT oi.ready, m.production FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ? ORDER BY oi.id', orderId);
    const rest = rows.map((r, i) => (r.ready ? -1 : i)).filter(i => i >= 0);
    if (rows[index].production === 0 || !rest.every(i => rows[i].production === 0)) return [index];
    for (const i of rest) setItemReady(db, orderId, i, true);
    return [index, ...rest];
  });
}

// Put dosas of an order on a tawa, or back to New (tawaId null). Works at any time, also while the tawa is already cooking (dosas made extra).
function moveItems(db, orderId, indexes, tawaId) {
  return tx(db, () => {
    if (!isOpen(db, orderId)) throw bad('That order is not open any more');
    const rows = all(db, 'SELECT oi.id, oi.ready, oi.raw_name, m.tawa_ids, m.production FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ? ORDER BY oi.id', orderId);
    const active = activeTawas(db);
    if (!Array.isArray(indexes) || !indexes.length || indexes.some(i => !Number.isInteger(i) || !rows[i])) throw bad('Choose the dosas to move');
    if (tawaId !== null && !active.includes(tawaId)) throw bad('That tawa is switched off');
    for (const i of indexes) {
      const r = rows[i];
      if (r.ready) throw bad(`${r.raw_name} is already ready`);
      if (tawaId !== null && (r.production === 0 || !allowedTawas(active, r.tawa_ids).includes(tawaId))) throw bad(`${r.raw_name} is not made on that tawa`);
      run(db, 'UPDATE order_items SET tawa_id = ?, tawa_at = ? WHERE id = ?', tawaId, tawaId === null ? null : Date.now(), r.id);
    }
    if (tawaId !== null) hold(db, orderId, false);          // it is being cooked, so the customer is not waiting any more
    return shape(db, orderId);
  });
}
// Hand out the ready part of an order while the rest is still cooking (on = false takes it back). The order stays open until the rest goes too.
function sendItems(db, orderId, indexes, on) {
  return tx(db, () => {
    if (!isOpen(db, orderId)) throw bad('That order is not open any more');
    const rows = all(db, 'SELECT id, ready, raw_name FROM order_items WHERE order_id = ? ORDER BY id', orderId);
    if (!Array.isArray(indexes) || !indexes.length || indexes.some(i => !Number.isInteger(i) || !rows[i])) throw bad('Choose the dosas to dispatch');
    for (const i of indexes) {
      if (on && !rows[i].ready) throw bad(`${rows[i].raw_name} is not ready yet`);
      run(db, 'UPDATE order_items SET sent_at = ? WHERE id = ?', on ? Date.now() : null, rows[i].id);
    }
    return shape(db, orderId);
  });
}
const isOpen = (db, id) => !!get(db, `SELECT id FROM orders WHERE id = ? AND status = 'open'`, id);
const clearTawa = (db, id) => run(db, 'UPDATE order_items SET tawa_id = NULL, tawa_at = NULL WHERE order_id = ? AND ready = 0', id);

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
  clearTawa(db, id);
  return run(db, `UPDATE orders SET status = 'cancelled', done_at = ?, ready_at = NULL, held = 0 WHERE id = ? AND status = 'open'`, Date.now(), id).changes > 0;
}
const hold = (db, id, on) => { if (on) clearTawa(db, id); return run(db, `UPDATE orders SET held = ? WHERE id = ? AND status = 'open'`, on ? 1 : 0, id).changes > 0; };

// recently dispatched or cancelled orders, newest first, so one can be brought back
function recent(db, now = Date.now(), hours = 3, limit = 30) {
  return all(db, `SELECT id FROM orders WHERE status IN ('done', 'cancelled') AND done_at > ? ORDER BY done_at DESC LIMIT ?`, now - hours * 3600000, limit).map(r => shape(db, r.id));
}

function recall(db, id, now = Date.now()) {
  if (run(db, `UPDATE orders SET status = 'open', done_at = NULL, ready_at = NULL, held = 0 WHERE id = ? AND status IN ('done', 'cancelled')`, id).changes === 0) return null;
  syncReadyAt(db, id, now);
  return shape(db, id);
}

// orders nobody finished for hours: they were served long ago. They leave the board and count as done at their own time, so the waiting times stay right.
// open orders saved by a version that took the arrival for the order time
const fixTimes = db => tx(db, () => { for (const o of all(db, "SELECT id, received_at, source_lines FROM orders WHERE status = 'open' AND arrived_at IS NULL AND external_id IS NULL"))
  run(db, 'UPDATE orders SET received_at = ?, arrived_at = ? WHERE id = ?', printedAt(JSON.parse(o.source_lines), o.received_at), o.received_at, o.id); });

// Orders nobody finished on the board leave it by themselves after `minutes` (0 = never). One the customer asked for later stays, and so does one
// that arrived less than half an hour ago: a PC with a wrong clock must never hide a new order.
const clearForgotten = (db, now, minutes) => minutes > 0 ? run(db, `UPDATE orders SET status = 'done', done_at = COALESCE(ready_at, received_at)
  WHERE status = 'open' AND held = 0 AND received_at < ? AND COALESCE(arrived_at, received_at) < ?`, now - minutes * 60000, now - 30 * 60000).changes : 0;

const countOld = (db, before) => get(db, `SELECT COUNT(*) AS n FROM orders WHERE status = 'open' AND received_at < ?`, before).n;
const clearOld = (db, before) => run(db, `UPDATE orders SET status = 'done', done_at = COALESCE(ready_at, received_at) WHERE status = 'open' AND received_at < ?`, before).changes;

// READY orders nobody dispatched within `minutes` (0 = automatic dispatch is off)
function dueForDispatch(db, now, minutes) {
  if (!(minutes > 0)) return [];
  return all(db, `SELECT id FROM orders WHERE status = 'open' AND ready_at IS NOT NULL AND ready_at <= ?`, now - minutes * 60000).map(r => r.id);
}

// dosas on open orders that the menu does not know
const unmapped = db => all(db, `SELECT oi.raw_name, SUM(oi.qty) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
  WHERE o.status = 'open' AND oi.ready = 0 AND oi.menu_item_id IS NULL GROUP BY oi.raw_name ORDER BY MIN(oi.id)`);

module.exports = { allowedTawas, isOpen, byExternal, ingest, shape, openOrders, setItemReady, readyItem, moveItems, sendItems, markAllReady, markDone, cancel, hold, recent, recall, dueForDispatch, unmapped, countOld, clearOld, fixTimes, clearForgotten };
