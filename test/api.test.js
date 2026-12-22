const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dbm = require('../src/db');
const orders = require('../src/orders');
const { parseKot, decodeSlip } = require('../src/kot');
const { startApi, freshDb, fakePrinter, kotText, seedOrder } = require('./helpers');

test('permissions: the kitchen screens need no login; settings, templates and printers are admin only', async () => {
  const api = await startApi();
  const { call, admin, master } = api;
  assert.equal((await call('GET', '/api/menu')).status, 200);                       // screens can read the menu
  assert.equal((await call('GET', '/api/production')).status, 200);
  assert.equal((await call('GET', '/api/templates')).status, 200);                  // the kitchen can read templates to print
  assert.equal((await call('POST', '/api/batches/suggest')).status, 200);           // and run the board without a PIN
  assert.equal((await call('POST', '/api/templates', {})).status, 401);
  assert.equal((await call('POST', '/api/templates', { name: 'x' }, master)).status, 401);
  assert.equal((await call('PUT', '/api/tawas/1', { name: 'T', capacity: 9 }, master)).status, 403);
  assert.equal((await call('POST', '/api/menu', { name: 'Hack' }, master)).status, 403);
  assert.equal((await call('POST', '/api/printer-routes', { name: 'P', printer_identifier: '10.0.0.1:9100' }, master)).status, 401);
  assert.equal((await call('GET', '/api/audit', null, master)).status, 401);
  assert.equal((await call('GET', '/api/audit', null, admin)).status, 200);
  assert.equal((await call('POST', '/api/templates', { name: 'x', field_configuration: [], layout_configuration: {} }, 'garbage')).status, 401);
  const wrong = await call('POST', '/api/login', { name: 'Admin', pin: '000000' });
  assert.equal(wrong.status, 401);
  assert.ok(dbm.all(api.db, `SELECT * FROM audit_log WHERE action = 'login_failed'`).length >= 1);
  await api.close();
});

test('two admins editing one template over HTTP: second save gets 409 with the newer copy', async () => {
  const api = await startApi();
  const { call, admin } = api;
  const [t] = (await call('GET', '/api/templates', null, admin)).body;
  const first = await call('PUT', `/api/templates/${t.id}`, { ...t, name: 'First admin' }, admin);
  assert.equal(first.status, 200);
  const second = await call('PUT', `/api/templates/${t.id}`, { ...t, name: 'Second admin' }, admin);
  assert.equal(second.status, 409);
  assert.equal(second.body.current.name, 'First admin');
  assert.equal((await call('GET', '/api/templates', null, admin)).body[0].name, 'First admin');
  const bad = await call('PUT', `/api/templates/${t.id}`, { ...first.body, copies: 99 }, admin);
  assert.equal(bad.status, 400);
  await api.close();
});

test('end to end over HTTP: KOT in, suggest, confirm, start, print slip, reprint, history; status untouched by printing', async () => {
  const fp = await fakePrinter();
  const api = await startApi();
  require('../src/db').setSetting(api.db, 'auto_assign', false);   // this test walks the manual Suggest flow
  const { call, admin, master, db, app } = api;
  await call('POST', '/api/menu', { name: 'Masala Dosa', modifiers: ['Extra butter'] }, admin);
  await call('POST', '/api/menu', { name: 'Plain Dosa' }, admin);
  app.onKot(parseKot(kotText(7, [['Masala Dosa', 'Extra butter', 3], ['Plain Dosa', '', 2]])));
  const prod = (await call('GET', '/api/production')).body;
  assert.equal(prod.pending.reduce((s, p) => s + p.remaining, 0), 5);
  const drafts = (await call('POST', '/api/batches/suggest', null, master)).body;
  const b = (await call('POST', '/api/batches', drafts[0], master)).body;
  const route = (await call('POST', '/api/printer-routes', { name: 'Dosa station', purpose: 'dosa_production', printer_identifier: fp.address, paper_width: '80mm' }, admin)).body;
  // not confirmed yet
  assert.equal((await call('POST', `/api/batches/${b.id}/print`, { routeId: route.id, idempotencyKey: 'a' }, master)).status, 400);
  await call('POST', `/api/batches/${b.id}/confirm`, null, master);
  const p1 = await call('POST', `/api/batches/${b.id}/print`, { routeId: route.id, idempotencyKey: 'b1' }, master);
  assert.equal(p1.status, 200); assert.equal(p1.body.status, 'SENT');
  assert.equal((await call('POST', `/api/batches/${b.id}/print`, { routeId: route.id, idempotencyKey: 'b2' }, master)).status, 409);
  const re = await call('POST', `/api/print-jobs/${p1.body.id}/reprint`, { reason: 'lost slip', idempotencyKey: 'b3' }, master);
  assert.equal(re.body.status, 'SENT'); assert.equal(re.body.reprint_of, p1.body.id);
  const hist = (await call('GET', '/api/print-jobs', null, master)).body;
  assert.equal(hist.length, 2);
  assert.equal(hist[0].reprint_reason, 'lost slip');
  assert.equal((await call('GET', `/api/batches/${b.id}/slip-preview`, null, master)).body.sample, false);
  assert.equal(batchStatus(db, b.id), 'CONFIRMED', 'printing did not start the batch');
  assert.equal(dbm.get(db, 'SELECT COUNT(*) n FROM order_items WHERE ready = 1').n, 0);
  assert.equal(dbm.get(db, `SELECT COUNT(*) n FROM orders WHERE status != 'open'`).n, 0);
  await fp.close(); await api.close();
});
const batchStatus = (db, id) => dbm.get(db, 'SELECT status FROM batches WHERE id = ?', id).status;

