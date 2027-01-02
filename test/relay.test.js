// The second POS: finds the main PC by itself, keeps KOTs until they are delivered, and follows a main PC that gets a new address.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { createApp } = require('../src/app');
const { getSetting, setSetting } = require('../src/db');
const finder = require('../src/finder');
const screens = require('../src/screens');
const relays = require('../src/relay');
const { freshDb, kotText } = require('./helpers');

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) throw new Error('timed out: ' + fn); await wait(20); } };
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const numbers = db => require('../src/orders').openOrders(db).map(o => o.kotNo);
const dirs = []; test.after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

// a main PC at an address of this computer (127.0.0.x are all its own)
async function mainPc(host, port, db = freshDb(), handle) {
  const app = createApp(db, { ips: () => [host] }), server = http.createServer(handle || ((q, s) => app.handle(q, s)));
  await new Promise(r => server.listen(port, host, r));
  return { db, app, server, stop: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}
function second(httpPort, options = {}) {
  const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')); dirs.push(dir); const logs = [];
  return Object.assign(relays.create({ dir, httpPort, addresses: () => ['127.0.0.2', '127.0.0.3', '127.0.0.4', '127.0.0.5'], retryMs: 60, log: t => logs.push(t), ...options }), { dir, logs });
}

test('a KOT of the second POS reaches the main PC, which was found without an address', async () => {
  const port = await freePort(), main = await mainPc('127.0.0.3', port), pos = second(port);
  try {
    pos.add(kotText(11, [['Masala Dosa', '', 2]])); pos.add(kotText(12, [['Plain Dosa', '', 1]]));
    await until(() => numbers(main.db).length === 2);
    assert.deepEqual(numbers(main.db), ['11', '12'], 'in the order they were printed');
    await until(() => !pos.waiting().length); assert.equal(pos.host(), '127.0.0.3');
  } finally { pos.close(); await main.stop(); }
});

test('the main PC gets a new address: the next KOT follows it, and the board is recognised among others', async () => {
  const port = await freePort(), main = await mainPc('127.0.0.3', port), pos = second(port, { configured: '127.0.0.3' });
  let moved, other;
  try {
    pos.add(kotText(21, [['Masala Dosa', '', 1]])); await until(() => numbers(main.db).length === 1);
    await main.stop();
    other = await mainPc('127.0.0.2', port); moved = await mainPc('127.0.0.5', port, main.db);
    pos.add(kotText(22, [['Plain Dosa', '', 1]]));
    await until(() => numbers(main.db).length === 2);
    assert.equal(pos.host(), '127.0.0.5'); assert.equal(numbers(other.db).length, 0, 'never to a different Smash Board');
  } finally { pos.close(); await Promise.all([moved, other].filter(Boolean).map(m => m.stop())); }
});

test('the main PC is off: the KOT is kept, also over a restart of the second POS, and arrives once', async () => {
  const port = await freePort(), db = freshDb(); let pos = second(port), main;
  try {
    pos.add(kotText(31, [['Masala Dosa', '', 1]])); await wait(300); assert.equal(pos.waiting().length, 1);
    pos.close(); pos = second(port, { dir: pos.dir }); pos.pump(); await wait(200); assert.equal(pos.waiting().length, 1);
    main = await mainPc('127.0.0.4', port, db);
    await until(() => numbers(db).length === 1); await wait(200); assert.deepEqual(numbers(db), ['31']); assert.equal(pos.waiting().length, 0);
  } finally { pos.close(); if (main) await main.stop(); }
});

test('the answer got lost: the same KOT handed over twice is one order, even much later', async () => {
  const port = await freePort(), main = await mainPc('127.0.0.3', port), send = (name, headers = {}) => fetch(`http://127.0.0.3:${port}/kot`, { method: 'POST', body: kotText(41, [['Masala Dosa', '', 1]]), headers: { ...(name ? { 'x-smash-kot': name } : {}), ...headers } });
  try {
    assert.equal((await send('1700000000000-000001-abcd.kot')).status, 200);
    main.app.receive(kotText(40, [['Plain Dosa', '', 1]]));
    assert.equal((await send('1700000000000-000001-abcd.kot')).status, 200); assert.deepEqual(numbers(main.db), ['41', '40']);
    assert.equal((await send(null)).status, 403, 'a web page cannot send one');
    const pre = await fetch(`http://127.0.0.3:${port}/kot`, { method: 'OPTIONS' }); assert.doesNotMatch(pre.headers.get('access-control-allow-headers'), /smash/);
  } finally { await main.stop(); }
});

test('an older main PC without /kot gets the KOT over the printer port', async () => {
  const port = await freePort(), got = [], printer = net.createServer(s => { const b = []; s.on('data', d => b.push(d)); s.on('end', () => got.push(Buffer.concat(b))); });
  await new Promise(r => printer.listen(0, '127.0.0.3', r));
  const main = await mainPc('127.0.0.3', port, undefined, (q, s) => { if (q.url === '/ping') return s.end('{"kds":true,"prints":0,"version":"1.5.0"}'); s.statusCode = 404; s.end('{}'); }), pos = second(port, { kotPort: printer.address().port });
  try {
    const kot = kotText(51, [['Masala Dosa', '', 1]]); pos.add(kot);
    await until(() => got.length === 1); assert.ok(got[0].equals(kot), 'unchanged'); await until(() => !pos.waiting().length);
  } finally { pos.close(); printer.close(); await main.stop(); }
});

test('one print the main PC refuses does not hold up the others, and a KOT from yesterday is dropped', async () => {
  const port = await freePort(), got = [];
  const main = await mainPc('127.0.0.3', port, undefined, (q, s) => { if (q.url === '/ping') return s.end('{"kds":true,"id":"a"}'); const b = []; q.on('data', d => b.push(d)).on('end', () => { const t = Buffer.concat(b).toString(); if (t === 'bad') s.statusCode = 500; else got.push(t); s.end('{}'); }); });
  const pos = second(port); fs.writeFileSync(path.join(pos.dir, 'waiting', `${Date.now() - 13 * 3600000}-000001-aaaa.kot`), 'yesterday');
  try {
    pos.add(Buffer.from('\r\n\f'));                 // the blank page Windows sends after a print is nothing to keep
    pos.add(Buffer.from('bad')); pos.add(Buffer.from('good'));
    await until(() => got.length === 1); assert.deepEqual(got, ['good']); assert.equal(pos.waiting().length, 0);
    assert.equal(fs.readdirSync(path.join(pos.dir, 'waiting')).filter(f => f.endsWith('.refused')).length, 1);
  } finally { pos.close(); await main.stop(); }
});

test('the board opens on the second POS, with the live feed; without a main PC it says so', async () => {
  const port = await freePort(), pos = second(port), front = http.createServer(pos.handle); let main;
  await new Promise(r => front.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${front.address().port}`, page = () => fetch(base + '/?app=1', { headers: { accept: 'text/html' } }).then(r => r.text());
  try {
    assert.match(await page(), /Looking for the main PC/); assert.equal((await fetch(base + '/api/state')).status, 502);
    main = await mainPc('127.0.0.4', port); assert.equal(await pos.watch(), '127.0.0.4');
    assert.match(await page(), /New orders|main\.js/);
    const ping = await (await fetch(base + '/ping')).json(); assert.equal(ping.relay, true); assert.equal(ping.main, '127.0.0.4'); assert.equal(await finder.ask('127.0.0.1', { port: front.address().port }), null, 'it is not taken for a main PC');
    const feed = http.get(base + '/events'); let text = ''; feed.on('error', () => {}); feed.on('response', r => r.on('data', d => { text += d; }).on('error', () => {}));
    await until(() => /event: init/.test(text)); main.app.receive(kotText(61, [['Masala Dosa', '', 1]])); await until(() => /event: order/.test(text));
    feed.destroy(); await until(() => main.app.clients.size === 0);
    await main.stop(); main = null; assert.match(await page(), /Looking for the main PC/);
  } finally { pos.close(); front.closeAllConnections(); front.close(); if (main) await main.stop(); }
});

test('the address warning: only for a printer on another PC, gone when its KOT arrives or the second POS finds this PC by itself', async () => {
  const db = freshDb(), now = Date.now(), own = ['192.168.0.127']; setSetting(db, 'lan_ip', '192.168.0.173');
  screens.checkIp(db, own); assert.equal(screens.ipAlert(db), null, 'this PC prints to itself, the app searches: nothing to do');
  screens.kotFrom(db, '::ffff:127.0.0.1', own); screens.kotFrom(db, '192.168.0.127', own); assert.equal(getSetting(db, 'direct_pos_at', null), null);
  setSetting(db, 'direct_pos_at', now - 3600000); assert.equal(screens.ipAlert(db).to, '192.168.0.127');
  assert.equal(screens.ipAlert(db, now + 8 * 86400000), null, 'not for ever');
  screens.kotFrom(db, '::ffff:192.168.0.50', own); assert.equal(screens.ipAlert(db), null); assert.ok(getSetting(db, 'direct_pos_at', 0) >= now);
  screens.checkIp(db, ['192.168.0.9']); assert.ok(screens.ipAlert(db)); screens.kotFromRelay(db); assert.equal(screens.ipAlert(db), null);
});

test('neighbours: the networks of this PC, each once, no virtual or public ones', () => {
  const n = finder.neighbours({ a: [{ address: '192.168.0.127', family: 'IPv4', internal: false }, { address: '192.168.0.9', family: 'IPv4', internal: false }], b: [{ address: '169.254.1.1', family: 'IPv4', internal: false }, { address: '8.8.8.8', family: 'IPv4', internal: false }], lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] });
  assert.equal(n.length, 254); assert.equal(n[0], '192.168.0.1'); assert.ok(n.includes('192.168.0.127'));
});
