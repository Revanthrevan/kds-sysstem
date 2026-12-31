// Production batches: which dosas go on which tawa together. Printing never changes any of this.
const { all, get, run, tx, bad, getSetting, setSetting } = require('./db');
const { audit } = require('./audit');
const { pendingItems, setItemReady, markAllReady, cancel: cancelOrder, hold: holdOrder } = require('./orders');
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

const producible = p => p.menu_item_id && p.production;
const tawaOk = (p, tawa) => !p.tawa_ids.length || p.tawa_ids.includes(tawa.id);
const maxPer = p => p.settings && p.settings.max_per_batch ? p.settings.max_per_batch : Infinity;

// Suggest batches from the quantities still waiting. First come, first served; fill each tawa up to its capacity.
function suggest(db) {
  const tawas = tawasSvc.list(db).filter(t => t.active);
  const busy = new Set(all(db, `SELECT tawa_id FROM batches WHERE status = 'STARTED'`).map(r => r.tawa_id));
  const queue = pendingItems(db).filter(producible).map(p => ({ ...p, left: p.remaining }));
  const drafts = [];
  for (let guard = 0; guard < 500; guard++) {
    let progress = false;
    for (const t of tawas) {
      let room = t.capacity;
      const perVariety = new Map();
      const allocations = [];
      for (const p of queue) {
        if (room <= 0) break;
        if (p.left <= 0 || !tawaOk(p, t)) continue;
        const used = perVariety.get(p.menu_item_id) || 0;
        const take = Math.min(p.left, room, maxPer(p) - used);
        if (take <= 0) continue;
        allocations.push({ order_item_id: p.order_item_id, menu_item_id: p.menu_item_id, variety_name: p.variety, qty: take, token: p.token, kot_no: p.kot_no });
        perVariety.set(p.menu_item_id, used + take);
        p.left -= take; room -= take;
      }
      if (allocations.length) { drafts.push({ tawa_id: t.id, tawa_name: t.name, capacity: t.capacity, tawa_busy: busy.has(t.id), allocations, total: t.capacity - room }); progress = true; }
    }
    if (!progress) break;
  }
  return drafts;
}

function checkAllocations(db, tawa, allocations, ignoreBatchId) {
  if (!Array.isArray(allocations) || !allocations.length) throw bad('Add at least one dosa to the batch');
  const pend = new Map(pendingItems(db).map(p => [p.order_item_id, p]));
  if (ignoreBatchId) {   // when editing, this batch's own quantities are available again
    for (const a of all(db, 'SELECT order_item_id, qty FROM batch_allocations WHERE batch_id = ?', ignoreBatchId)) {
      const p = pend.get(a.order_item_id);
      if (p) p.remaining += a.qty;
      else {
        const r = get(db, `SELECT oi.id AS order_item_id, oi.qty, oi.menu_item_id, oi.qty AS remaining, m.display_name AS variety, m.production, m.tawa_ids, m.settings
          FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.id = ?`, a.order_item_id);
        if (r) pend.set(a.order_item_id, { ...r, remaining: a.qty, tawa_ids: r.tawa_ids ? JSON.parse(r.tawa_ids) : [], settings: r.settings ? JSON.parse(r.settings) : {} });
      }
    }
  }
  const out = [], perItem = new Map(), perVariety = new Map();
  for (const a of allocations) {
    const qty = Number(a.qty);
    if (!Number.isInteger(qty) || qty < 1) throw bad('Quantities must be whole numbers of 1 or more');
    const p = pend.get(Number(a.order_item_id));
    if (!p) throw bad('One of the dosas is not waiting for a batch (already allocated or order closed)');
    if (!producible(p)) throw bad(`"${p.raw_name || p.variety}" is not a tawa item in the menu`);
    if (!tawaOk(p, tawa)) throw bad(`${p.variety} cannot be cooked on ${tawa.name}`);
    const used = (perItem.get(p.order_item_id) || 0) + qty;
    if (used > p.remaining) throw bad(`Only ${p.remaining} of ${p.variety} still waiting for that order`);
    perItem.set(p.order_item_id, used);
    const v = (perVariety.get(p.menu_item_id) || 0) + qty;
    if (v > maxPer(p)) throw bad(`${p.variety}: at most ${maxPer(p)} per batch`);
    perVariety.set(p.menu_item_id, v);
    out.push({ order_item_id: p.order_item_id, menu_item_id: p.menu_item_id, variety_name: p.variety, qty });
  }
  const total = out.reduce((s, a) => s + a.qty, 0);
  if (total > tawa.max_capacity) throw bad(tawa.max_capacity === tawa.capacity ? `${tawa.name} can cook ${tawa.capacity} at a time, this batch has ${total}`
    : `${tawa.name} can take at most ${tawa.max_capacity} (${tawa.capacity} normally), this batch has ${total}`);
  return out;
}

