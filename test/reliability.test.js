// Things that used to stop orders silently: a lost second KOT, a crash on a bad address, a print loop, dosas of dispatched orders.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const http = require('http');
const { parseKot, splitJobs } = require('../src/kot');
const { createKotListener } = require('../src/listener');
const rawprint = require('../src/rawprint');
const dbm = require('../src/db');
const { startApi, kotText, seedOrder } = require('./helpers');

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out'); await wait(10); } };
const K1 = kotText(1, [['Masala Dosa', '', 2]]), K2 = kotText(2, [['Plain Dosa', '', 1]]);

test('two KOTs in one print job are two orders; a long KOT over two pages stays one', () => {
  const parts = splitJobs(Buffer.concat([K1, Buffer.from('\f'), K2, Buffer.from('\f')]));
  assert.deepEqual(parts.map(p => parseKot(p).kotNo), ['1', '2']);
  assert.deepEqual(parseKot(parts[1]).items, [{ qty: 1, name: 'Plain Dosa', note: '' }]);
  const long = Buffer.concat([K1, Buffer.from('\fOnion Dosa\r\n--\r\n3\r\n')]);
  assert.equal(splitJobs(long).length, 1); assert.ok(splitJobs(long)[0].equals(long), 'the bytes are not touched');
  assert.equal(parseKot(long).items.length, 2);
});

test('listener: a second KOT on the same connection is not lost', async () => {
  const jobs = [], srv = createKotListener(b => jobs.push(b), { idleMs: 40 });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const s = net.connect(srv.address().port, '127.0.0.1');
  try {
    s.write(K1); await until(() => jobs.length === 1);
    s.write(K2); await until(() => jobs.length === 2);
    s.end(); await wait(80);
    assert.deepEqual(jobs.map(b => parseKot(b).kotNo), ['1', '2']);
  } finally { s.destroy(); srv.close(); }
});

test('listener: an error while handling one job does not stop the next', async () => {
  const jobs = [], errors = [], srv = createKotListener(b => { jobs.push(b); if (jobs.length === 1) throw new Error('disk full'); }, { idleMs: 40, onError: e => errors.push(e.message) });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const send = b => net.connect(srv.address().port, '127.0.0.1').end(b);
  try { send(K1); await until(() => jobs.length === 1); send(K2); await until(() => jobs.length === 2); assert.deepEqual(errors, ['disk full']); } finally { srv.close(); }
});

test('a malformed address answers 400 instead of stopping the program', async () => {
  const api = await startApi(), u = new URL(api.base);
  const status = await new Promise((res, rej) => http.get({ host: u.hostname, port: u.port, path: '//' }, r => { r.resume(); res(r.statusCode); }).on('error', rej));
  assert.equal(status, 400);
  assert.equal((await api.call('GET', '/ping')).status, 200);
  assert.equal((await api.call('POST', '/api/login', {})).status, 401);
  await api.close();
});

test('KOT printing: when the default printer is Smash Board itself there is one order and a clear error', async () => {
  let sent = 0, api;
  api = await startApi({ kotPrinter: async (cfg, raw) => { if (++sent > 5) return; const b = rawprint.prepare(raw, cfg); api.app.onKot(parseKot(b), b); } });
  await api.call('PUT', '/api/kot-print', { enabled: true }, api.admin);
  api.app.onKot(parseKot(K1), K1); await wait(30);
  assert.equal(dbm.get(api.db, 'SELECT COUNT(*) AS n FROM orders').n, 1); assert.equal(sent, 1);
  const last = (await api.call('GET', '/api/kot-print')).body.last;
  assert.equal(last.ok, false); assert.match(last.error, /default printer/i);
  await api.close();
});

test('Screens & Connection says what happened to the last print', async () => {
  const api = await startApi(), last = async () => (await api.call('GET', '/api/screens', null, api.admin)).body.last_print;
  const print = b => api.app.onKot(parseKot(b), b);
  assert.equal(await last(), null);
  print(Buffer.from('Windows Printer Test Page\r\n')); assert.equal((await last()).result, 'not_kot');
  print(K1); assert.equal((await last()).result, 'order');
  print(Buffer.from('\f')); assert.equal((await last()).result, 'order', 'the empty page after a KOT says nothing');
  print(K1); assert.equal((await last()).result, 'repeat');
  await api.call('PUT', '/api/order-source', { source: 'webhook' }, api.admin);
  print(K2); assert.equal((await last()).result, 'source');
  await api.close();
});

test('a dispatched order leaves the batches that have not started; recall brings it back', async () => {
  const api = await startApi(), open = async () => (await api.call('GET', '/api/production')).body.batches.filter(b => b.status === 'PLANNED').reduce((n, b) => n + b.total, 0);
  const a = seedOrder(api.db, [['Masala Dosa', '', 5]], 1); seedOrder(api.db, [['Plain Dosa', '', 2]], 2);
  await api.call('POST', '/api/batches/auto-assign'); assert.equal(await open(), 7);
  await api.call('POST', '/done?id=' + a.id); assert.equal(await open(), 2);
  await api.call('POST', '/recall?id=' + a.id); assert.equal(await open(), 7, 'not ready yet: it must be cooked');
  await api.call('POST', '/ready?id=' + a.id); await api.call('POST', '/done?id=' + a.id);
  await api.call('POST', '/recall?id=' + a.id); assert.equal(await open(), 2, 'already ready: it is not cooked twice');
  await api.call('POST', `/item?id=${a.id}&i=0&ready=0`); assert.equal(await open(), 7, 'switched off: cook it again');
  dbm.run(api.db, 'UPDATE orders SET ready_at = 1 WHERE id = ?', a.id);
  assert.deepEqual(api.app.autoDispatch(), [a.id]); assert.equal(await open(), 2, 'automatic dispatch too');
  await api.close();
});

test('a dosa already cooking stays in its batch when the order is dispatched', async () => {
  const api = await startApi(), a = seedOrder(api.db, [['Masala Dosa', '', 5]], 1);
  await api.call('POST', '/api/batches/auto-assign');
  const b = (await api.call('GET', '/api/production')).body.batches[0], tawa = (await api.call('GET', '/api/tawas')).body.find(t => t.active);
  assert.equal((await api.call('POST', `/api/batches/${b.id}/begin`, { tawa_id: tawa.id })).status, 200);
  await api.call('POST', '/done?id=' + a.id);
  assert.equal((await api.call('GET', '/api/production')).body.batches[0].total, 5);
  await api.close();
});

test('adding a dosa to the menu puts the orders already waiting for it into a batch', async () => {
  const api = await startApi(), raw = kotText(1, [['Ghee Dosa', '', 3]]);
  api.app.onKot(parseKot(raw), raw);
  assert.equal((await api.call('GET', '/api/production')).body.batches.length, 0);
  assert.equal((await api.call('POST', '/api/menu', { name: 'Ghee Dosa' }, api.admin)).status, 200);
  assert.equal((await api.call('GET', '/api/production')).body.batches[0].total, 3);
  await api.close();
});
