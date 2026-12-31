// Menu and tawa set-up, updates of older databases, and the connection counter.
const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../src/db');
const orders = require('../src/orders');
const batches = require('../src/batches');
const menu = require('../src/menu');
const tawas = require('../src/tawas');
const { parseKot } = require('../src/kot');
const { startApi, seedOrder, freshDb, kotText } = require('./helpers');

test('menu: aliases map printer text, renames keep history, unknown items stay unmapped', () => {
  const db = freshDb();
  const m = menu.saveMenuItem(db, 'a', { name: 'Masala Dosa', aliases: ['MSL DOSA', 'masala dosa (classic)'], modifiers: ['Extra butter'] });
  const o = orders.ingest(db, parseKot(kotText(1, [['MSL DOSA', 'Extra butter, no onion', 2], ['Filter Coffee', '', 1], ['Masala dosa (Classic)', '', 1]])));
  assert.equal(o.items[0].menuItemId, m.id); assert.equal(o.items[2].menuItemId, m.id); assert.equal(o.items[1].menuItemId, null);
  // add the missing item to the menu: waiting order items are mapped without re-entering the order
  menu.saveMenuItem(db, 'a', { name: 'Filter Coffee', production: false });
  assert.equal(orders.shape(db, o.id).items[1].production, false);
  // rename: the original printed name and the allocation snapshot stay as they were
  orders.moveItems(db, o.id, [0, 2], 1); const b = batches.slipBatch(db, 'm', 1);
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
});

test('migration 6 turns old per-tawa next batches into open batches; migration 12 closes running ones, whose dosas move to the tawa column', () => {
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
  assert.deepEqual(rows, [{ number: 'B-001', tawa_id: 1, tawa_name: 'Tawa 1', status: 'COMPLETED' }, { number: 'B-002', tawa_id: null, tawa_name: '', status: 'PLANNED' }]);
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

test('/ping counts the prints that arrived, so a second POS can check its connection', async () => {
  const api = await startApi();
  try {
    const { parseKot } = require('../src/kot'), raw = Buffer.from('SMASH BOARD PRINTER TEST\r\n');
    const n = (await api.call('GET', '/ping')).body.prints; api.app.onKot(parseKot(raw), raw);
    assert.equal((await api.call('GET', '/ping')).body.prints, n + 1);
  } finally { await api.close(); }
});
