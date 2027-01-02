// Smash Board: KDS + dosa production slips. Run:  node server.js   (or double-click start.bat)
const http = require('http');
const fs = require('fs');
const path = require('path');
const db_ = require('./src/db');
const { createApp } = require('./src/app');
const { createKotListener } = require('./src/listener');
const auth = require('./src/auth');
const tawas = require('./src/tawas');
const printers = require('./src/printers');
const templates = require('./src/templates');
const screens = require('./src/screens');

const KOT_PORT = +process.env.KOT_PORT || 9100;
const HTTP_PORT = +process.env.HTTP_PORT || 3000;
const BIND = process.env.BIND_ADDRESS || undefined;      // only for tests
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
  const captures = path.join(DATA_DIR, 'captures'); fs.mkdirSync(captures, { recursive: true });
  let copies = 0;                                  // two POS PCs can print in the same millisecond: every copy gets its own name
  const keepCopy = buf => { try { fs.writeFileSync(path.join(captures, `${Date.now()}-${++copies}.bin`), buf); } catch (e) { console.error('Could not keep a copy of a print:', e.message); } };   // the order matters more than the copy
  const app = createApp(db, { kotPort: KOT_PORT, httpPort: HTTP_PORT, keepCopy });

  setInterval(() => app.send('ping', 1), 10000);
  setInterval(() => { try { app.autoDispatch(); } catch (e) { console.error('auto-dispatch:', e.message); } }, 5000);

  // new versions: look soon after the start (the shop is often still quiet then) and every 3 hours; install only in a quiet half hour
  if (app.updater.supported) {
    const look = () => app.updater.check().then(app.updateTick).catch(e => console.error('update:', e.message));
    setTimeout(look, 20000); setInterval(look, 3 * 3600000); setInterval(() => app.updateTick().catch(e => console.error('update:', e.message)), 60000);
  }

  // Petpooja prints KOTs to this "network printer": read here, shown on the board, and (if enabled) forwarded byte for byte to the printer on this PC.
  createKotListener((buf, from) => app.receive(buf, from), { onError: e => console.error('Could not read a KOT:', e.message) }).on('error', fail(KOT_PORT, 'KOT listener')).listen(KOT_PORT, BIND, () => console.log(`KOT listener on :${KOT_PORT} (captured KOTs can be forwarded to this PC's printer: Settings > Printer Configuration)`));

  http.createServer((req, res) => app.handle(req, res)).on('error', fail(HTTP_PORT, 'screen page')).listen(HTTP_PORT, BIND, () => {
    const ips = screens.lanIps();
    screens.checkIp(db, ips); setInterval(() => screens.checkIp(db, screens.lanIps()), 60000);
    const moved = screens.ipAlert(db);
    console.log(`\nSMASH BOARD on this PC:  http://localhost:${HTTP_PORT}`);
    console.log(`THIS PC'S IP ADDRESS:    ${ips.join('  or  ') || '(not found)'}`);
    console.log(`  -> other screens:      http://${ips[0] || '<ip>'}:${HTTP_PORT}`);
    console.log(`  -> Petpooja "kds" printer port: ${ips[0] || '<ip>'}, Raw, ${KOT_PORT}, driver Generic / Text Only\n`);
    if (moved) console.log(`!! THIS PC'S ADDRESS CHANGED from ${moved.from} to ${moved.to}.\n   Install the newest Smash Board on the second POS (or change its printer), or its orders will not arrive.\n`);
    // can this PC make the spoken announcement for TVs that cannot speak? Say so now, with the reason, instead of failing later
    if (app.voice.available()) app.voice.selfTest().then(r => console.log(r.ok ? `TV voice: OK (${r.method}, first sentence took ${(r.ms / 1000).toFixed(1)} s)\n` : `!! TV VOICE DOES NOT WORK ON THIS PC: ${r.error}\n   Run test-voice.bat and send a photo of its result.\n`));
    if (pins) {
      console.log('FIRST RUN: write this PIN down. It is shown only once.');
      console.log(`  Admin PIN (settings, templates, printers): ${pins.admin}`);
      console.log('  The kitchen screens need no PIN. Forgot the Admin PIN? Run reset-pin.bat\n');
    }
  });
}

// written by the installer on a second POS: this PC has no board of its own and only hands its KOTs to the main PC
const SECOND = path.join(__dirname, 'second.json');
if (require.main === module) {
  if (fs.existsSync(SECOND)) require('./src/relay').start({ dir: DATA_DIR, configured: String(JSON.parse(fs.readFileSync(SECOND, 'utf8')).main || ''), httpPort: HTTP_PORT, kotPort: KOT_PORT, fail });
  else start();
}
module.exports = { boot, start };
