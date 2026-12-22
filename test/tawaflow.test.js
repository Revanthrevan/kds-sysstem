const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const batches = require('../src/batches');
const tawas = require('../src/tawas');
const orders = require('../src/orders');
const menu = require('../src/menu');
const { freshDb, seedOrder, startApi } = require('./helpers');

const waiting = db => orders.pendingItems(db).reduce((s, p) => s + p.remaining, 0);
const open = db => batches.listBatches(db).filter(b => b.status === 'PLANNED' && !b.tawa_id);
const totals = db => open(db).map(b => b.total);

test('orders join an open batch by themselves up to the normal size of 12; above that the cook is asked', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 5]], 1); batches.autoAssign(db);
  seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  assert.deepEqual(totals(db), [9], 'nothing is bound to a tawa while it collects');
  seedOrder(db, [['Onion Dosa', '', 3]], 3); batches.autoAssign(db);
  assert.deepEqual(totals(db), [12]);
  assert.deepEqual(batches.hints(db), [], 'nothing to ask while there is one batch');
  const o4 = seedOrder(db, [['Onion Dosa', '', 3]], 4); batches.autoAssign(db);
  assert.deepEqual(totals(db), [12, 3], '12 + 3 would be 15: not added by itself');
  const h = batches.hints(db);
  assert.equal(h.length, 1); assert.equal(h[0].room, 3); assert.equal(h[0].qty, 3); assert.equal(h[0].whole, true); assert.equal(h[0].order_id, o4.id);
  batches.fillFrom(db, 'm', open(db)[0].id, o4.id);
  assert.deepEqual(totals(db), [15], 'the cook chose to put it here: a batch may stretch to 15');
  assert.equal(batches.hints(db).length, 0);
});

test('12 + 4 does not fit: the cook is offered the first 3 here; the order of 4 waits whole in the next batch; a small next order joins the first', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 12]], 1); batches.autoAssign(db);
  const big = seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  assert.deepEqual(totals(db), [12, 4]);
  const h = batches.hints(db);
  assert.equal(h.length, 1); assert.equal(h[0].room, 3); assert.equal(h[0].take, 3); assert.equal(h[0].whole, false); assert.equal(h[0].order_id, big.id);
  seedOrder(db, [['Onion Dosa', '', 1]], 3); batches.autoAssign(db);
  assert.deepEqual(totals(db), [12, 5], 'the first batch is at 12: the small order joins the batch that has room under 12');
  const r = batches.fillFrom(db, 'm', open(db)[0].id, big.id);
  assert.equal(r.moved, 3);
  assert.deepEqual(totals(db), [15, 2]);
  assert.equal(batches.hints(db).length, 0, 'a full batch asks nothing');
});

test('10 + 4: the whole order fits under 15 but not under 12, so it is asked, not added', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 10]], 1); batches.autoAssign(db);
  seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  assert.deepEqual(totals(db), [10, 4]);
  const h = batches.hints(db)[0]; assert.equal(h.whole, true); assert.equal(h.take, 4);
});

test('fill takes the first dosas of the order and leaves the rest', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 12]], 1); batches.autoAssign(db);
  const big = seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  const r = batches.fillFrom(db, 'm', open(db)[0].id, big.id);
  assert.equal(r.moved, 3);
  assert.deepEqual(totals(db), [15, 1]);
  assert.throws(() => batches.fillFrom(db, 'm', open(db)[0].id, big.id), /full|not waiting/);
});

test('an order bigger than a whole batch is split across batches', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 40]], 1); batches.autoAssign(db);
  assert.deepEqual(totals(db), [15, 15, 10]);
  assert.equal(waiting(db), 0);
});

test('Start preparing asks for the tawa, locks the batch, and the next orders open a new one', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 10]], 1); batches.autoAssign(db);
  const first = open(db)[0];
  assert.throws(() => batches.begin(db, 'm', first.id), /Choose the tawa/);
  const started = batches.begin(db, 'm', first.id, 2);
  assert.equal(started.status, 'STARTED'); assert.equal(started.tawa_name, 'Tawa 2'); assert.ok(started.started_at && started.confirmed_at);
  seedOrder(db, [['Plain Dosa', '', 3]], 2); batches.autoAssign(db);
  assert.deepEqual(totals(db), [3], 'a started batch never takes new dosas');
  assert.throws(() => batches.begin(db, 'm', open(db)[0].id, 2), /already cooking/, 'a busy tawa cannot be chosen');
  assert.equal(batches.begin(db, 'm', open(db)[0].id, 3).tawa_name, 'Tawa 3');
  assert.throws(() => batches.begin(db, 'm', first.id, 1), /cannot be started/);
});