function nextNumber(db, day) {
  const r = get(db, 'SELECT MAX(seq) AS m FROM batches WHERE day = ?', day);
  const seq = (r && r.m ? r.m : 0) + 1;
  return { seq, number: 'B-' + String(seq).padStart(3, '0') };
}

function createBatch(db, actor, body) {
  return tx(db, () => {
    const tawa = tawasSvc.list(db).find(t => t.id === Number(body.tawa_id) && t.active);
    if (!tawa) throw bad('Choose an active tawa');
    const allocs = checkAllocations(db, tawa, body.allocations);
    const day = dayKey(), n = nextNumber(db, day);
    const id = Number(run(db, `INSERT INTO batches(day, seq, number, tawa_id, tawa_name, status, created_at, created_by) VALUES(?,?,?,?,?, 'PLANNED', ?, ?)`,
      day, n.seq, n.number, tawa.id, tawa.name, Date.now(), actor).lastInsertRowid);
    for (const a of allocs) run(db, 'INSERT INTO batch_allocations(batch_id, order_item_id, menu_item_id, variety_name, qty) VALUES(?,?,?,?,?)', id, a.order_item_id, a.menu_item_id, a.variety_name, a.qty);
    audit(db, actor, 'batch_create', 'batch', id, { number: n.number, tawa: tawa.name, portions: allocs.reduce((s, a) => s + a.qty, 0) });
    return getBatch(db, id);
  });
}

function updateBatch(db, actor, id, body) {
  return tx(db, () => {
    const b = get(db, 'SELECT * FROM batches WHERE id = ?', id);
    if (!b) throw bad('Batch not found');
    if (b.status !== 'PLANNED') throw bad('Only a planned batch can be edited');
    const tawa = tawasSvc.list(db).find(t => t.id === Number(body.tawa_id ?? b.tawa_id) && t.active);
    if (!tawa) throw bad('Choose an active tawa');
    const allocs = checkAllocations(db, tawa, body.allocations, id);
    run(db, 'DELETE FROM batch_allocations WHERE batch_id = ?', id);
    for (const a of allocs) run(db, 'INSERT INTO batch_allocations(batch_id, order_item_id, menu_item_id, variety_name, qty) VALUES(?,?,?,?,?)', id, a.order_item_id, a.menu_item_id, a.variety_name, a.qty);
    run(db, 'UPDATE batches SET tawa_id = ?, tawa_name = ? WHERE id = ?', tawa.id, tawa.name, id);
    audit(db, actor, 'batch_edit', 'batch', id, { tawa: tawa.name, portions: allocs.reduce((s, a) => s + a.qty, 0) });
    return getBatch(db, id);
  });
}

const FLOW = {
  confirm:  { from: ['PLANNED'], to: 'CONFIRMED', col: 'confirmed_at' },
  start:    { from: ['CONFIRMED'], to: 'STARTED', col: 'started_at' },
  complete: { from: ['STARTED'], to: 'COMPLETED', col: 'completed_at' },
  cancel:   { from: ['PLANNED', 'CONFIRMED'], to: 'CANCELLED', col: null },
};

