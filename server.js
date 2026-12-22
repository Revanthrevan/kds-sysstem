// Smash Board: KDS + dosa production slips. Run:  node server.js   (or double-click start.bat)
const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const db_ = require('./src/db');
const { createApp } = require('./src/app');
const { parseKot } = require('./src/kot');
const auth = require('./src/auth');
const tawas = require('./src/tawas');
const printers = require('./src/printers');
const templates = require('./src/templates');
const screens = require('./src/screens');

const KOT_PORT = +process.env.KOT_PORT || 9100;
const HTTP_PORT = +process.env.HTTP_PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

function boot(file) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = db_.open(file || path.join(DATA_DIR, 'smash.db'));
  tawas.seedDefaults(db); printers.seedRoutes(db); templates.seedDefault(db);
  if (db_.getSetting(db, 'outlet_name') === null) db_.setSetting(db, 'outlet_name', 'Dakshin Thindi');
  return db;
}

const fail = (port, what) => e => { console.error(e.code === 'EADDRINUSE'
  ? `\nCannot start: port ${port} (${what}) is already used by another program.\nClose any other black window running this program, or end "Node.js JavaScript Runtime" in Task Manager, then start again.\n`
  : `\nCannot start (${what}): ${e.message}\n`); process.exit(1); };

function start() {
  const db = boot();
  const pins = auth.seedUsers(db);
  const app = createApp(db, { kotPort: KOT_PORT, httpPort: HTTP_PORT });
  try { require('./src/batches').autoAssign(db); } catch (e) { console.error('auto-assign:', e.message); }
  const captures = path.join(DATA_DIR, 'captures'); fs.mkdirSync(captures, { recursive: true });

  setInterval(() => app.send('ping', 1), 10000);
  setInterval(() => { try { app.autoDispatch(); } catch (e) { console.error('auto-dispatch:', e.message); } }, 5000);

  // Petpooja prints KOTs to this "network printer": read here, shown on the board, and (if enabled) forwarded byte for byte to the printer on this PC.
  net.createServer(sock => {
    const chunks = []; let done = false, idle;
    const flush = () => {
      if (done) return; done = true; clearTimeout(idle);
      const buf = Buffer.concat(chunks);
      if (!buf.length) return;
      fs.writeFileSync(path.join(captures, `${Date.now()}.bin`), buf);
      try {
        const o = app.onKot(parseKot(buf), buf);
        console.log(o ? `KOT #${o.id}: ${o.items.length} items` : `Ignored a print that is not a KOT (${buf.length} bytes, kept in captures)`);
      } catch (e) { console.error('Could not store a KOT:', e.message); }
    };
    sock.on('data', d => { chunks.push(d); clearTimeout(idle); idle = setTimeout(flush, 1500); });
    sock.on('end', flush); sock.on('close', flush);
    sock.on('error', e => console.error('KOT socket error:', e.message));
  }).on('error', fail(KOT_PORT, 'KOT listener')).listen(KOT_PORT, () => console.log(`KOT listener on :${KOT_PORT} (captured KOTs can be forwarded to this PC's printer: Settings > Printer Configuration)`));

  http.createServer((req, res) => app.handle(req, res)).on('error', fail(HTTP_PORT, 'screen page')).listen(HTTP_PORT, () => {
    const ips = screens.lanIps();
    const moved = screens.checkIp(db, ips);
    console.log(`\nSMASH BOARD on this PC:  http://localhost:${HTTP_PORT}`);
    console.log(`THIS PC'S IP ADDRESS:    ${ips.join('  or  ') || '(not found)'}`);
    console.log(`  -> other screens:      http://${ips[0] || '<ip>'}:${HTTP_PORT}`);
    console.log(`  -> Petpooja "kds" printer port: ${ips[0] || '<ip>'}, Raw, ${KOT_PORT}, driver Generic / Text Only\n`);
    if (moved) console.log(`!! THIS PC'S ADDRESS CHANGED from ${moved.from} to ${moved.to}.\n   Update the Petpooja "kds" printer and the TV link, or orders will not arrive. See Settings > Screens.\n`);
    // can this PC make the spoken announcement for TVs that cannot speak? Say so now, with the reason, instead of failing later
    if (app.voice.available()) app.voice.selfTest().then(r => console.log(r.ok ? `TV voice: OK (${r.method}, first sentence took ${(r.ms / 1000).toFixed(1)} s)\n` : `!! TV VOICE DOES NOT WORK ON THIS PC: ${r.error}\n   Run test-voice.bat and send a photo of its result.\n`));
    if (pins) {
      console.log('FIRST RUN: write this PIN down. It is shown only once.');
      console.log(`  Admin PIN (settings, templates, printers): ${pins.admin}`);
      console.log('  The kitchen screens need no PIN. Forgot the Admin PIN? Run reset-pin.bat\n');
    }
  });
}

if (require.main === module) start();
module.exports = { boot, start };