test('the chosen tawa must be allowed to cook every dosa in the batch', () => {
  const db = freshDb();
  const o = menu.listMenu(db); seedOrder(db, [['Masala Dosa', '', 2]], 1);
  const m = menu.listMenu(db).find(x => x.name === 'Masala Dosa');
  menu.saveMenuItem(db, 'a', { ...m, tawa_ids: [1] }, m.id);
  batches.autoAssign(db);
  assert.throws(() => batches.begin(db, 'm', open(db)[0].id, 2), /cannot be cooked on/);
  assert.equal(batches.begin(db, 'm', open(db)[0].id, 1).status, 'STARTED');
});

test('moving or assigning an order between open batches respects the maximum', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 14]], 1); batches.autoAssign(db);
  const o2 = seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  const [b1, b2] = open(db);
  assert.throws(() => batches.moveOrder(db, 'm', b2.id, o2.id, b1.id), /at most 15/);
  const r = batches.moveOrder(db, 'm', b2.id, o2.id, null);
  assert.equal(r.to.total, 4); assert.equal(open(db).length, 2, 'the emptied batch disappears, the fresh one stays');
  dbm.setSetting(db, 'auto_assign', false);
  const o3 = seedOrder(db, [['Onion Dosa', '', 1]], 3);
  assert.equal(batches.assignOrder(db, 'm', o3.id, b1.id).total, 15);
  assert.throws(() => batches.assignOrder(db, 'm', o3.id, b1.id), /Nothing from that order/);
  batches.begin(db, 'm', b1.id, 1);
  const o4 = seedOrder(db, [['Onion Dosa', '', 1]], 4);
  assert.throws(() => batches.assignOrder(db, 'm', o4.id, b1.id), /not started/);
});

test('batch size limits are validated and used', () => {
  const db = freshDb();
  assert.deepEqual(batches.limits(db), { normal: 12, max: 15 });
  assert.throws(() => batches.saveLimits(db, 'a', { normal: 12, max: 10 }), /at least the normal/);
  batches.saveLimits(db, 'a', { normal: 8, max: 10 });
  seedOrder(db, [['Masala Dosa', '', 9]], 1); batches.autoAssign(db);
  seedOrder(db, [['Plain Dosa', '', 2]], 2); batches.autoAssign(db);
  assert.deepEqual(totals(db), [9, 2]);
});

test('automatic assignment can be turned off, and never loses orders when it does nothing', () => {
  const db = freshDb(); dbm.setSetting(db, 'auto_assign', false);
  seedOrder(db, [['Masala Dosa', '', 5]], 1);
  assert.deepEqual(batches.autoAssign(db), []);
  assert.equal(open(db).length, 0);
  assert.equal(waiting(db), 5);
});