// Only these actions change a batch's status. The print service never calls this.
function doTransition(db, actor, id, action) {
  const f = FLOW[action];
  if (!f) throw bad('Unknown action');
  const b = get(db, 'SELECT * FROM batches WHERE id = ?', id);
  if (!b) throw bad('Batch not found');
  if (!f.from.includes(b.status)) throw bad(`A ${b.status.toLowerCase()} batch cannot be ${action === 'complete' ? 'completed' : action === 'cancel' ? 'cancelled' : action + 'ed'}`);
  if (action === 'confirm' && !b.tawa_id) throw bad('Choose a tawa first');
  if (action === 'start' && get(db, `SELECT id FROM batches WHERE tawa_id = ? AND status = 'STARTED'`, b.tawa_id)) throw bad(`${b.tawa_name} already has a running batch`);
  const now = Date.now();
  if (f.col) run(db, `UPDATE batches SET status = ?, ${f.col} = ? WHERE id = ?`, f.to, now, id);
  else run(db, 'UPDATE batches SET status = ? WHERE id = ?', f.to, id);
  audit(db, actor, 'batch_' + action, 'batch', id, { number: b.number });
  return getBatch(db, id);
}
function transition(db, actor, id, action) { return tx(db, () => doTransition(db, actor, id, action)); }

// ---- the batch flow ----
// Orders collect in open batches that belong to no tawa yet. A batch fills to the normal size, can stretch to the maximum, and anything
// that does not fit goes into the next batch. When the cook presses Start preparing they choose the tawa (1, 2, 3...) and the batch locks.
const DEFAULT_LIMITS = { normal: 12, max: 15 };
function limits(db) {
  const l = getSetting(db, 'batch_limits', null) || {};
  const normal = Number.isInteger(l.normal) && l.normal > 0 ? l.normal : DEFAULT_LIMITS.normal;
  const max = Number.isInteger(l.max) && l.max >= normal ? l.max : Math.max(normal, DEFAULT_LIMITS.max);
  return { normal, max };
}
function saveLimits(db, actor, body) {
  const cur = limits(db);
  const normal = body.normal === undefined ? cur.normal : Number(body.normal), max = body.max === undefined ? cur.max : Number(body.max);
  if (!Number.isInteger(normal) || normal < 1 || normal > 99) throw bad('A normal batch must be a whole number from 1 to 99');
  if (!Number.isInteger(max) || max < normal || max > 99) throw bad('The most a batch can stretch to must be at least the normal size (and at most 99)');
  setSetting(db, 'batch_limits', { normal, max });
  audit(db, actor, 'settings_update', 'settings', 'batch_limits', { normal, max });
  return { normal, max };
}

const autoOn = db => getSetting(db, 'auto_assign', true) !== false;
const collecting = db => all(db, `SELECT * FROM batches WHERE status = 'PLANNED' AND tawa_id IS NULL ORDER BY id`);
const batchTotal = (db, batchId) => (get(db, 'SELECT COALESCE(SUM(qty),0) AS n FROM batch_allocations WHERE batch_id = ?', batchId) || { n: 0 }).n;
const varietyIn = (db, batchId, menuItemId) => (get(db, 'SELECT COALESCE(SUM(qty),0) AS n FROM batch_allocations WHERE batch_id = ? AND menu_item_id = ?', batchId, menuItemId) || { n: 0 }).n;

function openBatch(db, actor) {
  const day = dayKey(), n = nextNumber(db, day);
  const id = Number(run(db, `INSERT INTO batches(day, seq, number, tawa_id, tawa_name, status, created_at, created_by) VALUES(?,?,?,NULL,'', 'PLANNED', ?, ?)`, day, n.seq, n.number, Date.now(), actor).lastInsertRowid);
  return get(db, 'SELECT * FROM batches WHERE id = ?', id);
}
function putInBatch(db, batch, p, qty) {
  const ex = get(db, 'SELECT id FROM batch_allocations WHERE batch_id = ? AND order_item_id = ?', batch.id, p.order_item_id);
  if (ex) run(db, 'UPDATE batch_allocations SET qty = qty + ? WHERE id = ?', qty, ex.id);
  else run(db, 'INSERT INTO batch_allocations(batch_id, order_item_id, menu_item_id, variety_name, qty) VALUES(?,?,?,?,?)', batch.id, p.order_item_id, p.menu_item_id, p.variety, qty);
}
// can all of an order's waiting dosas go into this batch without passing the maximum (or a per-batch cap of one variety)?
function fits(db, batch, items, max) {
  if (batchTotal(db, batch.id) + items.reduce((s, p) => s + p.remaining, 0) > max) return false;
  const add = new Map();
  for (const p of items) add.set(p.menu_item_id, (add.get(p.menu_item_id) || 0) + p.remaining);
  return items.every(p => varietyIn(db, batch.id, p.menu_item_id) + add.get(p.menu_item_id) <= maxPer(p));
}

