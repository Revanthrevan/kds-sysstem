// The board's columns: New > Tawa > Dispatch, one dosa type at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const orders = require('../src/orders');
const menu = require('../src/menu');
const { startApi, seedOrder, freshDb } = require('./helpers');

const set = (db, name, extra) => menu.saveMenuItem(db, 't', { name, ...extra }, (dbm.get(db, 'SELECT id FROM menu_items WHERE name = ?', name) || {}).id);
async function run(fn) { const api = await startApi(); try { await fn(api, (id, items, tawa_id) => api.call('POST', `/api/orders/${id}/move`, { items, tawa_id }), id => orders.shape(api.db, id)); } finally { await api.close(); } }

test('one KOT on two tawas: each dosa has its own Ready, and the order is ready with the last one', () => run(async (api, move, see) => {
  set(api.db, 'Masala Dosa', { tawa_ids: [1] }); set(api.db, 'Onion Dosa', { tawa_ids: [2] });
  const o = seedOrder(api.db, [['Masala Dosa', 'Less spicy', 2], ['Onion Dosa', '', 1]]);
  assert.deepEqual(o.items.map(i => [i.tawa, i.tawas]), [[null, [1]], [null, [2]]]);
  assert.equal((await move(o.id, [0], 1)).status, 200, 'no PIN needed');
  assert.deepEqual(see(o.id).items.map(i => i.tawa), [1, null], 'the onion dosa is still new');
  assert.equal((await move(o.id, [1], 1)).status, 400, 'onion is not made on tawa 1');
  await move(o.id, [1], 2);
  await api.call('POST', `/item?id=${o.id}&i=0&ready=1`); assert.equal(see(o.id).readyAt, null, 'half an order is not ready');
  await api.call('POST', `/item?id=${o.id}&i=1&ready=1`); assert.ok(see(o.id).readyAt);
}));

test('an order can join a tawa that is already cooking', () => run(async (api, move, see) => {
  const a = seedOrder(api.db, [['Masala Dosa', '', 9]], 1), b = seedOrder(api.db, [['Masala Dosa', '', 2]], 2);
  await move(a.id, [0], 1); assert.equal((await move(b.id, [0], 1)).status, 200); assert.equal(see(b.id).items[0].tawa, 1);
}));

test('undo: ready goes back to its tawa, and a tawa goes back to New', () => run(async (api, move, see) => {
  const o = seedOrder(api.db, [['Masala Dosa', '', 2]]);
  await move(o.id, [0], 1); await api.call('POST', `/item?id=${o.id}&i=0&ready=1`);
  assert.equal((await move(o.id, [0], null)).status, 400, 'a ready dosa is taken back to its tawa first');
  await api.call('POST', `/item?id=${o.id}&i=0&ready=0`); assert.deepEqual([see(o.id).items[0].ready, see(o.id).items[0].tawa, see(o.id).readyAt], [false, 1, null]);
  await move(o.id, [0], null); assert.equal(see(o.id).items[0].tawa, null);
}));

test('a dosa the menu does not know can go on any tawa', () => run(async (api, move, see) => {
  const o = seedOrder(api.db, [['Brand New Dosa', '', 1]]);
  assert.deepEqual(o.items[0].tawas, [1, 2, 3]); assert.equal((await move(o.id, [0], 2)).status, 200); assert.equal(see(o.id).items[0].tawa, 2);
}));

test('coffee turns ready with the last dosa, not before', () => run(async (api, move, see) => {
  set(api.db, 'Filter Coffee', { production: false });
  const o = seedOrder(api.db, [['Masala Dosa', '', 1], ['Filter Coffee', '', 1], ['Plain Dosa', '', 1]]);
  await api.call('POST', `/item?id=${o.id}&i=0&ready=1`); assert.deepEqual(see(o.id).items.map(i => i.ready), [true, false, false]);
  await api.call('POST', `/item?id=${o.id}&i=2&ready=1`); assert.ok(see(o.id).readyAt);
  assert.equal((await move(o.id, [1], 1)).status, 400);
}));

test('a tawa switched off: refused while it cooks; afterwards its dosas may use the others', () => run(async (api, move, see) => {
  set(api.db, 'Onion Dosa', { tawa_ids: [3] }); const o = seedOrder(api.db, [['Onion Dosa', '', 1]]); await move(o.id, [0], 3);
  const off = () => api.call('PUT', '/api/tawas/3', { name: 'Tawa 3', capacity: 4, active: false }, api.admin);
  assert.equal((await off()).status, 400); await move(o.id, [0], null); assert.equal((await off()).status, 200);
  assert.deepEqual(see(o.id).items[0].tawas, [1, 2], 'the order is never stuck'); assert.equal((await move(o.id, [0], 3)).status, 400);
}));

