// The cook panel: what to cook next, Ready for a whole tawa, and taking either back.
const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const batches = require('../src/batches');
const orders = require('../src/orders');
const menu = require('../src/menu');
const { freshDb, seedOrder, startApi } = require('./helpers');

const open = db => batches.listBatches(db).filter(b => b.status === 'PLANNED' && !b.tawa_id && b.total);
const ready = (db, id) => orders.shape(db, id).items.map(i => i.ready);
const ids = b => [...new Set(b.allocations.map(a => a.order_id))];

test('Ready marks every order on the tawa; Undo puts the tawa and the orders back', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 2]], 1), b = seedOrder(db, [['Plain Dosa', '', 1]], 2); batches.autoAssign(db);
  const g = open(db)[0]; batches.begin(db, 'c', g.id, 1);
  const r = batches.finish(db, 'c', g.id);
  assert.deepEqual(r.changed, [{ id: a.id, items: [0] }, { id: b.id, items: [0] }]);
  assert.ok(orders.shape(db, a.id).readyAt && orders.shape(db, b.id).readyAt);
  batches.unfinish(db, 'c', g.id, r.changed);
  assert.equal(batches.getBatch(db, g.id).status, 'STARTED');
  assert.deepEqual([ready(db, a.id), ready(db, b.id)], [[false], [false]]);
  assert.equal(orders.shape(db, a.id).readyAt, null);
});

test('an order split over two groups is ready only when its last dosa is cooked', () => {
  const db = freshDb();
  const o = seedOrder(db, [['Masala Dosa', '', 20]], 1); batches.autoAssign(db);
  const [g1, g2] = open(db); batches.begin(db, 'c', g1.id, 1); batches.begin(db, 'c', g2.id, 2);
  assert.deepEqual(batches.finish(db, 'c', g1.id).changed, []);
  assert.deepEqual(ready(db, o.id), [false]);
  assert.deepEqual(batches.finish(db, 'c', g2.id).changed, [{ id: o.id, items: [0] }]);
});

test('Ready also covers items the tawa does not make, but never a dosa the menu does not know', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 1], ['Mystery Dosa', '', 1]], 1); batches.autoAssign(db);
  let g = open(db)[0]; batches.begin(db, 'c', g.id, 1); batches.finish(db, 'c', g.id);
  assert.deepEqual(ready(db, a.id), [true, false]);
  menu.saveMenuItem(db, 'a', { name: 'Filter Coffee', display_name: 'Filter Coffee', production: false, active: true });
  const b = seedOrder(db, [['Masala Dosa', '', 1], ['Filter Coffee', '', 1]], 2); batches.autoAssign(db);
  g = open(db)[0]; batches.begin(db, 'c', g.id, 1); batches.finish(db, 'c', g.id);
  assert.deepEqual(ready(db, b.id), [true, true]);
});

test('Undo of Ready is refused when the tawa is cooking again', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 12]], 1); seedOrder(db, [['Plain Dosa', '', 12]], 2); batches.autoAssign(db);
  const [g1, g2] = open(db); batches.begin(db, 'c', g1.id, 1);
  const r = batches.finish(db, 'c', g1.id); batches.begin(db, 'c', g2.id, 1);
  assert.throws(() => batches.unfinish(db, 'c', g1.id, r.changed), /already cooking/);
  assert.equal(batches.getBatch(db, g1.id).status, 'COMPLETED');
});

test('a wrong tawa tap can be taken back and the group is first in line again', () => {
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 12]], 1); seedOrder(db, [['Plain Dosa', '', 12]], 2); batches.autoAssign(db);
  const g = open(db)[0]; batches.begin(db, 'c', g.id, 2);
  batches.unbegin(db, 'c', g.id);
  assert.deepEqual(ids(open(db)[0]), [a.id]);
  assert.equal(batches.getBatch(db, g.id).tawa_id, null);
  assert.throws(() => batches.unbegin(db, 'c', g.id), /not cooking/);
});

test('groups are always the oldest orders first, also after one leaves or comes back', () => {
  const db = freshDb();
  const o = [1, 2, 3].map(t => seedOrder(db, [['Masala Dosa', '', 6]], t)); batches.autoAssign(db);
  const shown = () => open(db).map(ids);
  assert.deepEqual(shown(), [[o[0].id, o[1].id], [o[2].id]]);
  batches.pullOrder(db, 'c', o[0].id, 'later'); batches.regroup(db, 'c');
  assert.deepEqual(shown(), [[o[1].id, o[2].id]]);
  orders.hold(db, o[0].id, false); batches.regroup(db, 'c');
  assert.deepEqual(shown(), [[o[0].id, o[1].id], [o[2].id]]);
});