// Put every waiting dosa into an open batch, oldest order first. An order joins the first open batch it fits in WITHOUT passing the normal size
// (12). If it does not, it opens a new batch (up to the maximum, 15) and the cook is asked what to do (see hints). Held orders (customer asked
// to wait) are left alone. Only an order bigger than a whole batch is split across batches.
function autoAssign(db, actor = 'system', { force = false } = {}) {   // force: the cook pressed Assign waiting, so it works even when automatic assigning is switched off
  if (!force && !autoOn(db)) return [];
  return tx(db, () => {
    const moved = fillGroups(db, actor);
    if (moved.length) audit(db, actor, 'batch_autoassign', 'batch', null, { portions: moved.reduce((s, m) => s + m.qty, 0) });
    return moved;
  });
}
function fillGroups(db, actor) {
  const { normal, max } = limits(db), moved = [], byOrder = new Map();
  for (const p of pendingItems(db).filter(producible).filter(p => !p.held)) { if (!byOrder.has(p.order_id)) byOrder.set(p.order_id, []); byOrder.get(p.order_id).push(p); }
  for (const items of byOrder.values()) {
    const record = (b, p, q) => { putInBatch(db, b, p, q); moved.push({ order_item_id: p.order_item_id, batch_id: b.id, qty: q }); };
    const whole = items.reduce((s, p) => s + p.remaining, 0);
    let target = collecting(db).find(b => (whole <= normal || !batchTotal(db, b.id)) && fits(db, b, items, whole <= normal ? normal : max));
    if (!target && whole <= max) { const nb = openBatch(db, actor); if (fits(db, nb, items, max)) target = nb; }
    if (target) { for (const p of items) record(target, p, p.remaining); continue; }
    for (const p of items) {                                        // too big for any single batch: fill batch after batch
      let left = p.remaining;
      while (left > 0) {
        let b = collecting(db).find(x => Math.min(max - batchTotal(db, x.id), maxPer(p) - varietyIn(db, x.id, p.menu_item_id)) > 0);
        if (!b) b = openBatch(db, actor);
        const room = Math.min(max - batchTotal(db, b.id), maxPer(p) - varietyIn(db, b.id, p.menu_item_id));
        if (room <= 0) throw bad(`${p.variety}: the per-batch limit leaves no room`);
        const q = Math.min(left, room); record(b, p, q); left -= q;
      }
    }
  }
  dropEmpty(db);
  return moved;
}

// Take the groups that have not started apart and fill them again, oldest order first. Used whenever an order leaves or comes back, so the first
// group is always what should be cooked next. The batches keep their ids, so a tap on a screen that has not redrawn yet still works.
function regroup(db, actor = 'system') {
  if (!autoOn(db)) return dropEmpty(db);
  return tx(db, () => {
    run(db, `DELETE FROM batch_allocations WHERE batch_id IN (SELECT id FROM batches WHERE status = 'PLANNED' AND tawa_id IS NULL)`);
    fillGroups(db, actor);
  });
}

// an open batch that lost all its dosas disappears (it has nothing to print or cook)
function dropEmpty(db) {
  for (const b of collecting(db)) if (!batchTotal(db, b.id) && !get(db, 'SELECT id FROM print_jobs WHERE production_batch_id = ? LIMIT 1', b.id)) run(db, 'DELETE FROM batches WHERE id = ?', b.id);
}

