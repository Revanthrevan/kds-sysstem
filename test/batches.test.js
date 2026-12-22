const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const batches = require('../src/batches');
const menu = require('../src/menu');
const tawas = require('../src/tawas');
const orders = require('../src/orders');
const { parseKot } = require('../src/kot');
const { freshDb, seedOrder, kotText } = require('./helpers');

test('quantities split across tawas and across batches within capacity', () => {
  const db = freshDb();
  tawas.save(db, 'a', { name: 'Tawa 1', capacity: 4 }, 1); tawas.save(db, 'a', { name: 'Tawa 2', capacity: 3 }, 2); tawas.save(db, 'a', { name: 'Tawa 3', capacity: 2 }, 3);
  seedOrder(db, [['Masala Dosa', '', 10], ['Plain Dosa', '', 3]]);
  const drafts = batches.suggest(db);
  const per = {};
  for (const d of drafts) { assert.ok(d.total <= d.capacity, `${d.tawa_name} over capacity`); for (const a of d.allocations) per[a.variety_name] = (per[a.variety_name] || 0) + a.qty; }
  assert.deepEqual(per, { 'Masala Dosa': 10, 'Plain Dosa': 3 });
  assert.ok(drafts.length >= 3, 'work spread over several batches');
  assert.ok(new Set(drafts.map(d => d.tawa_id)).size === 3, 'all three tawas used');
  assert.ok(drafts.some(d => d.allocations.length > 1), 'a batch can mix varieties');
  // quantities still left after confirming one batch are not offered twice
  const b = batches.createBatch(db, 'm', drafts[0]);
  const again = batches.suggest(db);
  const left = again.reduce((s, d) => s + d.total, 0);
  assert.equal(left, 13 - b.total);
});

test('batch edits respect capacity, variety limits, tawa compatibility and stock', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 5], ['Plain Dosa', '', 2]]);
  const [d] = batches.suggest(db);
  const items = orders.pendingItems(db);
  const big = { tawa_id: 1, allocations: [{ order_item_id: items[0].order_item_id, qty: 5 }] };     // tawa 1 holds 4
  assert.throws(() => batches.createBatch(db, 'm', big), /can cook 4/);
  assert.throws(() => batches.createBatch(db, 'm', { tawa_id: 1, allocations: [{ order_item_id: items[0].order_item_id, qty: 0 }] }), /whole numbers/);
  assert.throws(() => batches.createBatch(db, 'm', { tawa_id: 1, allocations: [{ order_item_id: 9999, qty: 1 }] }), /not waiting/);
  const m = menu.listMenu(db).find(x => x.name === 'Plain Dosa');
  menu.saveMenuItem(db, 'a', { ...m, tawa_ids: [2], settings: { max_per_batch: 1 } }, m.id);
  assert.throws(() => batches.createBatch(db, 'm', { tawa_id: 1, allocations: [{ order_item_id: items[1].order_item_id, qty: 1 }] }), /cannot be cooked on/);
  assert.throws(() => batches.createBatch(db, 'm', { tawa_id: 2, allocations: [{ order_item_id: items[1].order_item_id, qty: 2 }] }), /at most 1/);
  const ok = batches.createBatch(db, 'm', { tawa_id: 2, allocations: [{ order_item_id: items[1].order_item_id, qty: 1 }, { order_item_id: items[0].order_item_id, qty: 2 }] });
  assert.equal(ok.total, 3);
  const edited = batches.updateBatch(db, 'm', ok.id, { tawa_id: 2, allocations: [{ order_item_id: items[0].order_item_id, qty: 3 }] });
  assert.equal(edited.total, 3); assert.equal(edited.allocations.length, 1);
});

