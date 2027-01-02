const test = require('node:test');
const assert = require('node:assert/strict');
const screens = require('../src/screens');
const display = require('../src/display');
const { startApi, freshDb, seedOrder } = require('./helpers');

test('lanIps: shop network first, loopback / self-assigned / IPv6 ignored', () => {
  const nets = { lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], vb: [{ address: '172.20.1.5', family: 'IPv4', internal: false }],
    wifi: [{ address: '192.168.1.176', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }], bad: [{ address: '169.254.9.9', family: 'IPv4', internal: false }] };
  assert.deepEqual(screens.lanIps(nets), ['192.168.1.176', '172.20.1.5']);
  assert.deepEqual(screens.lanIps({}), []);
});

test('checkIp: remembers the address, warns when it changes, clears when the old one returns or the admin acknowledges', async () => {
  const db = freshDb();
  assert.equal(screens.checkIp(db, ['192.168.1.176']), null);                  // first start: just remember it
  assert.equal(screens.checkIp(db, ['192.168.1.176', '10.0.0.4']), null);      // an extra adapter is not a change
  const a = screens.checkIp(db, ['192.168.1.200']);
  assert.equal(a.from, '192.168.1.176'); assert.equal(a.to, '192.168.1.200');
  assert.equal(screens.checkIp(db, ['192.168.1.200']).to, '192.168.1.200');    // stays until dealt with
  assert.equal(screens.checkIp(db, ['192.168.1.176']), null);                  // the old address is back: nothing to fix
  screens.checkIp(db, ['192.168.1.50']);
  require('../src/db').setSetting(db, 'direct_pos_at', Date.now());            // another PC prints to this one
  assert.ok(screens.info(db, { ips: ['192.168.1.50'], httpPort: 3000, kotPort: 9100 }).ip_alert);
  screens.ackIpAlert(db, 'Admin');
  assert.equal(screens.info(db, { ips: ['192.168.1.50'], httpPort: 3000, kotPort: 9100 }).ip_alert, null);
});

test('screens api: admin only, shows the address, last order and connected TVs', async () => {
  const api = await startApi({ ips: () => ['192.168.1.176'], httpPort: 3000, kotPort: 9100 });
  assert.equal((await api.call('GET', '/api/screens')).status, 401);
  assert.equal((await api.call('GET', '/api/screens', null, api.master)).status, 401);
  let r = (await api.call('GET', '/api/screens', null, api.admin)).body;
  assert.deepEqual(r.ips, ['192.168.1.176']); assert.equal(r.http_port, 3000); assert.equal(r.kot_port, 9100);
  assert.equal(r.last_kot_at, null); assert.equal(r.kots_today, 0); assert.equal(r.tv_connected, 0);
  seedOrder(api.db);
  r = (await api.call('GET', '/api/screens', null, api.admin)).body;
  assert.ok(r.last_kot_at > 0); assert.equal(r.kots_today, 1);
  await api.close();
});

test('the TV is counted when it opens the live feed with role=tv', async () => {
  const http = require('http');
  const api = await startApi({ ips: () => ['192.168.1.176'] });
  const port = (await new Promise(res => { const s = http.createServer((q, r) => api.app.handle(q, r)).listen(0, '127.0.0.1', () => res(s)); }));
  const p = port.address().port, open = role => new Promise(res => http.get(`http://127.0.0.1:${p}/events${role ? '?role=' + role : ''}`, r => { r.once('data', () => res(r)); }));
  const tv = await open('tv'), kitchen = await open();
  const r = (await api.call('GET', '/api/screens', null, api.admin)).body;
  assert.equal(r.tv_connected, 1); assert.equal(r.screens_connected, 1);
  tv.destroy(); kitchen.destroy(); port.closeAllConnections(); port.close(); await api.close();
});

test('display: wait for a new order, wait chip setting, restart id for the TV', async () => {
  const api = await startApi();
  const idle = (await api.call('GET', '/api/eta')).body;
  assert.ok(idle.wait_minutes >= 2 && idle.wait_minutes <= 8, 'idle wait ' + idle.wait_minutes); assert.ok(idle.boot > 0);
  for (let i = 1; i <= 25; i++) seedOrder(api.db, [['Masala Dosa', '', 2]], i);
  const busy = (await api.call('GET', '/api/eta')).body;
  assert.ok(busy.wait_minutes > idle.wait_minutes, `busy ${busy.wait_minutes} vs idle ${idle.wait_minutes}`);
  assert.equal(busy.boot, idle.boot);
  let c = (await api.call('GET', '/api/display')).body;
  assert.equal(c.show_wait, true);
  c = (await api.call('PUT', '/api/display', { show_wait: false }, api.admin)).body;
  assert.equal(c.show_wait, false);
  await api.close();
});

test('a new order is on the TV straight away, before anyone moves it to a tawa', async () => {
  const api = await startApi();
  await api.call('PUT', '/api/settings', { auto_assign: false }, api.admin);
  seedOrder(api.db, [['Masala Dosa', '', 3]], 41);
  assert.equal((await api.call('GET', '/api/production')).body.batches.length, 0, 'nothing is on any tawa');
  const eta = (await api.call('GET', '/api/eta')).body;
  assert.equal(eta.orders.length, 1); assert.equal(eta.orders[0].state, 'preparing'); assert.equal(eta.orders[0].label, '41');
  await api.close();
});

test('voice for several numbers and the TV sound test', async () => {
  const api = await startApi();
  let c = (await api.call('GET', '/api/display')).body;
  assert.match(c.voice.template_many, /\{n\}/);
  assert.equal((await api.call('PUT', '/api/display', { voice: { template_many: 'No number here' } }, api.admin)).status, 400);
  c = (await api.call('PUT', '/api/display', { voice: { template_many: 'Tokens {n} are ready' } }, api.admin)).body;
  assert.equal(c.voice.template_many, 'Tokens {n} are ready');
  assert.equal((await api.call('POST', '/api/display/test', {})).status, 401);
  assert.equal((await api.call('POST', '/api/display/test', {}, api.admin)).status, 200);
  await api.close();
});