test('regrouping keeps a big order in its place in the queue and loses nothing', () => {
  const db = freshDb();
  const big = seedOrder(db, [['Masala Dosa', '', 14]], 1); seedOrder(db, [['Plain Dosa', '', 3]], 2); batches.autoAssign(db);
  for (let i = 0; i < 3; i++) batches.regroup(db, 'c');
  assert.deepEqual(open(db).map(b => b.total), [14, 3]);
  assert.deepEqual(ids(open(db)[0]), [big.id]);
});

test('a dosa marked ready on its card leaves the queue; switching it off brings it back', async () => {
  const api = await startApi();
  try {
    const o = seedOrder(api.db, [['Masala Dosa', '', 2], ['Plain Dosa', '', 1]], 1); batches.autoAssign(api.db);
    await api.call('POST', `/item?id=${o.id}&i=0&ready=1`);
    assert.deepEqual(open(api.db)[0].allocations.map(a => a.variety_name), ['Plain Dosa']);
    await api.call('POST', `/item?id=${o.id}&i=0&ready=0`);
    assert.equal(open(api.db)[0].total, 3);
    await api.call('POST', `/ready?id=${o.id}`);
    assert.equal(open(api.db).length, 0);
  } finally { await api.close(); }
});

test('dosas the chosen tawa may not cook stay first in the queue', async () => {
  const api = await startApi();
  try {
    const db = api.db;
    menu.saveMenuItem(db, 'a', { name: 'Set Dosa', display_name: 'Set Dosa', production: true, active: true, tawa_ids: [2] });
    seedOrder(db, [['Masala Dosa', '', 2], ['Set Dosa', '', 1]], 1); batches.autoAssign(db);
    const g = open(db)[0];
    assert.deepEqual(batches.cannotCook(db, g.id), []);
    const r = await api.call('POST', `/api/batches/${g.id}/begin`, { tawa_id: 1, leave_others: true });
    assert.equal(r.status, 200); assert.equal(r.body.total, 2); assert.equal(r.body.left, 1);
    const next = open(db)[0];
    assert.deepEqual(next.allocations.map(a => a.variety_name), ['Set Dosa']);
    assert.deepEqual(batches.cannotCook(db, next.id), [1, 3]);
    assert.equal((await api.call('POST', `/api/batches/${next.id}/begin`, { tawa_id: 3, leave_others: true })).status, 400);
  } finally { await api.close(); }
});

test('routes: tawa, Ready, both Undos, Later and Cook now need no PIN', async () => {
  const api = await startApi();
  try {
    const o = seedOrder(api.db, [['Masala Dosa', 'Less spicy', 2]], 1); batches.autoAssign(api.db);
    const g = open(api.db)[0].id, go = async (p, b = {}) => { const r = await api.call('POST', p, b); assert.equal(r.status, 200, p + ' ' + JSON.stringify(r.body)); return r.body; };
    await go(`/api/batches/${g}/begin`, { tawa_id: 1 }); await go(`/api/batches/${g}/undo-begin`);
    await go(`/api/batches/${open(api.db)[0].id}/begin`, { tawa_id: 2 });
    assert.deepEqual((await go(`/api/batches/${g}/finish`)).ready, ['1']);
    await go(`/api/batches/${g}/undo-finish`);
    assert.equal((await api.call('POST', `/api/batches/${g}/undo-finish`, {})).status, 400);
    assert.deepEqual(ready(api.db, o.id), [false]);
    await go(`/api/orders/${o.id}/later`); assert.equal(orders.shape(api.db, o.id).held, true);
    await go(`/api/orders/${o.id}/resume`); assert.equal(orders.shape(api.db, o.id).held, false);
    assert.equal(open(api.db)[0].total, 2);
  } finally { await api.close(); }
});

test('Cook now works when automatic grouping is off', async () => {
  const api = await startApi();
  try {
    dbm.setSetting(api.db, 'auto_assign', false);
    const o = seedOrder(api.db, [['Masala Dosa', '', 2]], 1);
    await api.call('POST', `/api/orders/${o.id}/later`, {}); await api.call('POST', `/api/orders/${o.id}/resume`, {});
    assert.equal(open(api.db)[0].total, 2);
  } finally { await api.close(); }
});

test('/ping counts the prints that arrived, so a second POS can check its connection', async () => {
  const api = await startApi();
  try {
    const { parseKot } = require('../src/kot'), raw = Buffer.from('SMASH BOARD PRINTER TEST\r\n');
    const n = (await api.call('GET', '/ping')).body.prints; api.app.onKot(parseKot(raw), raw);
    assert.equal((await api.call('GET', '/ping')).body.prints, n + 1);
  } finally { await api.close(); }
});