test('wait and cancel take the dosas off the tawa; moving a waiting order starts it again', () => run(async (api, move, see) => {
  const o = seedOrder(api.db, [['Masala Dosa', '', 1]]); await move(o.id, [0], 1);
  await api.call('POST', `/api/orders/${o.id}/later`, {}); assert.deepEqual([see(o.id).held, see(o.id).items[0].tawa], [true, null]);
  await move(o.id, [0], 1); assert.equal(see(o.id).held, false);
  await api.call('POST', `/api/orders/${o.id}/cancel`, {}); await api.call('POST', `/recall?id=${o.id}`); assert.equal(see(o.id).items[0].tawa, null, 'a recalled cancelled order starts as new');
}));

test('bad moves are refused and change nothing', () => run(async (api, move, see) => {
  const o = seedOrder(api.db, [['Masala Dosa', '', 1], ['Plain Dosa', '', 1]]);
  for (const [items, t] of [[[], 1], [[5], 1], ['x', 1], [['0'], 1], [[0], 99], [[0, 9], 1]]) assert.equal((await move(o.id, items, t)).status, 400);
  assert.equal((await move(999, [0], 1)).status, 400); assert.deepEqual(see(o.id).items.map(i => i.tawa), [null, null]);
}));

test('every board hears about a move, a ready dosa and a menu change', () => run(async (api, move) => {
  const o = seedOrder(api.db, [['Masala Dosa', '', 1]]), ev = []; api.app.clients.add({ write: m => ev.push(m) });
  await move(o.id, [0], 1); assert.ok(ev.some(m => m.startsWith('event: update') && m.includes('"tawa":1')));
  ev.length = 0; await api.call('POST', `/item?id=${o.id}&i=0&ready=1`); assert.ok(ev.some(m => m.startsWith('event: update') && m.includes('"ready":true')));
  ev.length = 0; await api.call('POST', '/api/menu', { name: 'Set Dosa' }, api.admin); assert.ok(ev.some(m => m.startsWith('event: orders')));
}));

test('a slip for a tawa lists what is on it; the same dosas are not recorded twice', () => run(async (api, move) => {
  const o = seedOrder(api.db, [['Masala Dosa', '', 3], ['Odd Dosa', '', 1]]);
  assert.equal((await api.call('POST', '/api/tawas/1/slip', {})).status, 400, 'nothing on it');
  await move(o.id, [0, 1], 1); const s = (await api.call('POST', '/api/tawas/1/slip', {})).body;
  assert.deepEqual([s.tawa_name, s.total, s.allocations.map(a => a.variety_name)], ['Tawa 1', 4, ['Masala Dosa', 'Odd Dosa']]);
  assert.equal((await api.call('POST', '/api/tawas/1/slip', {})).body.id, s.id);
  assert.match((await api.call('GET', `/api/batches/${s.id}/slip-preview`)).body.text, /Masala Dosa/i);
}));

test('updating keeps what was cooking: it shows on its tawa, and the tawa can be switched off later', () => {
  const db = freshDb(), o = seedOrder(db, [['Masala Dosa', '', 2]]), b = require('../src/batches');
  const x = { id: Number(dbm.run(db, `INSERT INTO batches(day, seq, number, tawa_id, tawa_name, status, created_at, started_at) VALUES('d', 1, 'B-001', 2, 'Tawa 2', 'STARTED', 1, 2)`).lastInsertRowid) };
  dbm.run(db, 'INSERT INTO batch_allocations(batch_id, order_item_id, variety_name, qty) VALUES(?, ?, ?, 2)', x.id, o.items[0].id, 'Masala Dosa');
  db.exec('ALTER TABLE order_items DROP COLUMN tawa_at'); db.exec('ALTER TABLE order_items DROP COLUMN tawa_id');
  db.exec('BEGIN'); db.exec(dbm.MIGRATIONS.find(m => m.id === 12).sql); db.exec('COMMIT');
  assert.equal(orders.shape(db, o.id).items[0].tawa, 2); assert.equal(b.getBatch(db, x.id).status, 'COMPLETED');
});