test('old orders: cleared on request only, newer ones stay, and the waiting times are not touched', async () => {
  const api = await startApi(), { run, get } = require('../src/db');
  const old = seedOrder(api.db, undefined, 1), fresh = seedOrder(api.db, undefined, 2), then = Date.now() - 42 * 3600000;
  run(api.db, 'UPDATE orders SET received_at = ? WHERE id = ?', then, old.id);
  const ages = async () => (await api.call('GET', '/api/state')).body.open_by_age.map(a => a.count);
  assert.deepEqual(await ages(), [1, 1, 1, 2]);
  assert.equal((await api.call('POST', '/clear-old', {})).body.cleared, 1);
  assert.deepEqual(require('../src/orders').openOrders(api.db).map(o => o.id), [fresh.id]);
  const row = get(api.db, 'SELECT status, done_at FROM orders WHERE id = ?', old.id); assert.equal(row.status, 'done'); assert.equal(row.done_at, then);
  assert.deepEqual(await ages(), [0, 0, 0, 1]); assert.equal((await api.call('POST', '/clear-old', {})).body.cleared, 0);
  run(api.db, 'UPDATE orders SET received_at = ? WHERE id = ?', Date.now() - 45 * 60000, fresh.id); const now = seedOrder(api.db, undefined, 3);
  assert.equal((await api.call('POST', '/clear-old', { minutes: 7 })).status, 400);
  assert.equal((await api.call('POST', '/clear-old', { minutes: 60 })).body.cleared, 0); assert.equal((await api.call('POST', '/clear-old', { minutes: 30 })).body.cleared, 1);
  assert.deepEqual(require('../src/orders').openOrders(api.db).map(o => o.id), [now.id]);
  assert.equal((await api.call('POST', '/clear-old', { minutes: 0 })).body.cleared, 1, 'everything');
  await api.close();
});

test('the Android app says which version it is', async () => {
  const api = await startApi();
  await fetch(api.base + '/ping?app=1.2&role=tv&turned=0'); await fetch(api.base + '/ping?app=<b>&role=tv');
  assert.deepEqual((await api.call('GET', '/api/screens', null, api.admin)).body.apps, [{ version: '1.2', role: 'tv', turned: false }]);
  await api.close();
});

test('a KOT that waited in a print queue is as old as its print; a wrong or missing time never makes a new order old', () => {
  const { printedAt } = require('../src/kot'), at = (...a) => new Date(...a).getTime(), now = at(2027, 0, 2, 15, 38);
  assert.equal(printedAt(['KOT - 5', '02/01/27 12:10'], now), at(2027, 0, 2, 12, 10));
  assert.equal(printedAt(['01/01/27 20:15'], now), at(2027, 0, 1, 20, 15), 'yesterday');
  assert.equal(printedAt(['02/01/27 03:35 PM'], now), now, 'just now'); assert.equal(printedAt(['02/01/2027 11:05 AM'], now), at(2027, 0, 2, 11, 5));
  assert.equal(printedAt(['02/01/27 03:36'], now), now, 'a 12-hour clock without PM');
  for (const odd of ['02/01/27 15:34', '02/01/27 18:00', '01/02/27 15:00', '12/12/26 10:00', '31/02/27 10:00', '02/01/27 25:99', 'Masala Dosa']) assert.equal(printedAt([odd], now), now, odd);
});

test('orders nobody finished: cleared by themselves when switched on, but never a new one, whatever its clock says', async () => {
  const api = await startApi(), { run } = require('../src/db'), orders = require('../src/orders'), ids = () => orders.openOrders(api.db).map(o => o.id);
  const [old, held, skewed, fresh] = [1, 2, 3, 4].map(k => seedOrder(api.db, undefined, k).id), HOUR = 3600000, then = Date.now() - 4 * HOUR;
  run(api.db, 'UPDATE orders SET received_at = ?, arrived_at = ? WHERE id IN (?, ?)', then, then, old, held); run(api.db, 'UPDATE orders SET held = 1 WHERE id = ?', held);
  run(api.db, 'UPDATE orders SET received_at = ? WHERE id = ?', then, skewed);
  api.app.autoDispatch(); assert.deepEqual(ids(), [old, held, skewed, fresh], 'off at first');
  assert.equal((await api.call('PUT', '/api/display', { auto_clear_minutes: 5 }, api.admin)).status, 400);
  assert.equal((await api.call('PUT', '/api/display', { auto_clear_minutes: 180 }, api.admin)).status, 200);
  api.app.autoDispatch(); assert.deepEqual(ids(), [held, skewed, fresh]);
  await api.close();
});

test('open orders saved by an older version get the time on their KOT', () => {
  const { freshDb } = require('./helpers'), { run, get } = require('../src/db'), orders = require('../src/orders'), db = freshDb();
  const o = seedOrder(db, undefined, 1), now = new Date(2027, 0, 2, 15, 0).getTime();
  run(db, 'UPDATE orders SET received_at = ?, arrived_at = NULL, source_lines = ? WHERE id = ?', now, JSON.stringify(['02/01/27 10:30']), o.id);
  orders.fixTimes(db); orders.fixTimes(db);
  const r = get(db, 'SELECT received_at, arrived_at FROM orders WHERE id = ?', o.id); assert.equal(r.received_at, new Date(2027, 0, 2, 10, 30).getTime()); assert.equal(r.arrived_at, now);
});