// Start preparing: choose the tawa and the batch locks. The tawa must be free and allowed to cook every dosa in the batch.
// finishPrevious: the cook said "yes, the earlier orders are ready". The batch still cooking on this tawa is completed and those orders are marked
// ready (all their switches on, like the Ready button). The result lists the orders it changed so the screens can update.
// leaveOthers: dosas this tawa may not cook go back to the queue instead of refusing the whole batch (`left` = how many).
function begin(db, actor, id, tawaId, { finishPrevious = false, leaveOthers = false } = {}) {
  return tx(db, () => {
    const b = get(db, 'SELECT * FROM batches WHERE id = ?', id);
    if (!b) throw bad('Batch not found');
    if (b.status !== 'PLANNED') throw bad(`A ${b.status.toLowerCase()} batch cannot be started`);
    if (!batchTotal(db, id)) throw bad('This batch is empty');
    const tid = tawaId !== undefined && tawaId !== null && tawaId !== '' ? Number(tawaId) : b.tawa_id;
    const tawa = tid ? tawasSvc.list(db).find(t => t.id === tid && t.active) : null;
    if (!tawa) throw bad('Choose the tawa this batch will cook on');
    const busy = get(db, `SELECT id, number FROM batches WHERE tawa_id = ? AND status = 'STARTED'`, tawa.id);
    if (busy && !finishPrevious) throw bad(`${tawa.name} is already cooking ${busy.number}`);
    const readied = [];
    if (finishPrevious) {
      const prev = previousOrders(db).filter(r => r.status === 'COMPLETED' || r.tawa_id === tawa.id);
      if (busy) doTransition(db, actor, busy.id, 'complete');
      for (const r of prev) { const changed = markAllReady(db, r.order_id); if (changed) readied.push({ id: r.order_id, changed }); }
      audit(db, actor, 'previous_orders_ready', 'batch', id, { orders: readied.length });
    }
    const rows = batchTawas(db, id), wrong = rows.filter(a => a.tawa_ids.length && !a.tawa_ids.includes(tawa.id));
    if (wrong.length && (!leaveOthers || wrong.length === rows.length)) throw bad(`${wrong[0].variety_name} cannot be cooked on ${tawa.name}`);
    for (const a of wrong) run(db, 'DELETE FROM batch_allocations WHERE id = ?', a.id);
    run(db, 'UPDATE batches SET tawa_id = ?, tawa_name = ? WHERE id = ?', tawa.id, tawa.name, id);
    doTransition(db, actor, id, 'confirm');
    return { ...doTransition(db, actor, id, 'start'), readied, left: wrong.reduce((s, a) => s + a.qty, 0) };
  });
}

// which tawas each dosa of a batch may use (an empty list = any tawa)
const batchTawas = (db, id) => all(db, `SELECT a.id, a.qty, a.variety_name, m.tawa_ids FROM batch_allocations a LEFT JOIN menu_items m ON m.id = a.menu_item_id WHERE a.batch_id = ?`, id)
  .map(a => ({ ...a, tawa_ids: a.tawa_ids ? JSON.parse(a.tawa_ids) : [] }));
// tawas that may not cook a single dosa of this batch
function cannotCook(db, id) {
  const rows = batchTawas(db, id);
  return tawasSvc.list(db).map(t => t.id).filter(t => rows.length && rows.every(a => a.tawa_ids.length && !a.tawa_ids.includes(t)));
}

// The tawa was tapped by mistake: the batch is not started again.
function unbegin(db, actor, id) {
  return tx(db, () => {
    const b = get(db, 'SELECT * FROM batches WHERE id = ?', id);
    if (!b || b.status !== 'STARTED') throw bad('Those dosas are not cooking any more');
    run(db, `UPDATE batches SET status = 'PLANNED', tawa_id = NULL, tawa_name = '', confirmed_at = NULL, started_at = NULL WHERE id = ?`, id);
    audit(db, actor, 'batch_start_undone', 'batch', id, { number: b.number, tawa: b.tawa_name });
    return getBatch(db, id);
  });
}