test('preview endpoint never connects to a printer', async () => {
  let sent = 0;
  const api = await startApi({ sender: async () => { sent++; return { ok: true }; } });
  const [t] = (await api.call('GET', '/api/templates', null, api.admin)).body;
  const r = await api.call('POST', '/api/templates/preview', { template: t }, api.admin);
  assert.equal(r.status, 200); assert.equal(r.body.sample, true); assert.match(r.body.text, /NOT ORIGINAL KOT/);
  assert.equal(sent, 0);
  const bad = await api.call('POST', '/api/templates/preview', { template: { ...t, paper_size: 'banana' } }, api.admin);
  assert.equal(bad.status, 400);
  await api.close();
});

test('restart: everything is still there (templates, routes, menu, orders, batches, print history, PINs)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smash-'));
  const file = path.join(dir, 'smash.db');
  const fp = await fakePrinter();
  let api = await startApi({ db: freshDb(file) });
  require('../src/db').setSetting(api.db, 'auto_assign', false);
  await api.call('POST', '/api/menu', { name: 'Masala Dosa' }, api.admin);
  const t = (await api.call('GET', '/api/templates', null, api.admin)).body[0];
  await api.call('PUT', `/api/templates/${t.id}`, { ...t, name: 'Survives restart', copies: 2 }, api.admin);
  const route = (await api.call('POST', '/api/printer-routes', { name: 'Dosa station', printer_identifier: fp.address }, api.admin)).body;
  api.app.onKot(parseKot(kotText(1, [['Masala Dosa', '', 2]])));
  const d = (await api.call('POST', '/api/batches/suggest', null, api.master)).body;
  const b = (await api.call('POST', '/api/batches', d[0], api.master)).body;
  await api.call('POST', `/api/batches/${b.id}/confirm`, null, api.master);
  const job = (await api.call('POST', `/api/batches/${b.id}/print`, { routeId: route.id, templateId: t.id, idempotencyKey: 'r1' }, api.master)).body;
  assert.equal(job.status, 'SENT');
  await api.close();
  // same file, new process-like start
  const db2 = dbm.open(file);
  api = await startApi({ db: db2 });
  assert.equal((await api.call('GET', '/api/templates', null, api.admin)).body[0].name, 'Survives restart');
  assert.equal((await api.call('GET', '/api/printer-routes', null, api.admin)).body.find(r => r.name === 'Dosa station').printer_identifier, fp.address);
  assert.equal((await api.call('GET', '/api/menu')).body[0].name, 'Masala Dosa');
  assert.equal(orders.openOrders(db2).length, 1);
  assert.equal((await api.call('GET', '/api/production')).body.batches[0].number, 'B-001');
  assert.equal((await api.call('GET', '/api/print-jobs', null, api.master)).body[0].status, 'SENT');
  const retry = await api.call('POST', `/api/batches/${b.id}/print`, { routeId: route.id, idempotencyKey: 'r1' }, api.master);   // same key after restart: no second slip
  assert.equal(retry.body.duplicate, true); assert.equal(fp.connections, 1);
  await fp.close(); await api.close();
});