test('migration 6 turns old per-tawa next batches into open batches and keeps running ones', () => {
  const { DatabaseSync } = require('node:sqlite');
  const real = dbm.MIGRATIONS.slice(0, 5);
  const file = require('path').join(require('os').tmpdir(), 'sb-mig-' + process.pid + '.db'); require('fs').rmSync(file, { force: true });
  const old = new DatabaseSync(file); old.exec('PRAGMA foreign_keys = ON');
  for (const m of real) { old.exec(m.sql); }
  old.exec('CREATE TABLE schema_migrations(id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  for (const m of real) old.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(m.id, m.name, 1);
  old.exec(`INSERT INTO tawas(name, capacity) VALUES('Tawa 1', 12)`);
  old.exec(`INSERT INTO batches(day, seq, number, tawa_id, tawa_name, status, created_at) VALUES('d',1,'B-001',1,'Tawa 1','STARTED',1),('d',2,'B-002',1,'Tawa 1','PLANNED',2)`);
  old.close();
  const nd = dbm.open(file);
  const rows = dbm.all(nd, 'SELECT number, tawa_id, tawa_name, status FROM batches ORDER BY id');
  assert.deepEqual(rows, [{ number: 'B-001', tawa_id: 1, tawa_name: 'Tawa 1', status: 'STARTED' }, { number: 'B-002', tawa_id: null, tawa_name: '', status: 'PLANNED' }]);
  assert.equal(dbm.get(nd, 'PRAGMA foreign_keys').foreign_keys, 1);
  nd.close(); require('fs').rmSync(file, { force: true });
});

test('tawa max capacity is validated and defaults to the normal capacity', () => {
  const db = freshDb();
  assert.equal(tawas.list(db)[0].max_capacity, tawas.list(db)[0].capacity);
  assert.throws(() => tawas.save(db, 'a', { name: 'Tawa 1', capacity: 12, max_capacity: 10 }, 1), /at least the normal/);
  assert.equal(tawas.save(db, 'a', { name: 'Tawa 1', capacity: 12, max_capacity: 15 }, 1).max_capacity, 15);
  assert.equal(tawas.save(db, 'a', { name: 'Tawa 1', capacity: 12 }, 1).max_capacity, 15, 'kept when not mentioned');
});

test('routes: the kitchen drives the flow without a PIN', async () => {
  const api = await startApi();
  try {
    api.app.onKot(require('../src/kot').parseKot(require('./helpers').kotText(1, [['Masala Dosa', '', 3]])));
    const prod = (await api.call('GET', '/api/production')).body;
    assert.equal(prod.batches.filter(b => b.status === 'PLANNED').length, 0, 'unknown menu item: nothing to assign yet');
    await api.call('POST', '/api/menu', { name: 'Masala Dosa' }, api.admin);
    const r = await api.call('POST', '/api/batches/auto-assign', {}, api.master);
    assert.equal(r.status, 200);
    const prod2 = (await api.call('GET', '/api/production')).body, b = prod2.batches.find(x => x.status === 'PLANNED');
    assert.ok(b && b.total === 3 && b.tawa_id === null && prod2.auto_assign === true && prod2.limits.max === 15);
    assert.equal((await api.call('POST', `/api/batches/${b.id}/begin`, {}, api.master)).status, 400, 'the tawa must be chosen');
    assert.equal((await api.call('POST', `/api/batches/${b.id}/begin`, { tawa_id: 3 }, api.master)).body.tawa_name, 'Tawa 3');
    assert.equal((await api.call('PUT', '/api/settings', { auto_assign: false }, api.admin)).body.auto_assign, false);
    assert.equal((await api.call('GET', '/api/production')).body.auto_assign, false);
  } finally { await api.close(); }
});

test('a summary can be printed for an open batch before a tawa is chosen (no "Tawa:" line)', async () => {
  const { printSlip, preview } = require('../src/printjobs');
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', 'Extra butter', 3]], 1); batches.autoAssign(db);
  const b = open(db)[0];
  const r = preview(db, { template: require('../src/templates').pickForPrint(db), batchId: b.id });
  assert.match(r.text, /Masala Dosa\s+3/); assert.match(r.text, /Extra butter - 3/); assert.doesNotMatch(r.text, /Tawa:/);
});

test('Start preparing: the earlier orders are marked ready only when the cook says yes', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 12]], 1), b = seedOrder(db, [['Plain Dosa', '', 4]], 2); batches.autoAssign(db);
  const [b1, b2] = open(db);
  batches.begin(db, 'x', b1.id, 1);
  assert.deepEqual(batches.previousOrders(db).map(r => r.order_id), [a.id], 'order 1 is cooking and not ready');
  assert.throws(() => batches.begin(db, 'x', b2.id, 1), /already cooking/, 'answer No: the tawa is still busy');
  const r = batches.begin(db, 'x', b2.id, 1, { finishPrevious: true });
  assert.deepEqual(r.readied.map(x => x.id), [a.id]);
  assert.equal(orders.shape(db, a.id).readyAt > 0, true, 'order 1 is ready');
  assert.equal(orders.shape(db, b.id).readyAt, null, 'the new order is not');
  assert.equal(batches.getBatch(db, b1.id).status, 'COMPLETED');
  assert.equal(batches.getBatch(db, b2.id).status, 'STARTED');
  assert.deepEqual(batches.previousOrders(db).map(x => x.order_id), [b.id]);
});

test('customer asked later: the order leaves its batch, waits at the top, and is not assigned again until added', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 5]], 1), b = seedOrder(db, [['Plain Dosa', '', 3]], 2); batches.autoAssign(db);
  const bid = open(db)[0].id; batches.begin(db, 'x', bid, 1);
  batches.pullOrder(db, 'x', a.id, 'later');
  assert.equal(batches.getBatch(db, bid).total, 3, 'only order 2 is still cooking');
  const p = orders.pendingItems(db).filter(x => x.order_id === a.id);
  assert.equal(p.length, 1); assert.equal(p[0].held, 1);
  batches.autoAssign(db); assert.equal(open(db).length, 0, 'a held order is not put in a batch by itself');
  assert.equal(orders.shape(db, a.id).done, false, 'the order stays open');
  batches.assignOrder(db, 'x', a.id, null);
  assert.equal(open(db)[0].total, 5); assert.equal(orders.pendingItems(db).length, 0);
  assert.equal(orders.shape(db, a.id).held, false);
});

test('cancelled order: leaves the batch, an emptied batch frees its tawa, and Past orders can recall it', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 5]], 1); batches.autoAssign(db);
  const bid = open(db)[0].id; batches.begin(db, 'x', bid, 1);
  batches.pullOrder(db, 'x', a.id, 'cancel');
  assert.equal(batches.getBatch(db, bid).status, 'CANCELLED', 'nothing left to cook: the tawa is free');
  assert.equal(orders.openOrders(db).length, 0);
  const past = orders.recent(db); assert.equal(past.length, 1); assert.equal(past[0].cancelled, true);
  const back = orders.recall(db, a.id); assert.equal(back.cancelled, false);
  batches.autoAssign(db); assert.equal(open(db)[0].total, 5, 'the recalled order goes into a batch again');
  batches.begin(db, 'x', open(db)[0].id, 1);
});