// Ready: everything on the tawa is cooked. An item turns ready when all of its dosas are cooked, so an order split over two batches waits for the
// second one. Items the tawa does not make (coffee) turn ready with the order's last dosa. A dosa the menu does not know never turns ready by itself.
// `changed` is what unfinish needs to take it back.
function finish(db, actor, id) {
  return tx(db, () => {
    const batch = doTransition(db, actor, id, 'complete'), here = new Set(batch.allocations.map(a => a.order_item_id)), changed = [];
    for (const oid of new Set(batch.allocations.map(a => a.order_id))) {
      const rows = all(db, `SELECT oi.id, oi.qty, oi.ready, m.production, (SELECT COALESCE(SUM(a.qty), 0) FROM batch_allocations a JOIN batches b ON b.id = a.batch_id
        WHERE a.order_item_id = oi.id AND b.status = 'COMPLETED') AS cooked FROM order_items oi LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE oi.order_id = ? ORDER BY oi.id`, oid)
        .map((r, i) => ({ ...r, i, now: !r.ready && here.has(r.id) && r.cooked >= r.qty }));
      const last = rows.every(r => r.ready || r.now || r.production === 0);
      const items = rows.filter(r => r.now || (last && !r.ready)).map(r => r.i).filter(i => setItemReady(db, oid, i, true));
      if (items.length) changed.push({ id: oid, items });
    }
    return { batch, changed };
  });
}
function unfinish(db, actor, id, changed) {
  return tx(db, () => {
    const b = get(db, 'SELECT * FROM batches WHERE id = ?', id);
    if (!b || b.status !== 'COMPLETED') throw bad('Those dosas are not marked ready any more');
    if (get(db, `SELECT id FROM batches WHERE tawa_id = ? AND status = 'STARTED'`, b.tawa_id)) throw bad(`${b.tawa_name} is already cooking the next dosas`);
    run(db, `UPDATE batches SET status = 'STARTED', completed_at = NULL WHERE id = ?`, id);
    const undone = changed.map(o => ({ id: o.id, items: o.items.filter(i => setItemReady(db, o.id, i, false)) }));
    audit(db, actor, 'batch_ready_undone', 'batch', id, { number: b.number });
    return { batch: getBatch(db, id), changed: undone };
  });
}

const checkBatchRoom = (db, to, rows, max) => {
  const add = rows.reduce((s, r) => s + r.qty, 0), now = batchTotal(db, to.id);
  if (now + add > max) throw bad(`A batch can take at most ${max}; this one has ${now} and this adds ${add}`);
  for (const r of rows) {
    const it = r.menu_item_id ? get(db, 'SELECT settings FROM menu_items WHERE id = ?', r.menu_item_id) : null;
    const st = it && it.settings ? JSON.parse(it.settings) : {};
    if (st.max_per_batch && varietyIn(db, to.id, r.menu_item_id) + r.qty > st.max_per_batch) throw bad(`${r.variety_name}: at most ${st.max_per_batch} per batch`);
  }
};
const openOne = (db, id) => { const b = get(db, 'SELECT * FROM batches WHERE id = ?', id); if (!b) throw bad('Batch not found'); if (b.status !== 'PLANNED') throw bad('Dosas can only move between batches that have not started'); return b; };

// the person decides: put one waiting order (or the rest of it) into a chosen open batch, or a fresh one (batchId null), up to the maximum
function assignOrder(db, actor, orderId, batchId) {
  return tx(db, () => {
    const { max } = limits(db);
    const items = pendingItems(db).filter(producible).filter(p => p.order_id === Number(orderId));
    if (!items.length) throw bad('Nothing from that order is waiting');
    const to = batchId ? openOne(db, Number(batchId)) : openBatch(db, actor);
    checkBatchRoom(db, to, items.map(p => ({ menu_item_id: p.menu_item_id, variety_name: p.variety, qty: p.remaining })), max);
    for (const p of items) putInBatch(db, to, p, p.remaining);
    holdOrder(db, Number(orderId), false);
    audit(db, actor, 'batch_assign', 'batch', to.id, { order_id: Number(orderId) });
    return getBatch(db, to.id);
  });
}

