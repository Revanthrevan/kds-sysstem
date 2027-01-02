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
  assert.equal(by[a.id].ahead, 0); assert.equal(by[b.id].ahead, 10); assert.equal(by[c.id].ahead, 16);
  assert.ok(by[a.id].eta < by[b.id].eta, 'order 2 needs a second round');
  assert.ok(by[b.id].eta <= by[c.id].eta);
});

test('the TV uses exactly the times that were set, whatever was finished before', () => {
  const db = freshDb(), now = Date.now(), t1 = dbm.get(db, 'SELECT id FROM tawas ORDER BY id').id; dbm.setSetting(db, 'display', { wave_minutes: 8, handover_minutes: 1 });
  const eta = id => (display.compute(db, now).orders.find(o => o.id === id).eta - now) / MIN;
  const a = seedOrder(db, [['Masala Dosa', '', 2]], 1);
  for (let i = 0; i < 20; i++) {                        // a busy kitchen: orders finish 40 seconds apart
    const o = seedOrder(db, [['Masala Dosa', '', 1]], 100 + i), end = now - (20 - i) * 40000;
    dbm.run(db, `UPDATE orders SET received_at = ?, ready_at = ?, done_at = ?, status = 'done' WHERE id = ?`, end - 8 * MIN, end, end, o.id);
  }
  assert.equal(eta(a.id), 9); assert.equal(display.compute(db, now).wait_minutes, 9);
  age(db, a.id, 40); assert.equal(eta(a.id), 9, 'not on a tawa yet: it still needs the whole time');
  orders.moveItems(db, a.id, [0], t1); const on = m => dbm.run(db, 'UPDATE order_items SET tawa_at = ? WHERE order_id = ?', now - m * MIN, a.id);
  on(3); assert.equal(eta(a.id), 6, 'counts down from the moment it went on the tawa'); on(40); assert.equal(eta(a.id), 0.5, 'late: almost ready, never in the past');
});

test('a dosa waits for a free place on its own tawa only', () => {
  const db = freshDb(), now = Date.now(), [t1, t2] = dbm.all(db, 'SELECT id FROM tawas ORDER BY id').map(t => t.id); dbm.setSetting(db, 'display', { wave_minutes: 6, handover_minutes: 0 });
  const a = seedOrder(db, [['Masala Dosa', '', 4]], 1), b = seedOrder(db, [['Masala Dosa', '', 1]], 2), c = seedOrder(db, [['Onion Dosa', '', 1]], 3);
  dbm.run(db, `UPDATE menu_items SET tawa_ids = ? WHERE name = 'Masala Dosa'`, JSON.stringify([t1])); dbm.run(db, `UPDATE menu_items SET tawa_ids = ? WHERE name = 'Onion Dosa'`, JSON.stringify([t2]));
  orders.moveItems(db, a.id, [0], t1); dbm.run(db, 'UPDATE order_items SET tawa_at = ? WHERE order_id = ?', now - 2 * MIN, a.id);
  const r = display.compute(db, now), eta = o => (r.orders.find(x => x.id === o.id).eta - now) / MIN;
  assert.deepEqual([a, b, c].map(eta), [4, 10, 6], 'tawa 1 is full for 4 more minutes, tawa 2 is free');
  assert.equal(r.orders.find(x => x.id === a.id).ahead, 0); assert.equal(r.orders.find(x => x.id === b.id).ahead, 4);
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
  const db = freshDb();
  const a = seedOrder(db, [['Masala Dosa', '', 2]], 1), b = seedOrder(db, [['Plain Dosa', '', 2]], 2);
  const now = Date.now(), before = display.compute(db, now).orders.find(o => o.id === b.id).eta;
  require('../src/orders').hold(db, a.id, true);
  const r = display.compute(db), ao = r.orders.find(o => o.id === a.id), bo = r.orders.find(o => o.id === b.id);
  assert.equal(ao.state, 'later'); assert.equal(ao.eta, undefined);
  assert.ok(bo.ahead === 0, 'the held order is not counted ahead of order 2');
});

test('customer asked later: the TV shows the number as on hold and it adds no waiting time', () => {
  const db = freshDb(); const a = seedOrder(db, [['Masala Dosa', '', 6]], 1), b = seedOrder(db, [['Plain Dosa', '', 2]], 2);
  const now = Date.now(), before = display.compute(db, now).orders.find(o => o.id === b.id).eta;
  require('../src/orders').hold(db, a.id, true);
  const r = display.compute(db, now), held = r.orders.find(o => o.id === a.id);
  assert.equal(held.state, 'later'); assert.equal(held.eta, undefined);
  assert.ok(r.orders.find(o => o.id === b.id).eta <= before + 1000, 'the order behind it does not wait for the held one');
});
