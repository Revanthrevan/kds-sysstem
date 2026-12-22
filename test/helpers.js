const http = require('http');
const net = require('net');
const dbm = require('../src/db');
const { createApp } = require('../src/app');
const auth = require('../src/auth');
const tawas = require('../src/tawas');
const printers = require('../src/printers');
const templates = require('../src/templates');
const menu = require('../src/menu');
const { parseKot } = require('../src/kot');

function freshDb(file) {
  const db = dbm.open(file || ':memory:');
  tawas.seedDefaults(db); printers.seedRoutes(db); templates.seedDefault(db);
  dbm.setSetting(db, 'outlet_name', 'Test Outlet');
  return db;
}

async function startApi(opts = {}) {
  const db = opts.db || freshDb();
  if (!dbm.get(db, 'SELECT id FROM users LIMIT 1')) auth.seedUsers(db, { ADMIN_PIN: '111111' });
  const app = createApp(db, opts);
  const server = http.createServer((q, s) => app.handle(q, s));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { json = text; }
    return { status: r.status, body: json };
  };
  const login = async (name, pin) => (await call('POST', '/api/login', { name, pin })).body.token;
  const admin = await login('Admin', '111111'), master = undefined;   // the kitchen screens have no login
  return { db, app, call, admin, master, base, close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }) };
}

// a pretend thermal printer: records every byte it is sent
function fakePrinter(mode = 'ok') {
  const received = []; let connections = 0;
  const server = net.createServer(sock => {
    connections++;
    sock.on('data', d => { received.push(d); if (mode === 'drop') sock.resetAndDestroy(); });
    sock.on('error', () => {});
    sock.on('end', () => sock.end());
  });
  server.unref();
  return new Promise(res => server.listen(0, '127.0.0.1', () => res({
    address: `127.0.0.1:${server.address().port}`, received, get connections() { return connections; }, bytes: () => Buffer.concat(received), close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }),
  })));
}

const kotText = (kot, rows) => Buffer.from(`KOT - ${kot}\r\nToken: ${kot}\r\nDine In\r\nTable No: 1\r\nItem Special Note Qty.\r\n${rows.map(([n, note, q]) => `${n}\r\n${note || '--'}\r\n${q}`).join('\r\n')}\r\n`, 'latin1');

// seed: menu + one order, returns ids
function seedOrder(db, items = [['Masala Dosa', '', 3], ['Plain Dosa', 'No oil', 2]], kot = 1) {
  for (const n of ['Masala Dosa', 'Plain Dosa', 'Onion Dosa']) if (!dbm.get(db, 'SELECT id FROM menu_items WHERE name = ?', n)) menu.saveMenuItem(db, 't', { name: n, modifiers: ['No oil', 'Extra butter'] });
  return require('../src/orders').ingest(db, parseKot(kotText(kot, items)));
}

module.exports = { freshDb, startApi, fakePrinter, kotText, seedOrder };
