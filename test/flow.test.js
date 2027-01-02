const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const orders = require('../src/orders');
const display = require('../src/display');
const { freshDb, seedOrder, startApi } = require('./helpers');
const MIN = 60000;

test('ready_at is set when the last switch goes on and cleared when one goes off', () => {
  const db = freshDb(); const o = seedOrder(db, [['Masala Dosa', '', 1], ['Plain Dosa', '', 1]]);
  assert.equal(orders.shape(db, o.id).readyAt, null);
  orders.setItemReady(db, o.id, 0, true); assert.equal(orders.shape(db, o.id).readyAt, null);
  orders.setItemReady(db, o.id, 1, true); assert.ok(orders.shape(db, o.id).readyAt);
  orders.setItemReady(db, o.id, 0, false); assert.equal(orders.shape(db, o.id).readyAt, null);
  assert.deepEqual(orders.markAllReady(db, o.id), [0]); assert.ok(orders.shape(db, o.id).readyAt);
  assert.equal(orders.markAllReady(db, 9999), null);
});

test('past orders: dispatched orders can be recalled; very old ones cannot be listed', () => {
  const db = freshDb(); const a = seedOrder(db, [['Masala Dosa', '', 1]], 1), b = seedOrder(db, [['Plain Dosa', '', 1]], 2);
  orders.markAllReady(db, a.id); orders.markDone(db, a.id); orders.markDone(db, b.id);
  dbm.run(db, 'UPDATE orders SET done_at = ? WHERE id = ?', Date.now() - 5 * 3600000, b.id);
  assert.deepEqual(orders.recent(db).map(o => o.id), [a.id], 'only the last 3 hours');
  const back = orders.recall(db, a.id);
  assert.equal(back.done, false); assert.ok(back.readyAt, 'items were all on, so it is ready again');
  assert.equal(orders.openOrders(db).some(o => o.id === a.id), true);
  assert.equal(orders.recall(db, a.id), null, 'an open order cannot be recalled');
});

test('auto-dispatch: a ready order goes by itself after the set minutes; zero turns it off', async () => {
  const api = await startApi();
  try {
    const a = seedOrder(api.db, [['Masala Dosa', '', 1]], 1), b = seedOrder(api.db, [['Plain Dosa', '', 1]], 2);
    orders.markAllReady(api.db, a.id);                       // b is still being cooked
    assert.deepEqual(api.app.autoDispatch(Date.now() + 2 * MIN), [], 'not yet (3 minutes)');
    assert.deepEqual(api.app.autoDispatch(Date.now() + 3 * MIN + 1000), [a.id]);
    assert.equal(orders.openOrders(api.db).some(o => o.id === b.id), true, 'an order that is not ready is never dispatched');
    orders.recall(api.db, a.id);
    await api.call('PUT', '/api/display', { auto_dispatch_minutes: 0 }, api.admin);
    assert.deepEqual(api.app.autoDispatch(Date.now() + 60 * MIN), [], 'off');
    assert.equal((await api.call('PUT', '/api/display', { auto_dispatch_minutes: 99 }, api.admin)).status, 400);
  } finally { await api.close(); }
});

test('kitchen routes: ready, announce, recent, recall', async () => {
  const api = await startApi();
  try {
    const o = seedOrder(api.db, [['Masala Dosa', '', 2], ['Plain Dosa', '', 1]]);
    const events = []; const orig = api.app.send; // watch what the TV and boards would hear
    api.app.clients.add({ write: m => events.push(m) });
    assert.equal((await api.call('POST', `/ready?id=${o.id}`)).status, 204);
    assert.equal(events.filter(m => m.startsWith('event: item')).length, 2);
    assert.equal((await api.call('POST', `/announce?id=${o.id}`)).status, 204);
    assert.ok(events.some(m => m.startsWith('event: announce') && m.includes(`"id":${o.id}`)));
    assert.equal((await api.call('POST', '/announce?id=9999')).status, 404);
    assert.equal((await api.call('POST', `/done?id=${o.id}`)).status, 204);
    assert.equal((await api.call('POST', `/announce?id=${o.id}`)).status, 404, 'a dispatched order is not announced');
    const rec = await api.call('GET', '/api/orders/recent'); assert.equal(rec.body[0].id, o.id);
    assert.equal((await api.call('POST', `/recall?id=${o.id}`)).status, 200);
    assert.ok(events.some(m => m.startsWith('event: order')));
    assert.equal((await api.call('POST', `/recall?id=${o.id}`)).status, 404);
  } finally { await api.close(); }
});

test('the wait estimate counts the time to cook, not the time waiting to be handed over', () => {
  const db = freshDb();
  for (let i = 0; i < 5; i++) {
    const o = seedOrder(db, [['Masala Dosa', '', 2]], 20 + i), t0 = Date.now() - (80 - i * 10) * MIN;
    dbm.run(db, `UPDATE orders SET received_at = ?, ready_at = ?, done_at = ?, status = 'done' WHERE id = ?`, t0, t0 + 4 * MIN, t0 + 9 * MIN, o.id);   // cooked in 4, collected after 9
  }
  const r = display.compute(db);
  assert.ok(r.per_wave_minutes < 5.5, `used ${r.per_wave_minutes}, should stay near 4, not 9`);
});

test('the ready part of an order goes out first; the order stays open until the rest goes too', async () => {
  const api = await startApi(), { seedOrder } = require('./helpers'), orders = require('../src/orders'), o = seedOrder(api.db, [['Masala Dosa', '', 2], ['Plain Dosa', '', 1], ['Onion Dosa', '', 1]]);
  const send = (items, on) => api.call('POST', `/api/orders/${o.id}/send`, { items, on }), sent = () => orders.shape(api.db, o.id).items.map(i => i.sent);
  assert.equal((await send([1])).status, 400, 'not ready yet'); assert.equal((await send([])).status, 400); assert.equal((await send([9])).status, 400);
  await api.call('POST', `/item?id=${o.id}&i=1&ready=1`);
  assert.equal((await send([1])).status, 200); assert.deepEqual(sent(), [false, true, false]);
  assert.equal((await send([1], false)).status, 200); assert.deepEqual(sent(), [false, false, false], 'undo');
  await send([1]); await api.call('POST', `/item?id=${o.id}&i=1&ready=0`); assert.deepEqual(sent(), [false, false, false], 'not ready after all');
  await api.call('POST', `/item?id=${o.id}&i=1&ready=1`); await send([1]);
  let s = orders.shape(api.db, o.id); assert.equal(s.done, false); assert.equal(s.readyAt, null);
  const tv = (await api.call('GET', '/api/eta')).body.orders[0]; assert.equal(tv.state, 'preparing', 'the TV waits for the rest');
  await api.call('POST', `/ready?id=${o.id}`); s = orders.shape(api.db, o.id); assert.ok(s.readyAt); assert.deepEqual(sent(), [false, true, false]);
  await api.call('POST', `/done?id=${o.id}`); assert.equal(orders.shape(api.db, o.id).done, true); assert.equal((await send([0])).status, 400, 'the order is gone');
  await api.close();
});