// move one order's dosas from an open batch to another open batch (or a fresh one when toBatchId is null)
function moveOrder(db, actor, batchId, orderId, toBatchId) {
  return tx(db, () => {
    const { max } = limits(db), b = openOne(db, Number(batchId));
    const to = toBatchId ? openOne(db, Number(toBatchId)) : openBatch(db, actor);
    if (to.id === b.id) throw bad('They are already in that batch');
    const rows = all(db, `SELECT a.id, a.order_item_id, a.menu_item_id, a.variety_name, a.qty FROM batch_allocations a JOIN order_items oi ON oi.id = a.order_item_id WHERE a.batch_id = ? AND oi.order_id = ?`, b.id, Number(orderId));
    if (!rows.length) throw bad('That order is not in this batch');
    checkBatchRoom(db, to, rows, max);
    for (const r of rows) { run(db, 'DELETE FROM batch_allocations WHERE id = ?', r.id); putInBatch(db, to, { order_item_id: r.order_item_id, menu_item_id: r.menu_item_id, variety: r.variety_name }, r.qty); }
    audit(db, actor, 'batch_move', 'batch', b.id, { order_id: Number(orderId), from: b.number, to: to.number });
    dropEmpty(db);
    return { from: getBatch(db, b.id), to: getBatch(db, to.id) };
  });
}

// "It does not fit": fill this batch's free places with the first dosas of an order that sits in a later batch; the rest stays where it is
function fillFrom(db, actor, batchId, orderId) {
  return tx(db, () => {
    const { max } = limits(db), to = openOne(db, Number(batchId));
    let room = max - batchTotal(db, to.id);
    if (room <= 0) throw bad('This batch is full');
    const rows = all(db, `SELECT a.id, a.batch_id, a.order_item_id, a.menu_item_id, a.variety_name, a.qty FROM batch_allocations a
      JOIN batches b ON b.id = a.batch_id JOIN order_items oi ON oi.id = a.order_item_id
      WHERE oi.order_id = ? AND b.status = 'PLANNED' AND b.tawa_id IS NULL AND b.id != ? ORDER BY a.id`, Number(orderId), to.id);
    if (!rows.length) throw bad('That order is not waiting in another batch');
    let moved = 0;
    for (const r of rows) {
      if (room <= 0) break;
      const mi = r.menu_item_id ? get(db, 'SELECT settings FROM menu_items WHERE id = ?', r.menu_item_id) : null, cap = mi && mi.settings ? (JSON.parse(mi.settings).max_per_batch || Infinity) : Infinity;
      const take = Math.min(r.qty, room, cap - varietyIn(db, to.id, r.menu_item_id));
      if (take <= 0) continue;
      if (take === r.qty) run(db, 'DELETE FROM batch_allocations WHERE id = ?', r.id); else run(db, 'UPDATE batch_allocations SET qty = qty - ? WHERE id = ?', take, r.id);
      putInBatch(db, to, { order_item_id: r.order_item_id, menu_item_id: r.menu_item_id, variety: r.variety_name }, take);
      room -= take; moved += take;
    }
    if (!moved) throw bad('Nothing could be moved into this batch');
    audit(db, actor, 'batch_fill', 'batch', to.id, { order_id: Number(orderId), portions: moved });
    dropEmpty(db);
    return { moved, batch: getBatch(db, to.id) };
  });
}

// What the cook should be asked. An open batch has free places (up to the maximum) and a later batch holds an order that did not fit under the
// normal size. Either the whole order fits in the free places (12 + 4 = 16 does not; 10 + 4 = 14 does), or only the first `room` dosas do.
// The cook chooses: prepare this batch now as it is, put those dosas here, or wait for the next KOT.
function hints(db) {
  const { max } = limits(db), bs = collecting(db), out = [];
  for (const b of bs) {
    const total = batchTotal(db, b.id), room = max - total;
    if (total < 1 || room <= 0) continue;
    for (const l of bs.filter(x => x.id > b.id)) {
      const r = all(db, `SELECT oi.order_id, o.token, o.kot_no, SUM(a.qty) AS qty FROM batch_allocations a JOIN order_items oi ON oi.id = a.order_item_id JOIN orders o ON o.id = oi.order_id
        WHERE a.batch_id = ? GROUP BY oi.order_id ORDER BY MIN(a.id)`, l.id)[0];
      if (r) { out.push({ batch_id: b.id, number: b.number, total, room, order_id: r.order_id, token: r.token, kot_no: r.kot_no, qty: r.qty, take: Math.min(room, r.qty), whole: r.qty <= room, from_batch_id: l.id, from_number: l.number }); break; }
    }
  }
  return out;
}