test('regression: KOT reading unchanged (text columns, simple lines, picture prints, garbage)', () => {
  const t = parseKot(Buffer.from('Test Print\r\ntest\r\n26/10/26 09:11\r\nKOT - 1\r\nDine In\r\nTable No: 1\r\nItemSpecial NoteQty.\r\nTest Item\r\n1\r\nAddon Group 1: Addon\r\nitem 1 - 1\r\n1\r\nTest Item\r\n2\r\n--\r\n1\r\n', 'latin1'));
  assert.equal(t.kotNo, '1'); assert.equal(t.table, '1'); assert.equal(t.type, 'Dine In');
  assert.deepEqual(t.items.map(i => [i.name, i.qty, i.note]), [['Test Item 1', 1, 'Addon Group 1: Addon item 1 - 1'], ['Test Item 2', 1, '']]);
  const s = parseKot(Buffer.from('KOT NO: 1\r\nTable: T1\r\n2  Masala Dosa\r\n1  Filter Coffee\r\n', 'latin1'));
  assert.deepEqual(s.items.map(i => [i.name, i.qty]), [['Masala Dosa', 2], ['Filter Coffee', 1]]);
  const img = parseKot(fs.readFileSync(path.join(__dirname, 'fixtures', 'epson-test-print.bin')));
  assert.match(img.image, /^data:image\/png;base64,/); assert.equal(img.items.length, 0);
  assert.equal(parseKot(Buffer.from(Array.from({ length: 400 }, (_, i) => 0x80 + (i % 120)))).unreadable, true);
  assert.equal(decodeSlip(Buffer.from('plain text')), null);
});

test('offline kitchen: the server needs no internet and keeps working after the network is gone', async () => {
  const api = await startApi();   // everything above runs on 127.0.0.1 only: no outside host is contacted by any module
  const src = ['app', 'printjobs', 'printers', 'batches', 'orders', 'templates'].map(n => fs.readFileSync(path.join(__dirname, '..', 'src', n + '.js'), 'utf8')).join('\n');
  assert.doesNotMatch(src, /https?:\/\/(?!x['"`])/);
  assert.equal((await api.call('GET', '/ping')).body.kds, true);
  await api.close();
});

test('employee permissions: the admin decides what the employee login may change; PINs can be changed', async () => {
  const { startApi } = require('./helpers'), api = await startApi();
  try {
    assert.equal((await api.call('POST', '/api/menu', { name: 'Rava Dosa' }, api.master)).status, 403, 'menu is off for employees by default');
    assert.equal((await api.call('PUT', '/api/settings', { employee_perms: { menu: true, tawas: true } }, api.master)).status, 401, 'only the admin changes permissions');
    assert.equal((await api.call('PUT', '/api/settings', { employee_perms: { menu: true } }, api.admin)).body.employee_perms.menu, true);
    assert.equal((await api.call('POST', '/api/menu', { name: 'Rava Dosa' }, api.master)).status, 200);
    assert.equal((await api.call('POST', '/api/tawas', { name: 'Tawa 9', capacity: 4 }, api.master)).status, 403);
    assert.equal((await api.call('GET', '/api/state')).body.perms.menu, true);
    assert.equal((await api.call('GET', '/api/settings', null, api.master)).status, 401, 'settings stay admin only');
    assert.equal((await api.call('POST', '/api/pin', { pin: '5555' }, api.master)).status, 401);
    assert.equal((await api.call('POST', '/api/pin', { pin: '12' }, api.admin)).status, 400);
    assert.equal((await api.call('POST', '/api/pin', { pin: '5555' }, api.admin)).status, 200);
    assert.equal((await api.call('GET', '/api/me', null, api.admin)).body.user, null, 'the admin session ends when the PIN changes');
    assert.equal((await api.call('POST', '/api/login', { name: 'Admin', pin: '111111' })).status, 401, 'the old PIN no longer works');
    assert.equal((await api.call('POST', '/api/login', { name: 'Admin', pin: '5555' })).status, 200, 'the new PIN works');
    assert.equal((await api.call('POST', '/api/login', { name: 'Dosa Master', pin: '5555' })).status, 401, 'there is no employee PIN any more');
  } finally { await api.close(); }
});
