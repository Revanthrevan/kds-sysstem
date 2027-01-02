// The second POS. Windows prints to 127.0.0.1, which never changes; this program finds the main PC by itself and hands every KOT over.
// A KOT is kept on disk until the main PC has confirmed it, so a restart, a new address or a main PC that is off loses nothing.
// The kitchen board opens here too (http://localhost:3100): every page is passed on to the main PC.
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const finder = require('./finder');
const updates = require('./updates');
const { createKotListener } = require('./listener');

const KEEP_MS = 12 * 3600000, BIGGEST = 4 * 1024 * 1024, TRIES = 5;      // a KOT from last night is no order any more
const WAITING = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="5"><title>Smash Board</title>'
  + '<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0 20px;text-align:center}h1{font-size:28px;margin:0 0 8px}p{margin:0;opacity:.75}</style>'
  + '<h1>Looking for the main PC</h1><p>Is the main PC on, and are both PCs on the same network?<br>This page opens the board by itself. KOTs are kept until then.</p></html>';

function create({ dir, configured = '', httpPort = 3100, kotPort = 9100, addresses = finder.neighbours, keepMs = KEEP_MS, retryMs = 5000, log = console.log }) {
  const queue = path.join(dir, 'waiting'), memory = path.join(dir, 'main.json');
  fs.mkdirSync(queue, { recursive: true });
  const typed = configured && configured !== 'auto' ? configured : null;
  let known = {}; try { known = JSON.parse(fs.readFileSync(memory, 'utf8')) || {}; } catch (e) { /* first start */ }
  let host = null, looking = null, pumping = false, timer = null, count = 0, lastJob = Date.now(), several = false, closed = false;
  const failures = new Map();

  // ---- where is the main PC? ----
  function use(board) {
    if (board.host !== known.host || board.id !== known.id) {
      log(`The main PC is at ${board.host}`); known = { host: board.host, id: board.id };
      try { fs.writeFileSync(memory, JSON.stringify(known)); } catch (e) { log('Could not remember the address: ' + e.message); }
    }
    several = false; host = board.host; return host;
  }
  async function look() {
    for (const a of new Set([known.host, typed])) {
      const b = a && await finder.ask(a, { port: httpPort });
      if (b && (!known.id || !b.id || b.id === known.id)) return use(b);
    }
    const found = await finder.search(addresses(), { port: httpPort });
    const same = found.find(b => known.id && b.id === known.id) || (found.length === 1 ? found[0] : found.find(b => b.host === typed));
    if (same) return use(same);
    if (found.length > 1 && !several) { several = true; log(`More than one Smash Board answers: ${found.map(b => b.host).join(', ')}. Install this PC again as Second POS and type the address of the main PC.`); }
    host = null; return null;
  }
  const locate = () => looking || (looking = look().finally(() => { looking = null; }));

  // ---- KOTs on their way ----
  const waiting = () => { try { return fs.readdirSync(queue).filter(f => f.endsWith('.kot')).sort(); } catch (e) { return []; } };
  function add(buf) {
    if (buf.length < 8 && !/[!-~]/.test(buf.toString('latin1'))) return;      // the blank page Windows sends after a print
    lastJob = Date.now();
    if (buf.length > BIGGEST) return log(`Ignored a print of ${buf.length} bytes: too big for a KOT`);
    const name = `${lastJob}-${String(++count).padStart(6, '0')}-${crypto.randomBytes(4).toString('hex')}.kot`, part = path.join(queue, name + '.part');
    fs.writeFileSync(part, buf); fs.renameSync(part, path.join(queue, name));
    pump();
  }
  // true: the main PC has it. An older Smash Board (before 1.6) has no /kot: it gets the KOT like from a printer.
  function hand(to, name, buf) {
    return new Promise(done => {
      const req = http.request({ host: to, port: httpPort, path: '/kot', method: 'POST', agent: false, timeout: 15000, headers: { 'content-type': 'application/octet-stream', 'content-length': buf.length, 'x-smash-kot': name } }, res => {
        res.resume(); res.on('end', () => done(res.statusCode === 404 ? print(to, buf) : res.statusCode === 200)); res.on('error', () => done(false));
      });
      req.on('timeout', () => req.destroy()); req.on('error', () => done(false)); req.end(buf);
    });
  }
  const print = (to, buf) => new Promise(done => {
    const s = net.connect(kotPort, to); s.setTimeout(15000, () => s.destroy(new Error('timeout')));
    s.on('error', () => done(false)); s.on('close', bad => done(!bad)); s.on('connect', () => s.end(buf)); s.resume();
  });
  async function pump() {
    if (pumping || closed) return;
    pumping = true; clearTimeout(timer); timer = null;
    try {
      let misses = 0;
      for (let name; !closed && (name = waiting()[0]);) {
        const file = path.join(queue, name);
        if (Date.now() - parseInt(name, 10) > keepMs) { log(`A KOT waited too long for the main PC and was dropped (${name})`); fs.rmSync(file, { force: true }); continue; }
        if (!host && !(await locate())) break;
        if (await hand(host, name, fs.readFileSync(file))) { fs.rmSync(file, { force: true }); failures.delete(name); misses = 0; log(`KOT handed to the main PC (${host})`); continue; }
        const answers = await finder.ask(host, { port: httpPort });
        if (answers) {                                              // it is there, but refuses this one: one bad print must not hold up the others
          const n = (failures.get(name) || 0) + 1; failures.set(name, n);
          if (n >= TRIES) { log(`The main PC refuses a print. Kept as ${name}.refused`); fs.renameSync(file, file + '.refused'); failures.delete(name); continue; }
          break;
        }
        host = null; if (++misses > 1) break;                      // look for it once at once, then every few seconds
      }
    } catch (e) { log('KOT: ' + e.message); }
    finally { pumping = false; if (!closed && waiting().length) { timer = setTimeout(pump, retryMs); timer.unref(); } }
  }

  // every now and then, so that the board opens and the next KOT leaves without a search
  async function watch() {
    if (host && await finder.ask(host, { port: httpPort })) return host;
    if (host && await finder.ask(host, { port: httpPort, ms: 6000 })) return host;
    host = null; const h = await locate(); if (h) pump(); return h;
  }

  // ---- the page: everything is passed on, also the live feed ----
  function handle(req, res) {
    if (req.url.split('?')[0] === '/ping') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ kds: true, relay: true, main: host, waiting: waiting().length, version: updates.VERSION })); }
    const absent = () => {
      if (res.headersSent) return res.destroy();
      const page = req.method === 'GET' && /text\/html/.test(req.headers.accept || '');
      res.writeHead(page ? 200 : 502, { 'Content-Type': page ? 'text/html; charset=utf-8' : 'text/plain', 'Cache-Control': 'no-store' }); res.end(page ? WAITING : 'The main PC does not answer');
    };
    if (!host) { locate().catch(() => {}); return absent(); }
    const up = http.request({ host, port: httpPort, path: req.url, method: req.method, headers: { ...req.headers, host: `${host}:${httpPort}` }, agent: false }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); r.on('error', () => res.destroy()); });
    up.on('error', absent); res.on('close', () => up.destroy()); req.pipe(up);
  }

  return { add, handle, watch, pump, waiting, host: () => host, lastJob: () => lastJob, close: () => { closed = true; clearTimeout(timer); } };
}

function start({ dir, configured, httpPort, kotPort, fail }) {
  const relay = create({ dir: path.join(dir, 'relay'), configured });
  const updater = updates.create(), bad = e => console.error('update:', e.message), tick = () => updater.tick({ auto: true, lastActivity: relay.lastJob() });
  // only this PC may use it: other devices must find the main PC, not this one
  createKotListener(buf => relay.add(buf), { onError: e => console.error('Could not read a KOT:', e.message) }).on('error', fail(kotPort, 'KOT listener')).listen(kotPort, '127.0.0.1');
  http.createServer(relay.handle).on('error', fail(httpPort, 'screen page')).listen(httpPort, '127.0.0.1', () => console.log(`SMASH BOARD, second POS: KOTs from this PC go to the main PC. Looking for it${configured && configured !== 'auto' ? `, first at ${configured}` : ''}...`));
  const again = () => relay.watch().catch(e => console.error(e.message)).then(h => setTimeout(again, h ? 10000 : 20000)); again(); relay.pump();
  if (updater.supported) { const look = () => updater.check().then(tick).catch(bad); setTimeout(look, 20000); setInterval(look, 3 * 3600000); setInterval(() => tick().catch(bad), 60000); }
}

module.exports = { create, start };