// Orders that were cooked earlier but nobody marked ready yet (every dosa is in a batch that is cooking or done). Asked about when the next batch starts.
function previousOrders(db) {
  return all(db, `SELECT DISTINCT o.id AS order_id, o.token, o.kot_no, b.id AS batch_id, b.number AS batch_number, b.tawa_id, b.status
    FROM batch_allocations a JOIN batches b ON b.id = a.batch_id JOIN order_items oi ON oi.id = a.order_item_id JOIN orders o ON o.id = oi.order_id
    WHERE o.status = 'open' AND b.status IN ('STARTED', 'COMPLETED')
      AND EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND x.ready = 0)
      AND NOT EXISTS (SELECT 1 FROM batch_allocations a2 JOIN batches b2 ON b2.id = a2.batch_id JOIN order_items oi2 ON oi2.id = a2.order_item_id
                      WHERE oi2.order_id = o.id AND b2.status IN ('PLANNED', 'CONFIRMED'))
    ORDER BY o.id`).filter(r => !pendingItems(db).some(p => p.order_id === r.order_id && producible(p)));
}

// The customer asked to wait ("later") or cancelled. The order's dosas leave every batch that has not finished. A batch left with nothing disappears
// (and frees its tawa). Later: the order stays open, shows at the top of "Waiting for a batch" and is not assigned again until the cook adds it.
// Cancel: the order leaves the board and the TV, and can be brought back from Past orders.
function pullOrder(db, actor, orderId, mode) {
  return tx(db, () => {
    const oid = Number(orderId);
    if (!get(db, `SELECT id FROM orders WHERE id = ? AND status = 'open'`, oid)) throw bad('That order is not open any more');
    const hit = all(db, `SELECT DISTINCT b.id FROM batch_allocations a JOIN batches b ON b.id = a.batch_id JOIN order_items oi ON oi.id = a.order_item_id
      WHERE oi.order_id = ? AND b.status IN ('PLANNED', 'CONFIRMED', 'STARTED')`, oid).map(r => r.id);
    for (const bid of hit) run(db, `DELETE FROM batch_allocations WHERE batch_id = ? AND order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)`, bid, oid);
    for (const bid of hit) {
      const b = get(db, 'SELECT status FROM batches WHERE id = ?', bid);
      if (!batchTotal(db, bid) && b.status !== 'PLANNED') run(db, `UPDATE batches SET status = 'CANCELLED' WHERE id = ?`, bid);
    }
    dropEmpty(db);
    if (mode === 'cancel') cancelOrder(db, oid); else holdOrder(db, oid, true);
    audit(db, actor, mode === 'cancel' ? 'order_cancel' : 'order_later', 'order', oid, { batches: hit.length });
    return { order_id: oid, mode };
  });
}

// A dispatched order needs nothing more from the tawa: its dosas leave the batches that have not started. Cooking and finished batches keep their record.
// Recall puts the order into a batch again.
function releaseOrder(db, orderId) {
  return tx(db, () => {
    const n = Number(run(db, `DELETE FROM batch_allocations WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)
      AND batch_id IN (SELECT id FROM batches WHERE status = 'PLANNED')`, Number(orderId)).changes);
    if (n) dropEmpty(db);
    return n;
  });
}

module.exports = { regroup, finish, unfinish, unbegin, cannotCook, releaseOrder, pullOrder, previousOrders, suggest, createBatch, updateBatch, transition, begin, autoAssign, assignOrder, moveOrder, fillFrom, hints, limits, saveLimits, listBatches, getBatch, dayKey };