test('batch status flow, numbering, one running batch per tawa', () => {
  const db = freshDb();
  seedOrder(db, [['Masala Dosa', '', 8]]);
  const [a, b] = batches.suggest(db);
  const b1 = batches.createBatch(db, 'm', a);
  assert.match(b1.number, /^B-001$/);
  assert.throws(() => batches.transition(db, 'm', b1.id, 'start'), /cannot be/);
  assert.equal(batches.transition(db, 'm', b1.id, 'confirm').status, 'CONFIRMED');
  assert.throws(() => batches.updateBatch(db, 'm', b1.id, { allocations: [] }), /planned/i);
  const s = batches.transition(db, 'm', b1.id, 'start');
  assert.equal(s.status, 'STARTED'); assert.ok(s.started_at);
  const b2 = batches.createBatch(db, 'm', { ...b, tawa_id: a.tawa_id });
  assert.equal(b2.number, 'B-002');
  batches.transition(db, 'm', b2.id, 'confirm');
  assert.throws(() => batches.transition(db, 'm', b2.id, 'start'), /already has a running batch/);
  const c = batches.transition(db, 'm', b1.id, 'complete');
  assert.ok(c.completed_at);
  assert.equal(batches.transition(db, 'm', b2.id, 'cancel').status, 'CANCELLED');
  assert.ok(dbm.all(db, `SELECT action FROM audit_log WHERE entity = 'batch'`).length >= 6);
});

test('menu: aliases map printer text, renames keep history, unknown items stay unmapped', () => {
  const db = freshDb();
  const m = menu.saveMenuItem(db, 'a', { name: 'Masala Dosa', aliases: ['MSL DOSA', 'masala dosa (classic)'], modifiers: ['Extra butter'] });
  const o = orders.ingest(db, parseKot(kotText(1, [['MSL DOSA', 'Extra butter, no onion', 2], ['Filter Coffee', '', 1], ['Masala dosa (Classic)', '', 1]])));
  assert.equal(o.items[0].menuItemId, m.id); assert.equal(o.items[2].menuItemId, m.id); assert.equal(o.items[1].menuItemId, null);
  // add the missing item to the menu: waiting order items are mapped without re-entering the order
  menu.saveMenuItem(db, 'a', { name: 'Filter Coffee', production: false });
  assert.equal(orders.shape(db, o.id).items[1].production, false);
  // rename: the original printed name and the allocation snapshot stay as they were
  const [d] = batches.suggest(db);
  const b = batches.createBatch(db, 'm', d);
  menu.saveMenuItem(db, 'a', { ...m, name: 'Masala Dosa Special', display_name: 'Masala Dosa Special', aliases: ['MSL DOSA'] }, m.id);
  assert.equal(orders.shape(db, o.id).items[0].name, 'MSL DOSA');
  assert.equal(batches.getBatch(db, b.id).allocations[0].variety_name, 'Masala Dosa');
  // deactivate: new orders no longer map, old records remain
  menu.saveMenuItem(db, 'a', { ...menu.listMenu(db)[1], active: false }, m.id);
  assert.equal(orders.ingest(db, parseKot(kotText(2, [['MSL DOSA', '', 1]]))).items[0].menuItemId, null);
  assert.throws(() => menu.saveMenuItem(db, 'a', { name: 'masala dosa special' }), /already exists/);
});

test('a "2pc" variety counts two dosas per order on the tawa, a "1pc" counts one', () => {
  const db = freshDb();
  tawas.save(db, 'a', { name: 'Tawa 1', capacity: 6 }, 1);
  menu.saveMenuItem(db, 'a', { name: 'Khali Dosa (2pc)', settings: { pieces: 2 } });
  menu.saveMenuItem(db, 'a', { name: 'Khali Dosa (1pc)', settings: { pieces: '' } });
  assert.throws(() => menu.saveMenuItem(db, 'a', { name: 'Bad', settings: { pieces: 0.5 } }));
  seedOrder(db, [['Khali Dosa (2pc)', '', 2], ['Khali Dosa (1pc)', '', 1]]);
  const items = dbm.all(db, 'SELECT raw_name, qty FROM order_items ORDER BY id');
  assert.deepEqual(items.map(i => i.qty), [4, 1]);          // 2 orders of 2pc = 4 dosas, one 1pc = 1 dosa
  const total = batches.suggest(db).reduce((s, d) => s + d.total, 0);
  assert.equal(total, 5);
});
