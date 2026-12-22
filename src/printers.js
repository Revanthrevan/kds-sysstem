// Printer routes (where a slip may be sent) and the ESC/POS sender. Used only by production slips.
const net = require('net');
const os = require('os');
const { all, get, run, bad } = require('./db');
const { audit } = require('./audit');
const { PAPER } = require('./fields');

const parse = r => r && ({ ...r, is_enabled: !!r.is_enabled, is_system: !!r.is_system, configuration: JSON.parse(r.configuration) });
const listRoutes = db => all(db, 'SELECT * FROM printer_routes ORDER BY is_system DESC, name COLLATE NOCASE').map(parse);
const getRoute = (db, id) => parse(get(db, 'SELECT * FROM printer_routes WHERE id = ?', id));

function seedRoutes(db) {   // the only built-in route is "preview only": it never reaches a printer
  if (!get(db, `SELECT id FROM printer_routes WHERE purpose = 'preview'`))
    run(db, `INSERT INTO printer_routes(name, purpose, printer_identifier, printer_type, paper_width, is_enabled, is_system, configuration) VALUES('Preview only','preview','','preview','80mm',1,1,'{}')`);
}

// this PC's own addresses: a slip sent here would come back through the KOT listener and show up as an order
function isSelf(host, port, kotPort) {
  if (Number(port) !== Number(kotPort)) return false;
  const h = String(host).toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0') return true;
  return Object.values(os.networkInterfaces()).flat().some(i => i && i.address === h);
}

function validateRoute(body, { kotPort = 9100 } = {}) {
  const name = String(body.name || '').trim();
  if (!name) throw bad('Give the printer a name');
  const type = body.printer_type === 'preview' ? 'preview' : 'network';
  const purposes = ['dosa_production', 'kitchen_summary', 'custom', 'preview'];
  const purpose = type === 'preview' ? 'preview' : (purposes.includes(body.purpose) && body.purpose !== 'preview' ? body.purpose : 'custom');
  const paper = body.paper_width || '80mm';
  if (type === 'network' && !(PAPER[paper] && PAPER[paper].thermal)) throw bad('A thermal printer must be 80mm or 58mm. A4 is only available for preview.');
  let ident = '';
  if (type === 'network') {
    const m = String(body.printer_identifier || '').trim().match(/^([A-Za-z0-9._-]+):(\d{1,5})$/);
    if (!m) throw bad('Printer address must look like 192.168.1.50:9100');
    const port = Number(m[2]);
    if (port < 1 || port > 65535) throw bad('Printer port must be between 1 and 65535');
    if (isSelf(m[1], port, kotPort)) throw bad('That address is this PC\'s own KOT listener. A slip sent there would come back as a fake order.');
    ident = `${m[1]}:${port}`;
  }
  const cfg = body.configuration || {};
  const timeoutMs = cfg.timeoutMs == null ? 4000 : Number(cfg.timeoutMs);
  const retries = cfg.retries == null ? 1 : Number(cfg.retries);
  if (!(timeoutMs >= 500 && timeoutMs <= 30000)) throw bad('Timeout must be between 500 and 30000 ms');
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) throw bad('Retries must be 0 to 3');
  const feedLines = cfg.feedLines == null ? 3 : Number(cfg.feedLines);
  if (!Number.isInteger(feedLines) || feedLines < 0 || feedLines > 12) throw bad('Blank lines before the cut must be 0 to 12');
  return { name, purpose, ident, type, paper: type === 'preview' ? (body.paper_width || '80mm') : paper, enabled: body.is_enabled === false ? 0 : 1, cfg: { timeoutMs, retries, feedLines } };
}

function saveRoute(db, actor, body, id, opts) {
  const v = validateRoute(body, opts);
  const dup = get(db, 'SELECT id FROM printer_routes WHERE lower(name) = lower(?)', v.name);
  if (dup && dup.id !== id) throw bad('A printer with this name already exists');
  if (id) {
    const cur = get(db, 'SELECT * FROM printer_routes WHERE id = ?', id);
    if (!cur) throw bad('Printer not found');
    if (cur.is_system) throw bad('The preview-only route is built in and cannot be changed');
    run(db, 'UPDATE printer_routes SET name=?, purpose=?, printer_identifier=?, printer_type=?, paper_width=?, is_enabled=?, configuration=? WHERE id=?',
      v.name, v.purpose, v.ident, v.type, v.paper, v.enabled, JSON.stringify(v.cfg), id);
  } else {
    id = Number(run(db, 'INSERT INTO printer_routes(name, purpose, printer_identifier, printer_type, paper_width, is_enabled, configuration) VALUES(?,?,?,?,?,?,?)',
      v.name, v.purpose, v.ident, v.type, v.paper, v.enabled, JSON.stringify(v.cfg)).lastInsertRowid);
  }
  audit(db, actor, 'printer_route_save', 'printer_route', id, { name: v.name, address: v.ident, paper: v.paper, enabled: !!v.enabled });
  return getRoute(db, id);
}

