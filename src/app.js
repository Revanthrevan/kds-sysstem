// HTTP API + live feed. createApp(db) returns a request handler so tests can run it without opening ports.
const fs = require('fs');
const path = require('path');
const { all, get, run, getSetting, setSetting, HttpError, bad } = require('./db');
const { audit, listAudit } = require('./audit');
const auth = require('./auth');
const menu = require('./menu');
const tawas = require('./tawas');
const orders = require('./orders');
const batches = require('./batches');
const templates = require('./templates');
const printers = require('./printers');
const printjobs = require('./printjobs');
const { FIELDS, FORMATS, PAPER } = require('./fields');
const display = require('./display');
const screens = require('./screens');
const speech = require('./speech');
const updates = require('./updates');
const rawprint = require('./rawprint');
const { isKot, parseKot } = require('./kot');
const { createSpeaker } = require('./speaker');
const petpooja = require('./petpooja');
const kotslip = require('./kotslip');

const BUILD = 18;   // the pages compare this with their own number: a page newer than the running program tells the person to restart it

const OLD_MIN = [180, 60, 30, 0];   // Tools > Clear orders: older than this many minutes (0 = every open order)

function createApp(db, opts = {}) {
  const publicDir = opts.publicDir || path.join(__dirname, '..', 'public');
  const clients = new Set();
  const send = (event, data) => { const m = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(m); };
  const speaker = createSpeaker({ send, voice: () => display.config(db).voice, ...(opts.speakerClock || {}) });   // one decision for every TV
  const isReady = oid => !!(get(db, 'SELECT ready_at FROM orders WHERE id = ?', oid) || {}).ready_at;
  const labelOf = oid => { const o = orders.shape(db, oid); return o ? String(o.token || o.kotNo || o.id) : String(oid); };
  const readyVoice = (oid, was) => { if (!was && isReady(oid)) speaker.press(oid, labelOf(oid), { byReady: true }); };   // only speaks when "also announce when marked ready" is on
  const refresh = topic => send('refresh', { topic });
  const update = oid => { const o = orders.shape(db, oid); if (o && !o.done) send('update', o); };      // one order changed: every board redraws it
  const before = minutes => minutes ? Date.now() - minutes * 60000 : Number.MAX_SAFE_INTEGER;
  orders.fixTimes(db);
  const updateAll = () => send('orders', orders.openOrders(db));                                        // the menu or the tawas changed
  const deps = { send: opts.sender, kotPort: opts.kotPort || 9100 };
  const voice = speech.create(opts.speechEngine);   // sound files for TVs that cannot speak by themselves
  const bootId = Date.now();                       // changes whenever the program restarts: a TV that sees a new one reloads itself
  const lanIps = () => (opts.ips ? opts.ips() : screens.lanIps());

  // ---- dosas the menu does not know yet, and the last slip records ----
  const production = () => ({ tawas: tawas.list(db), batches: batches.listBatches(db), unmapped: orders.unmapped(db) });

  // hand an order over: it leaves the board and the TV
  function dispatch(oid) {
    if (!orders.markDone(db, oid)) return false;
    send('done', { id: oid }); return true;
  }

  let boardId = getSetting(db, 'board_id', null); if (!boardId) { boardId = require('crypto').randomUUID(); setSetting(db, 'board_id', boardId); }
  const apps = new Map();
  function seenApp({ query, req }) {
    const version = query.get('app'), now = Date.now(); if (!/^\d+(\.\d+){1,2}$/.test(version || '')) return;
    for (const [k, a] of apps) if (now - a.at > 60000) apps.delete(k);
    if (apps.size < 50) apps.set(req.socket.remoteAddress, { at: now, version, role: query.get('role') === 'tv' ? 'tv' : 'board', turned: Number(query.get('turned')) || 0 });
  }

  const R = [];   // [method, regex, role|null, handler]
  const route = (m, p, role, h) => R.push([m, new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), role, h]);
  const id = c => Number(c.params.id);

  // customer display (read-only for the TV, edited by the admin)
  route('GET', '/api/eta', null, () => ({ ...display.compute(db), boot: bootId, build: BUILD }));
  route('GET', '/api/display', null, () => ({ ...display.config(db), outlet_name: getSetting(db, 'outlet_name', ''), server_voice: voice.available() }));
  route('PUT', '/api/display', 'perm:tv', c => {
    if (c.user.role !== 'admin') { const keys = Object.keys(c.body || {}); if (keys.some(k => k !== 'messages')) throw new HttpError(403, 'Employees can change the TV messages only'); }
    const r = display.saveConfig(db, c.user.name, c.body || {}); send('refresh', { topic: 'display' }); return r; });
  // lets the admin hear and see how an announcement looks on the TV (number 0)
  route('POST', '/api/display/test', 'admin', () => { send('announce', { id: 0, label: '0' }); speaker.press('test', '0'); return { ok: true }; });
  route('GET', '/api/state', null, () => ({ build: BUILD, outlet_name: getSetting(db, 'outlet_name', ''), time: Date.now(), ip_alert: screens.ipAlert(db), open_by_age: OLD_MIN.map(m => ({ minutes: m, count: orders.countOld(db, before(m)) })), slip_details: getSetting(db, 'slip_allow_details', false) === true, perms: auth.perms(db) }));
  // screens and connection: the links other screens need, the printer address, and whether orders are arriving
  route('GET', '/api/screens', 'admin', () => {
    const live = [...clients], now = Date.now();
    return { apps: [...apps.values()].filter(a => now - a.at < 60000).map(({ version, role, turned }) => ({ version, role, turned: !!turned })), last_print: lastPrint, order_source: sourceOf(), ...screens.info(db, { ips: lanIps(), httpPort: opts.httpPort || 3000, kotPort: deps.kotPort, tvs: live.filter(c => c.role === 'tv').length, screens: live.filter(c => c.role !== 'tv').length }) };
  });
  route('POST', '/api/screens/ack', 'admin', c => screens.ackIpAlert(db, c.user.name));
  route('POST', '/api/login', null, c => auth.login(db, c.body.name, c.body.pin));
  route('POST', '/api/pin', 'admin', c => { auth.changePin(db, c.body.pin); return { ok: true }; });
  route('POST', '/api/logout', null, c => { auth.logout(c.req); return { ok: true }; });
  route('GET', '/api/me', null, c => ({ user: auth.userFrom(c.req) }));
  route('GET', '/api/catalog', null, () => ({ fields: FIELDS, formats: FORMATS, paper: Object.fromEntries(Object.entries(PAPER).map(([k, v]) => [k, { cols: v.cols, thermal: v.thermal }])) }));

  route('GET', '/api/menu', null, () => menu.listMenu(db));
  route('POST', '/api/menu', 'perm:menu', c => { const r = menu.saveMenuItem(db, c.user.name, c.body); refresh('production'); send('refresh', { topic: 'menu' }); updateAll(); return r; });
  route('PUT', '/api/menu/:id', 'perm:menu', c => { const r = menu.saveMenuItem(db, c.user.name, c.body, id(c)); refresh('production'); send('refresh', { topic: 'menu' }); updateAll(); return r; });

  route('GET', '/api/tawas', null, () => tawas.list(db));
  route('POST', '/api/tawas', 'perm:tawas', c => { const r = tawas.save(db, c.user.name, c.body); refresh('production'); updateAll(); return r; });
  route('PUT', '/api/tawas/:id', 'perm:tawas', c => { const r = tawas.save(db, c.user.name, c.body, id(c)); refresh('production'); updateAll(); return r; });
  route('POST', '/api/tawas/:id/slip', 'master', c => batches.slipBatch(db, c.user.name, id(c)));

  route('GET', '/api/production', null, () => production());
  // the board's columns: put dosas of an order on a tawa, or back to New (tawa_id null)
  route('POST', '/api/orders/:id/move', 'master', c => {
    const to = c.body.tawa_id === null || c.body.tawa_id === undefined ? null : Number(c.body.tawa_id), was = orders.shape(db, id(c)), r = orders.moveItems(db, id(c), c.body.items, to);
    audit(db, c.user.name, 'order_move', 'order', id(c), { items: c.body.items, tawa_id: to });
    if (was.held && !r.held) send('held', { id: r.id, held: false });
    update(r.id); refresh('production'); return r; });
  // the customer who asked to wait wants it now: back to New, at the place its age gives it
  route('POST', '/api/orders/:id/resume', 'master', c => {
    if (!orders.hold(db, id(c), false)) throw bad('That order is not open any more');
    audit(db, c.user.name, 'order_resume', 'order', id(c), null); send('held', { id: id(c), held: false }); update(id(c)); refresh('production'); return { ok: true }; });
  // the one KOT-printing setting: automatic printing ON / OFF (prints on this PC's default Windows printer)
  // ---- where orders come from: the KOT the POS prints to this PC ('kot'), or the Petpooja Global API webhook ('webhook'). Only the chosen one creates orders; the other is received and ignored, so nothing is ever doubled. ----
  const sourceOf = () => (getSetting(db, 'order_source', 'kot') === 'webhook' ? 'webhook' : 'kot');
  const webhookCfg = () => ({ token: '', rest_ids: [], ...(getSetting(db, 'petpooja', {}) || {}) });
  let lastWebhook = null;
  route('GET', '/api/order-source', 'master', () => ({ source: sourceOf(), token_set: !!webhookCfg().token, rest_ids: webhookCfg().rest_ids, last_webhook: lastWebhook, path: '/api/petpooja/webhook' }));
  route('PUT', '/api/order-source', 'admin', c => {
    const b = c.body || {};
    if (b.source !== undefined) { if (!['kot', 'webhook'].includes(b.source)) throw bad('Choose KOT printer or Petpooja API'); setSetting(db, 'order_source', b.source); }
    if (b.token !== undefined || b.rest_ids !== undefined) {
      const cur = webhookCfg();
      setSetting(db, 'petpooja', { token: b.token !== undefined ? String(b.token).trim() : cur.token,
        rest_ids: b.rest_ids !== undefined ? [].concat(b.rest_ids).map(x => String(x).trim()).filter(Boolean) : cur.rest_ids });
    }
    audit(db, c.user.name, 'order_source', 'setting', null, { source: sourceOf() });
    return { source: sourceOf(), token_set: !!webhookCfg().token, rest_ids: webhookCfg().rest_ids };
  });
  // Petpooja pushes here when a bill is printed. No login (Petpooja cannot send one); the optional shared token is checked instead.
  route('POST', '/api/petpooja/webhook', null, c => onWebhook(c.body));

  route('GET', '/api/kot-print', 'master', () => ({ enabled: kotPrintCfg().enabled, cols: kotPrintCfg().cols, last: lastKotPrint }));
  route('PUT', '/api/kot-print', 'admin', c => {
    const cur = kotPrintCfg();
    const enabled = c.body.enabled === undefined ? cur.enabled : c.body.enabled === true;
    const cols = c.body.cols === undefined ? cur.cols : +c.body.cols;
    if (![32, 42, 48].includes(cols)) throw bad('Paper width must be 58 mm (32), 80 mm (48) or 80 mm small text (42)');
    setSetting(db, 'kot_print', { ...cur, enabled, cols });
    audit(db, c.user.name, 'settings_update', 'settings', 'kot_print', { enabled, cols }); return { enabled, cols, last: lastKotPrint };
  });
  // the customer asked to wait, or cancelled. Its dosas leave the tawas; a cancelled order can be brought back from Past orders.
  const pull = (c, action, fn) => { if (!orders.isOpen(db, id(c))) throw bad('That order is not open any more'); fn(db, id(c), true); audit(db, c.user.name, action, 'order', id(c), null); return { order_id: id(c) }; };
  route('POST', '/api/orders/:id/later', 'master', c => { const r = pull(c, 'order_later', orders.hold); send('held', { id: r.order_id, held: true }); update(r.order_id); refresh('production'); return r; });
  route('POST', '/api/orders/:id/cancel', 'master', c => { const r = pull(c, 'order_cancel', orders.cancel); send('done', { id: r.order_id }); refresh('production'); return r; });
  // the ready dosas of an order go out before the rest of it
  route('POST', '/api/orders/:id/send', 'master', c => {
    const on = c.body.on !== false; orders.sendItems(db, id(c), c.body.items, on);
    audit(db, 'kitchen screen', on ? 'order_part_sent' : 'order_part_back', 'order', id(c), { items: c.body.items }); update(id(c)); return { order_id: id(c) };
  });
  route('POST', '/api/batches/:id/print', 'master', async c => {
    const r = await printjobs.printSlip(db, { batchId: id(c), templateId: c.body.templateId, content: c.body.content, routeId: c.body.routeId, copies: c.body.copies, idempotencyKey: c.body.idempotencyKey, user: c.user }, deps);
    refresh('print'); return r;
  });
  route('GET', '/api/batches/:id/slip-preview', 'master', c => printjobs.preview(db, { template: printjobs.effectiveTemplate(db, templates.pickForPrint(db, c.query.get('templateId') && Number(c.query.get('templateId'))), c.query.get('content')), batchId: id(c) }));

  route('GET', '/api/templates', 'master', () => templates.list(db));
  route('POST', '/api/templates', 'admin', c => { const r = templates.create(db, c.user.name, c.body); refresh('templates'); return r; });
  route('POST', '/api/templates/preview', 'admin', c => printjobs.preview(db, { template: c.body.template, batchId: c.body.batchId, reprintN: c.body.reprintN }));
  route('POST', '/api/templates/restore-defaults', 'admin', c => { const r = templates.restoreDefaults(db, c.user.name); refresh('templates'); return r; });
  route('PUT', '/api/templates/:id', 'admin', c => { const r = templates.update(db, c.user.name, id(c), c.body); refresh('templates'); return r; });
  route('POST', '/api/templates/:id/duplicate', 'admin', c => { const r = templates.duplicate(db, c.user.name, id(c)); refresh('templates'); return r; });
  route('POST', '/api/templates/:id/activate', 'admin', c => { const r = templates.setActive(db, c.user.name, id(c), true); refresh('templates'); return r; });
  route('POST', '/api/templates/:id/deactivate', 'admin', c => { const r = templates.setActive(db, c.user.name, id(c), false); refresh('templates'); return r; });
  route('POST', '/api/templates/:id/default', 'admin', c => { const r = templates.setDefault(db, c.user.name, id(c)); refresh('templates'); return r; });

  route('GET', '/api/printer-routes', 'master', () => printers.listRoutes(db));
  route('POST', '/api/printer-routes', 'admin', c => printers.saveRoute(db, c.user.name, c.body, null, deps));
  route('PUT', '/api/printer-routes/:id', 'admin', c => printers.saveRoute(db, c.user.name, c.body, id(c), deps));
  route('POST', '/api/printer-routes/:id/test', 'admin', async c => {
    const r = printers.getRoute(db, id(c));
    if (!r) throw bad('Printer not found');
    if (r.printer_type === 'preview') return { ok: true, note: 'Preview only: nothing to connect to' };
    const t = await (opts.tester || printers.testConnection)(r.printer_identifier);
    audit(db, c.user.name, 'printer_test', 'printer_route', r.id, t);
    return t;
  });

  route('GET', '/api/print-jobs', 'master', c => printjobs.listJobs(db, { batchId: c.query.get('batchId') ? Number(c.query.get('batchId')) : undefined }));
  route('GET', '/api/print-jobs/:id', 'master', c => { const j = printjobs.getJob(db, id(c)); if (!j) throw new HttpError(404, 'Not found'); return j; });
  route('POST', '/api/print-jobs/:id/reprint', 'master', async c => {
    const j = printjobs.getJob(db, id(c));
    if (!j) throw new HttpError(404, 'Not found');
    const r = await printjobs.printSlip(db, { batchId: j.production_batch_id, reprintOf: j.id, reason: c.body.reason, routeId: c.body.routeId, idempotencyKey: c.body.idempotencyKey, user: c.user }, deps);
    refresh('print'); return r;
  });

  // ---- new versions of the program ----
  const appDir = opts.appDir || publicDir;         // where the Android app is
  const updater = updates.create(opts.updater);
  let lastTouch = 0;                               // the last tap on any screen; with the last KOT it tells whether the shop is quiet
  const autoUpdate = () => getSetting(db, 'auto_update', true) !== false;
  const updatesView = v => ({ ...v, auto: autoUpdate() });
  const lastActivity = () => Math.max(lastTouch, lastPrint ? lastPrint.at : 0, (get(db, 'SELECT MAX(received_at) AS t FROM orders') || {}).t || 0);
  const updating = () => send('updating', 1);      // the screens say "updating" instead of "offline" while the program restarts
  route('GET', '/api/updates', 'admin', () => updatesView(updater.view()));
  route('POST', '/api/updates/check', 'admin', async () => updatesView(await updater.check()));
  route('POST', '/api/updates/install', 'admin', async c => { if (!updater.supported) throw bad('Updates work only on the main PC, installed with SmashBoard-Setup'); const v = await updater.install(); audit(db, c.user.name, 'update_start', 'settings', 'version', { from: v.version, to: v.latest }); updating(); return updatesView(v); });
  route('PUT', '/api/updates', 'admin', c => { setSetting(db, 'auto_update', c.body.auto === true); audit(db, c.user.name, 'settings_update', 'settings', 'auto_update', { auto: autoUpdate() }); return updatesView(updater.view()); });
  // the Android app asks this every minute; quiet: it may replace itself now, by the same rule as this PC
  route('GET', '/api/app', null, () => {
    let offer; try { offer = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8')); } catch (e) { throw new HttpError(404, 'No app here'); }
    return { ...offer, quiet: Date.now() - lastActivity() >= (opts.quietMs ?? updates.QUIET_MS) };
  });
  const updateTick = async () => { const went = await updater.tick({ auto: autoUpdate(), lastActivity: lastActivity() }); if (went) { audit(db, 'system', 'update_start', 'settings', 'version', updater.view()); updating(); } return went; };

  route('GET', '/api/audit', 'admin', () => listAudit(db, { limit: 300 }));
  const settingsView = () => ({ outlet_name: getSetting(db, 'outlet_name', ''), slip_allow_details: getSetting(db, 'slip_allow_details', false) === true, employee_perms: auth.perms(db) });
  route('GET', '/api/settings', 'admin', () => settingsView());
  route('PUT', '/api/settings', 'admin', c => {
    if (c.body.slip_allow_details !== undefined) {
      const on = c.body.slip_allow_details === true; setSetting(db, 'slip_allow_details', on); audit(db, c.user.name, 'settings_update', 'settings', 'slip_allow_details', { slip_allow_details: on });
    }
    if (c.body.employee_perms) { auth.savePerms(db, c.body.employee_perms); audit(db, c.user.name, 'settings_update', 'settings', 'employee_perms', auth.perms(db)); refresh('settings'); }
    if (c.body.outlet_name !== undefined) {
      const name = String(c.body.outlet_name || '').trim().slice(0, 60);
      setSetting(db, 'outlet_name', name); audit(db, c.user.name, 'settings_update', 'settings', 'outlet_name', { outlet_name: name });
    }
    return settingsView();
  });

  // kitchen-screen actions that already existed in the first bridge (no login: any kitchen screen can use them)
  route('POST', '/done', null, c => { const oid = Number(c.query.get('id')); if (dispatch(oid)) refresh('production'); return null; });
  route('POST', '/item', null, c => {
    const oid = Number(c.query.get('id')), i = Number(c.query.get('i')), ready = c.query.get('ready') === '1';
    const was = isReady(oid);
    const changed = ready ? orders.readyItem(db, oid, i) : orders.setItemReady(db, oid, i, false) && [i];
    if (!changed) throw new HttpError(404, 'Not found');
    for (const k of changed) send('item', { id: oid, i: k, ready }); readyVoice(oid, was); update(oid); refresh('production'); return null;
  });
  // a ready order: all its switches on at once (it stays on the board until dispatched)
  route('POST', '/ready', null, c => {
    const oid = Number(c.query.get('id')), was = isReady(oid), changed = orders.markAllReady(db, oid);
    if (!changed) throw new HttpError(404, 'Not found');
    for (const i of changed) send('item', { id: oid, i, ready: true }); readyVoice(oid, was); update(oid); refresh('production'); return null;
  });
  // call a ready number on the TV again (or for the first time)
  route('POST', '/announce', null, c => {
    const oid = Number(c.query.get('id')), o = orders.shape(db, oid);
    if (!o || o.done) throw new HttpError(404, 'Not found');
    const label = String(o.token || o.kotNo || o.id);
    send('announce', { id: oid, label });                    // the card lights up at once on every TV ...
    speaker.press(oid, label);                               // ... and the same sentence is spoken on all of them at the same moment
    audit(db, 'kitchen screen', 'announce_tv', 'order', oid, null); return null;
  });
  route('GET', '/api/orders/recent', null, () => orders.recent(db));
  route('POST', '/recall', null, c => {
    const o = orders.recall(db, Number(c.query.get('id')));
    if (!o) throw new HttpError(404, 'Not found');
    send('order', o); refresh('production'); audit(db, 'kitchen screen', 'order_recall', 'order', o.id, null); return o;
  });
  route('POST', '/clear-old', null, c => {
    const minutes = c.body && c.body.minutes !== undefined ? c.body.minutes : OLD_MIN[0];
    if (!OLD_MIN.includes(minutes)) throw new HttpError(400, 'Choose how old the orders are');
    const cleared = orders.clearOld(db, before(minutes));
    if (cleared) { audit(db, 'kitchen screen', 'orders_clear_old', 'order', null, { cleared, minutes }); updateAll(); refresh('production'); }
    return { cleared };
  });
  // id: stays the same when the address changes. The Android app says here which version it is (Settings > Screens & Connection shows it).
  route('GET', '/ping', null, c => { seenApp(c); return { kds: true, id: boardId, prints, version: updates.VERSION }; });   // prints: how many arrived since the start (a second POS uses it to check its connection)

  async function handle(req, res) {
    const cors = { 'Access-Control-Allow-Origin': '*' };
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400, cors); return res.end('Bad address'); }   // e.g. "//" from a network scanner
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': 'content-type, authorization', 'Access-Control-Allow-Methods': 'GET,POST,PUT' }); return res.end(); }

    if (req.method !== 'GET' && req.method !== 'HEAD') lastTouch = Date.now();
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...cors });
      res.write(`event: hello\ndata: ${JSON.stringify({ version: updates.VERSION })}\n\n`);   // a page from before an update reloads itself
      res.write(`event: init\ndata: ${JSON.stringify(orders.openOrders(db))}\n\n`);
      res.role = url.searchParams.get('role') === 'tv' ? 'tv' : 'screen';
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }

    if (url.pathname === '/kot' && req.method === 'POST') {          // a KOT from a second POS (src/relay.js), which keeps it until this answers. The header keeps web pages out: browsers ask first, and are not allowed.
      const name = String(req.headers['x-smash-kot'] || ''), answer = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (!/^[\w.-]{8,80}$/.test(name)) return answer(403, { error: 'Not a second POS' });
      try {
        const buf = await readBytes(req, 4 * 1024 * 1024);
        if (!handed.has(name)) { receive(buf); handed.add(name); if (handed.size > 500) handed.delete(handed.values().next().value); }   // asked twice because the answer got lost: one order
        screens.kotFromRelay(db); return answer(200, { ok: true });
      } catch (e) { console.error('KOT from the second POS:', e.message); return answer(e.status || 500, { error: e.message }); }
    }
    if (url.pathname === '/api/speech' && req.method === 'GET' && url.searchParams.has('diag')) {    // what the PC's voice did last (shown by test-voice.bat and for support)
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors }); return res.end(JSON.stringify(voice.diag()));
    }
    if (url.pathname === '/api/speech' && req.method === 'GET') {          // spoken sentence as a sound file (kitchen route: no login, like the TV page)
      try {
        const q = url.searchParams, b = await voice.wav({ text: q.get('text'), gender: q.get('g'), lang: q.get('l'), rate: q.get('r') });
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': b.length, 'Cache-Control': 'public, max-age=86400', ...cors }); return res.end(b);
      } catch (e) {
        const status = e.status || 500; if (status === 500) console.error('voice:', e.message);
        res.writeHead(status, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: e.message }));
      }
    }

    for (const [m, re, role, h] of R) {
      if (m !== req.method) continue;
      const match = re.exec(url.pathname);
      if (!match) continue;
      try {
        const user = role ? auth.requireRole(req, role, db) : auth.userFrom(req);
        const body = (m === 'POST' || m === 'PUT') ? await readJson(req) : {};
        const out = await h({ req, db, user, body, query: url.searchParams, params: match.groups || {} });
        if (out === null) { res.writeHead(204, cors); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors });
        return res.end(JSON.stringify(out));
      } catch (e) {
        const status = e.status || (/UNIQUE|constraint/i.test(e.message) ? 400 : 500);
        if (status === 500) console.error(e);
        res.writeHead(status, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the kitchen PC' : e.message, ...(e.extra || {}) }));
      }
    }

    if (url.pathname === '/app') { res.writeHead(302, { Location: '/SmashBoard.apk' }); return res.end(); }   // short enough to type on a TV
    if (url.pathname.startsWith('/api/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"Not found"}'); }
    const file = url.pathname === '/' ? '/index.html' : url.pathname === '/display' ? '/display.html' : url.pathname;
    const full = path.join(file === '/SmashBoard.apk' ? appDir : publicDir, path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
    if (!full.startsWith(publicDir) && !full.startsWith(appDir)) { res.writeHead(403); return res.end(); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.apk': 'application/vnd.android.package-archive' };
      res.writeHead(200, { 'Content-Type': types[path.extname(full)] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  // one Petpooja bill push. Always answers quickly; a repeated push of the same bill is recognised and ignored.
  function onWebhook(body) {
    const cfg = webhookCfg();
    if (!petpooja.tokenOk(body, cfg.token)) throw new HttpError(401, 'Wrong token');
    if (!body || body.event !== 'orderdetails') { lastWebhook = { at: Date.now(), ok: true, note: 'Ignored: not an order event' }; return { ok: true, ignored: 'event' }; }
    let r; try { r = petpooja.fromPayload(body); } catch (e) { lastWebhook = { at: Date.now(), ok: false, note: e.message }; throw bad(e.message); }
    if (cfg.rest_ids.length && !cfg.rest_ids.includes(r.restId)) { lastWebhook = { at: Date.now(), ok: true, note: `Ignored: outlet ${r.restId} is not on the list` }; return { ok: true, ignored: 'outlet' }; }
    if (sourceOf() !== 'webhook') { lastWebhook = { at: Date.now(), ok: true, note: 'Received, but orders are taken from the KOT printer (Settings > Order Source)' }; return { ok: true, ignored: 'source' }; }
    const seen = orders.byExternal(db, r.externalId);
    if (r.cancelled) {
      if (seen && orders.cancel(db, seen.id)) { send('done', { id: seen.id }); refresh('production'); audit(db, 'system', 'webhook_cancel', 'order', seen.id, null); }
      lastWebhook = { at: Date.now(), ok: true, note: `Bill ${r.parsed.kotNo} cancelled` }; return { ok: true, cancelled: !!seen };
    }
    if (seen) { lastWebhook = { at: Date.now(), ok: true, note: `Bill ${r.parsed.kotNo} repeated, ignored` }; return { ok: true, duplicate: true, id: seen.id }; }
    if (!r.parsed.items.length) { lastWebhook = { at: Date.now(), ok: true, note: `Bill ${r.parsed.kotNo} has no items` }; return { ok: true, ignored: 'empty' }; }
    const o = orders.ingest(db, { ...r.parsed, externalId: r.externalId });
    send('order', o); refresh('production');
    // there is no printed KOT to copy in this mode, so the KOT is drawn in the same layout as Petpooja's and printed once
    if (kotPrintCfg().enabled) forwardKot(o.id, kotslip.render(o, { cols: kotPrintCfg().cols || 48 })).catch(() => {});
    lastWebhook = { at: Date.now(), ok: true, note: `Order ${o.token} received (${o.items.length} items)` };
    return { ok: true, id: o.id };
  }

  // a KOT arrived from Petpooja
  // ---- automatic KOT printing: the exact captured bytes go to the printer connected to this PC, once per order ----
  const KP_DEFAULT = { enabled: false, cols: 48, mode: 'receipt', printer: '', host: '', port: 9100, cut: true };   // printer '' = the Windows default printer
  const kotPrintCfg = () => ({ ...KP_DEFAULT, ...(getSetting(db, 'kot_print', {}) || {}) });
  const printRaw = opts.kotPrinter || ((cfg, raw) => rawprint.sendRaw(cfg, raw, { kotPort: deps.kotPort }));
  let lastKotPrint = null;
  async function forwardKot(orderId, raw) {
    // claim the order first: two quick triggers can never both print it
    if (!run(db, 'UPDATE orders SET printed_at = ? WHERE id = ? AND printed_at IS NULL', Date.now(), orderId).changes) return { skipped: true };
    const job = { orderId, at: Date.now(), looped: false }; sentOut.set(hash(rawprint.prepare(raw, kotPrintCfg())), job);
    try { await printRaw(kotPrintCfg(), raw); if (job.looped) return { ok: false }; lastKotPrint = { ok: true, at: Date.now(), orderId }; audit(db, 'system', 'kot_print', 'order', orderId, null); return { ok: true }; }
    catch (e) { lastKotPrint = { ok: false, at: Date.now(), orderId, error: e.message }; audit(db, 'system', 'kot_print_failed', 'order', orderId, { error: e.message }); console.error('KOT print failed:', e.message); throw e; }
  }

  // If the Windows default printer is the Smash Board printer itself, a KOT sent to paper comes straight back here. It must not become another order.
  const hash = raw => require('crypto').createHash('sha1').update(raw).digest('hex');
  const sentOut = new Map(), LOOP_MS = 20000;
  function isOwnPrint(raw) {
    const now = Date.now();
    for (const [k, j] of sentOut) if (now - j.at > LOOP_MS) sentOut.delete(k);
    const job = sentOut.get(hash(raw)); if (!job) return false;
    job.looped = true;
    lastKotPrint = { ok: false, at: now, orderId: job.orderId, error: 'The default printer on this PC is the Smash Board printer itself, so nothing came out on paper. In Windows, set the real KOT printer as the default printer.' };
    console.error('KOT print failed:', lastKotPrint.error); return true;
  }

  // what happened to the last print that reached this program (Settings > Screens & Connection, and the black window)
  let lastPrint = null, prints = 0;
  const seenPrint = (raw, result, note) => { prints++; lastPrint = { at: Date.now(), bytes: raw ? raw.length : 0, result, note }; return null; };

  // the same print job arriving twice within a few seconds (a double send from the POS) is one order, not two
  const recentKots = new Map();
  function isRepeat(raw) {
    const now = Date.now(), key = hash(raw);
    for (const [k, t] of recentKots) if (now - t > 5000) recentKots.delete(k);
    if (recentKots.has(key)) return true; recentKots.set(key, now); return false;
  }

  const plainText = (raw, parsed) => !parsed.image && !raw.includes(0x1b) && !raw.includes(0x1d);
  // the POS's own date text, so the reprint shows the time on the bill, not the time it reached the board
  function kotHeader(lines) {
    const d = (lines || []).find(l => /^\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}/.test(l));
    return d ? { stampText: d } : {};
  }

  // one print job from Petpooja. Bills, token slips and empty probes are not orders: they are ignored (the capture file is still kept).
  function onKot(parsed, raw) {
    if (raw && isOwnPrint(raw)) return seenPrint(raw, 'loop', 'Ignored: this program\'s own paper KOT came back (wrong default printer)');
    if (!isKot(parsed)) {
      if (lastPrint && raw && raw.length < 8) return null;   // the empty page Windows sends after a KOT
      return seenPrint(raw, 'not_kot', 'The connection works, but this print was not a KOT (a test page or a bill)');
    }
    if (sourceOf() !== 'kot') return seenPrint(raw, 'source', 'A KOT arrived but was ignored: Order Source is set to Petpooja API');
    if (raw && isRepeat(raw)) return seenPrint(raw, 'repeat', 'Ignored: the same KOT arrived twice within 5 seconds');
    if (raw && !parsed.raw) parsed = { ...parsed, raw };
    const o = orders.ingest(db, parsed);
    seenPrint(raw, 'order', `KOT ${o.kotNo || o.id} received (${o.items.length} items)`);
    send('order', o);
    refresh('production');
    // A KOT that arrives as plain text (the "kds" Text Only driver, as in a real capture) has lost the POS layout: every word is its own line.
    // That is printed again in the POS layout. A KOT that carries printer commands or a picture is passed on unchanged.
    if (raw && kotPrintCfg().enabled) forwardKot(o.id, plainText(raw, parsed) ? kotslip.render({ ...o, ...kotHeader(parsed.lines) }, { cols: kotPrintCfg().cols || 48 }) : raw).catch(() => {});   // never delays or blocks the board
    return o;
  }

  // every print that reaches this PC, over the printer port or from a second POS
  const handed = new Set();
  function receive(buf, from) {
    if (from) screens.kotFrom(db, from, lanIps());
    if (opts.keepCopy) opts.keepCopy(buf);
    const o = onKot(parseKot(buf), buf);
    console.log(o ? `KOT #${o.id}: ${o.items.length} items` : `Ignored a print (${buf.length} bytes, kept in captures)${buf.length >= 8 && lastPrint ? ': ' + lastPrint.note : ''}`);
    return o;
  }

  // a ready order nobody dispatched is dispatched by itself after the configured minutes
  function autoDispatch(now = Date.now()) {
    const done = [];
    for (const oid of orders.dueForDispatch(db, now, display.config(db).auto_dispatch_minutes)) {
      if (dispatch(oid)) { done.push(oid); audit(db, 'system', 'auto_dispatch', 'order', oid, null); }
    }
    const cleared = orders.clearForgotten(db, now, display.config(db).auto_clear_minutes);
    if (cleared) { audit(db, 'system', 'orders_auto_clear', 'order', null, { cleared }); updateAll(); }
    if (done.length || cleared) refresh('production');
    return done;
  }

  return { voice, handle, onKot, receive, onWebhook, lastPrint: () => lastPrint, forwardKot, send, clients, production, autoDispatch, updater, updateTick };
}

async function readBytes(req, most) {
  const parts = []; let size = 0;
  for await (const d of req) { size += d.length; if (size > most) throw new HttpError(413, 'Too big'); parts.push(d); }
  return Buffer.concat(parts);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', d => { size += d.length; if (size > 262144) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(bad('Invalid JSON')); } });
    req.on('error', reject);
  });
}

module.exports = { createApp };
