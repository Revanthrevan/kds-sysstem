const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const display = require('../src/display');
const orders = require('../src/orders');
const { freshDb, seedOrder, startApi } = require('./helpers');

const MIN = 60000;
const age = (db, id, receivedAgoMin) => dbm.run(db, 'UPDATE orders SET received_at = ? WHERE id = ?', Date.now() - receivedAgoMin * MIN, id);

test('queue: later orders wait for the dosas ahead of them, in order', () => {
  const db = freshDb();   // 3 tawas x 4 = 12 at once
  const a = seedOrder(db, [['Masala Dosa', '', 10]], 1), b = seedOrder(db, [['Plain Dosa', '', 6]], 2), c = seedOrder(db, [['Onion Dosa', '', 2]], 3);
  const r = display.compute(db), by = Object.fromEntries(r.orders.map(o => [o.id, o]));
  assert.equal(r.capacity, 12);
  assert.equal(by[a.id].ahead, 0); assert.equal(by[b.id].ahead, 10); assert.equal(by[c.id].ahead, 16);
  assert.ok(by[a.id].eta < by[b.id].eta, 'order 2 needs a second round');
  assert.ok(by[b.id].eta <= by[c.id].eta);
});

test('estimate is never in the past, even when the order is already late', () => {
  const db = freshDb(); const a = seedOrder(db, [['Masala Dosa', '', 2]]);
  age(db, a.id, 40);                       // waiting for 40 minutes
  const o = display.compute(db).orders.find(x => x.id === a.id);
  assert.ok(o.eta > Date.now(), 'still in the future');
  assert.ok(o.eta - Date.now() <= 3 * MIN, 'but only a little ahead, not a huge overdue-style jump');
});

test('estimate learns from finished orders', () => {
  const db = freshDb();
  const base = display.compute(db).per_wave_minutes;
  // five single-round orders that each took 8 minutes
  for (let i = 0; i < 5; i++) {
    const o = seedOrder(db, [['Masala Dosa', '', 2]], 10 + i);
    const t0 = Date.now() - (60 - i * 10) * MIN;
    dbm.run(db, `UPDATE orders SET received_at = ?, done_at = ?, status = 'done' WHERE id = ?`, t0, t0 + 8 * MIN, o.id);
  }
  const learned = display.compute(db);
  assert.equal(learned.samples, 5);
  assert.ok(learned.per_wave_minutes > base + 1, `learned ${learned.per_wave_minutes} vs base ${base}`);
});

test('ready numbers: an order is ready when all its items are on, and leaves the screen when dispatched', () => {
  const db = freshDb(); const a = seedOrder(db, [['Masala Dosa', '', 1], ['Plain Dosa', '', 1]], 1), b = seedOrder(db, [['Onion Dosa', '', 1]], 2);
  orders.setItemReady(db, a.id, 0, true);
  let st = Object.fromEntries(display.compute(db).orders.map(o => [o.id, o.state]));
  assert.equal(st[a.id], 'preparing', 'one of two items is not enough');
  orders.setItemReady(db, a.id, 1, true);
  st = Object.fromEntries(display.compute(db).orders.map(o => [o.id, o.state]));
  assert.equal(st[a.id], 'ready'); assert.equal(st[b.id], 'preparing');
  orders.markDone(db, a.id);
  assert.equal(display.compute(db).orders.find(o => o.id === a.id), undefined, 'dispatched orders are gone from the TV');
});

test('display settings: public read, admin-only write, validated', async () => {
  const api = await startApi();
  try {
    assert.equal((await api.call('GET', '/api/display')).status, 200);
    assert.equal((await api.call('GET', '/api/eta')).status, 200);
    assert.equal((await api.call('PUT', '/api/display', { messages: ['x'] }, api.master)).status, 200, 'the kitchen may change the TV messages');
    assert.equal((await api.call('PUT', '/api/display', { columns: 3 }, api.master)).status, 403, 'but nothing else on the display');
    assert.equal((await api.call('PUT', '/api/display', { voice: { template: 'no number' } }, api.admin)).status, 400);
    assert.equal((await api.call('PUT', '/api/display', { messages: ['a'.repeat(141)] }, api.admin)).status, 400);
    const ok = await api.call('PUT', '/api/display', { messages: ['Hello', '  '], voice: { gender: 'male', repeat: 3 } }, api.admin);
    assert.equal(ok.status, 200); assert.deepEqual(ok.body.messages, ['Hello']); assert.equal(ok.body.voice.gender, 'male');
  } finally { await api.close(); }
});

test('customer asked later: the number stays on the TV as "later", with no countdown, and does not delay the others', () => {
  const db = freshDb(); const batches = require('../src/batches');
  const a = seedOrder(db, [['Masala Dosa', '', 2]], 1), b = seedOrder(db, [['Plain Dosa', '', 2]], 2);
  const now = Date.now(), before = display.compute(db, now).orders.find(o => o.id === b.id).eta;
  batches.autoAssign(db); batches.begin(db, 'x', require('../src/batches').listBatches(db)[0].id, 1);
  batches.pullOrder(db, 'x', a.id, 'later');
  const r = display.compute(db), ao = r.orders.find(o => o.id === a.id), bo = r.orders.find(o => o.id === b.id);
  assert.equal(ao.state, 'later'); assert.equal(ao.eta, undefined);
  assert.ok(bo.ahead === 0, 'the held order is not counted ahead of order 2');
});

test('customer asked later: the TV shows the number as on hold and it adds no waiting time', () => {
  const batches = require('../src/batches');
  const db = freshDb(); const a = seedOrder(db, [['Masala Dosa', '', 6]], 1), b = seedOrder(db, [['Plain Dosa', '', 2]], 2); batches.autoAssign(db);
  const now = Date.now(), before = display.compute(db, now).orders.find(o => o.id === b.id).eta;
  batches.pullOrder(db, 'x', a.id, 'later');
  const r = display.compute(db, now), held = r.orders.find(o => o.id === a.id);
  assert.equal(held.state, 'later'); assert.equal(held.eta, undefined);
  assert.ok(r.orders.find(o => o.id === b.id).eta <= before + 1000, 'the order behind it does not wait for the held one');
});