// a template may only use a route whose paper matches; A4 can only go to preview
function checkTemplateRoute(templatePaper, route) {
  if (!route) return;
  if (route.printer_type === 'preview') return;
  if (!PAPER[templatePaper].thermal) throw bad('A4 slips can only be previewed. Choose the preview-only route or a thermal paper size.');
  if (route.paper_width !== templatePaper) throw bad(`This template is ${templatePaper} but printer "${route.name}" is set up for ${route.paper_width}`);
}

// ---- ESC/POS ----
const ESC = 0x1b, GS = 0x1d;
function toAscii(s) { return Buffer.from(String(s).replace(/[^\x20-\x7e]/g, '?'), 'latin1'); }
// feedLines = blank lines after the last printed line, before the cut. Plain line feeds are used because every printer honours them (some ignore ESC d),
// then GS V 66 0 feeds the last printed line past the cutter and makes a partial cut. If the bottom is cut too close raise it, if paper is wasted lower it.
function escpos(rendered, copies = 1, { feedLines = 3 } = {}) {
  const one = [];
  one.push(Buffer.from([ESC, 0x40]));                                    // initialise
  one.push(Buffer.from([ESC, 0x4d, rendered.font_size === 'compact' ? 1 : 0]));   // font B for compact
  let bold = false, big = false;
  for (const l of rendered.lines) {
    if (l.bold !== bold) { one.push(Buffer.from([ESC, 0x45, l.bold ? 1 : 0])); bold = l.bold; }
    if (l.big !== big) { one.push(Buffer.from([GS, 0x21, l.big ? 0x01 : 0x00])); big = l.big; }   // large = double height, same width
    one.push(toAscii(l.text), Buffer.from([0x0a]));
  }
  one.push(Buffer.from([ESC, 0x45, 0, GS, 0x21, 0]), Buffer.from('\n'.repeat(Math.max(0, feedLines | 0))), Buffer.from([GS, 0x56, 0x42, 0x00]));   // reset, blank lines, feed to cutter + partial cut
  const buf = Buffer.concat(one);
  return Buffer.concat(Array.from({ length: Math.max(1, copies | 0) }, () => buf));
}

// Sends bytes to a network printer.
//  - could not connect (nothing sent): safe to retry, up to `retries` times
//  - connection broke after sending began: outcome unknown -> 'UNCERTAIN', never retried automatically
//  - all bytes written and socket closed cleanly: 'SENT' (data delivered; the printer gives no paper-out confirmation)
function sendTcp(address, buf, { timeoutMs = 4000, retries = 1 } = {}) {
  const [host, port] = address.split(':');
  const attempt = () => new Promise(resolve => {
    let started = false, settled = false;
    const sock = net.connect({ host, port: Number(port) });
    const end = r => { if (!settled) { settled = true; clearTimeout(timer); sock.destroy(); resolve(r); } };
    const timer = setTimeout(() => end({ ok: false, sent: started, error: started ? 'Printer stopped responding while sending' : `Printer did not answer in ${timeoutMs / 1000} s` }), timeoutMs);
    sock.on('connect', () => { started = true; sock.write(buf, err => { if (err) end({ ok: false, sent: true, error: err.message }); else sock.end(); }); });
    sock.on('error', e => end({ ok: false, sent: started, error: e.code === 'ECONNREFUSED' ? 'Printer refused the connection (is it on and is the address right?)' : e.message }));
    sock.on('close', () => end({ ok: true }));
  });
  return (async () => {
    let attempts = 0, last;
    for (let i = 0; i <= retries; i++) {
      attempts++;
      last = await attempt();
      if (last.ok || last.sent) break;                // retry only when nothing could have printed
      if (i < retries) await new Promise(r => setTimeout(r, 400));
    }
    return { ...last, attempts };
  })();
}

function testConnection(address, ms = 2500) {
  return new Promise(resolve => {
    const [host, port] = address.split(':');
    const s = net.connect({ host, port: Number(port) });
    const done = (ok, error) => { s.destroy(); resolve({ ok, error }); };
    s.setTimeout(ms, () => done(false, 'No answer'));
    s.on('connect', () => done(true));
    s.on('error', e => done(false, e.code === 'ECONNREFUSED' ? 'Refused' : e.message));
  });
}

module.exports = { listRoutes, getRoute, saveRoute, seedRoutes, validateRoute, checkTemplateRoute, escpos, sendTcp, testConnection, isSelf };
