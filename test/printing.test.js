const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const dbm = require('../src/db');
const batches = require('../src/batches');
const printers = require('../src/printers');
const printjobs = require('../src/printjobs');
const { freshDb, fakePrinter, seedOrder, startApi } = require('./helpers');

const user = { name: 'Dosa Master' };
function readyBatch(db, status = 'CONFIRMED') {
  seedOrder(db);
  const [d] = batches.suggest(db);
  const b = batches.createBatch(db, 'm', d);
  batches.transition(db, 'm', b.id, 'confirm');
  if (status === 'STARTED') batches.transition(db, 'm', b.id, 'start');
  return b;
}
const route = (db, p, extra = {}) => printers.saveRoute(db, 'a', { name: 'Dosa printer', printer_identifier: p.address, paper_width: '80mm', purpose: 'dosa_production', configuration: { retries: 1, timeoutMs: 1500 }, ...extra });

test('printer route validation: bad addresses, own listener, A4, paper mismatch', () => {
  const db = freshDb();
  assert.throws(() => printers.saveRoute(db, 'a', { name: 'x', printer_identifier: 'nonsense' }), /192\.168/);
  assert.throws(() => printers.saveRoute(db, 'a', { name: 'x', printer_identifier: '10.0.0.5:99999' }), /port/i);
  assert.throws(() => printers.saveRoute(db, 'a', { name: 'x', printer_identifier: '127.0.0.1:9100' }, null, { kotPort: 9100 }), /own KOT listener/);
  assert.throws(() => printers.saveRoute(db, 'a', { name: 'x', printer_identifier: '10.0.0.5:9100', paper_width: 'A4' }), /thermal/i);
  const r = printers.saveRoute(db, 'a', { name: 'Kitchen', printer_identifier: '10.0.0.5:9100', paper_width: '58mm' });
  assert.equal(r.paper_width, '58mm');
  assert.throws(() => printers.checkTemplateRoute('80mm', r), /58mm/);
  assert.throws(() => printers.checkTemplateRoute('A4', r), /A4/);
  assert.doesNotThrow(() => printers.checkTemplateRoute('A4', printers.listRoutes(db).find(x => x.printer_type === 'preview')));
});

test('slip prints to its own printer, separately from KOTs, and changes nothing about the batch or orders', async () => {
  const db = freshDb(), fp = await fakePrinter();
  const b = readyBatch(db, 'STARTED');
  const r = route(db, fp);
  const ordersBefore = dbm.get(db, 'SELECT COUNT(*) n FROM orders').n, itemsBefore = JSON.stringify(dbm.all(db, 'SELECT * FROM order_items'));
  const job = await printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'k1' });
  assert.equal(job.status, 'SENT');
  const text = fp.bytes().toString('latin1');
  assert.match(text, /PRODUCTION SLIP - NOT ORIGINAL KOT/);
  assert.match(text, /Masala Dosa/);
  assert.equal(dbm.get(db, 'SELECT COUNT(*) n FROM orders').n, ordersBefore, 'no order created by printing');
  assert.equal(JSON.stringify(dbm.all(db, 'SELECT * FROM order_items')), itemsBefore, 'items/ready flags untouched');
  assert.equal(batches.getBatch(db, b.id).status, 'STARTED', 'batch status untouched');
  assert.equal(dbm.get(db, 'SELECT status FROM orders').status, 'open');
  // the print service has no link to the KOT reader or the order writer
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'printjobs.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'src', 'printers.js'), 'utf8');
  assert.doesNotMatch(src, /require\('\.\/kot'\)|require\('\.\/orders'\)|ingest\(/);
  assert.ok(job.production_batch_id === b.id);
  await fp.close();
});

test('a slip needs a confirmed batch and a valid, enabled printer', async () => {
  const db = freshDb(), fp = await fakePrinter();
  seedOrder(db);
  const b = batches.createBatch(db, 'm', batches.suggest(db)[0]);          // still PLANNED
  const r = route(db, fp);
  await assert.rejects(printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user }), /Confirm the batch/);
  batches.transition(db, 'm', b.id, 'confirm');
  await assert.rejects(printjobs.printSlip(db, { batchId: b.id, user }), /Choose a printer/);
  printers.saveRoute(db, 'a', { ...r, name: r.name, printer_identifier: r.printer_identifier, is_enabled: false }, r.id);
  await assert.rejects(printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user }), /switched off/);
  assert.equal(fp.connections, 0, 'nothing reached the printer');
  await fp.close();
});

test('every paper size renders and prints within its width', async () => {
  const db = freshDb();
  const b = readyBatch(db);
  const t = require('../src/templates');
  for (const [paper, cols] of [['80mm', 48], ['58mm', 32]]) {
    const fp = await fakePrinter(), r = route(db, fp, { name: 'P' + paper, paper_width: paper });
    const tpl = t.create(db, 'a', { ...t.list(db)[0], name: 'T' + paper, paper_size: paper, printer_route_id: r.id, field_configuration: t.list(db)[0].field_configuration });
    const job = await printjobs.printSlip(db, { batchId: b.id, templateId: tpl.id, user, idempotencyKey: 'p' + paper });
    assert.equal(job.status, 'SENT');
    for (const line of job.preview_text.split('\n')) assert.ok(line.length <= cols, `${paper}: "${line}" is wider than ${cols}`);
    await fp.close();
    dbm.run(db, `UPDATE print_jobs SET status = 'FAILED' WHERE id = ?`, job.id);   // so the next loop's print is not a reprint
  }
  const pv = require('../src/printjobs').preview(db, { template: { ...t.list(db)[0], paper_size: 'A4' }, batchId: b.id });
  assert.equal(pv.cols, 80);
});

test('printer refused: FAILED, retried once because nothing was sent, no paper output claimed', async () => {
  const db = freshDb();
  const b = readyBatch(db);
  const r = route(db, { address: '127.0.0.1:1' }, { configuration: { retries: 1, timeoutMs: 800 } });
  const job = await printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'f1' });
  assert.equal(job.status, 'FAILED');
  assert.equal(job.attempts, 2);
  assert.match(job.error_message, /refused|answer/i);
  assert.ok(dbm.all(db, `SELECT * FROM audit_log WHERE action = 'slip_print_failed'`).length === 1);
});

test('connection lost mid-send: UNCERTAIN and never retried automatically; reprint needs a reason and is marked', async () => {
  const db = freshDb(), bad = await fakePrinter('drop');
  const b = readyBatch(db);
  const r = route(db, bad);
  const job = await printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'u1' });
  assert.equal(job.status, 'UNCERTAIN');
  assert.equal(bad.connections, 1, 'no automatic second attempt');
  await bad.close();
  // new print without a reprint request is refused
  await assert.rejects(printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'u2' }), e => e.status === 409 && e.extra.code === 'already_printed');
  const good = await fakePrinter();
  const r2 = route(db, good, { name: 'Second printer' });
  await assert.rejects(printjobs.printSlip(db, { batchId: b.id, routeId: r2.id, user, reprintOf: job.id, idempotencyKey: 'u3' }), /Say why/);
  const re = await printjobs.printSlip(db, { batchId: b.id, routeId: r2.id, user, reprintOf: job.id, reason: 'paper jammed', idempotencyKey: 'u4' });
  assert.equal(re.status, 'SENT');
  assert.equal(re.reprint_of, job.id);
  assert.equal(re.reprint_reason, 'paper jammed');
  assert.match(good.bytes().toString('latin1'), /\*\*\* REPRINT 1 \*\*\*/);
  const acts = dbm.all(db, 'SELECT action FROM audit_log ORDER BY id').map(x => x.action);
  assert.ok(acts.includes('slip_reprint_requested') && acts.includes('slip_print_uncertain') && acts.includes('slip_print_sent'));
  await good.close();
});

test('same request twice (or at once) makes one job and one paper slip', async () => {
  const db = freshDb(), fp = await fakePrinter();
  const b = readyBatch(db);
  const r = route(db, fp);
  const [a, c] = await Promise.all([1, 2].map(() => printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'same' })));
  const again = await printjobs.printSlip(db, { batchId: b.id, routeId: r.id, user, idempotencyKey: 'same' });
  assert.equal(dbm.get(db, 'SELECT COUNT(*) n FROM print_jobs').n, 1);
  assert.equal(a.id, c.id); assert.equal(again.id, a.id);
  assert.equal(fp.connections, 1);
  await fp.close();
});

test('preview-only route never touches a printer and is recorded as PREVIEWED', async () => {
  const db = freshDb();
  const b = readyBatch(db);
  const pr = printers.listRoutes(db).find(x => x.printer_type === 'preview');
  const job = await printjobs.printSlip(db, { batchId: b.id, routeId: pr.id, user, idempotencyKey: 'pv' }, { send: () => { throw new Error('must not send'); } });
  assert.equal(job.status, 'PREVIEWED');
});

test('slip content: the summary prints by default; order details only when the admin allows them', async () => {
  const db = freshDb();
  const b = readyBatch(db, 'STARTED');
  seedOrder(db, [['Plain Dosa', '', 2]], 2);
  const pv = printers.listRoutes(db).find(x => x.printer_type === 'preview');
  const text = async (content, key) => (await printjobs.printSlip(db, { batchId: b.id, routeId: pv.id, user, content, idempotencyKey: key })).preview_text;
  const summary = await text(undefined, 's1');
  assert.match(summary, /Masala Dosa/); assert.doesNotMatch(summary, /TOKEN DETAILS|^TOKEN \S+$/m);
  await assert.rejects(() => text('orders', 'o0'), /turned off/);
  await assert.rejects(() => text('both', 'b0'), /turned off/);
  dbm.setSetting(db, 'slip_allow_details', true);
  assert.match(await text('orders', 'o1'), /^TOKEN \S+/m);
  assert.match(await text('both', 'b1'), /TOKEN DETAILS/);
  assert.doesNotMatch(await text('summary', 's2'), /TOKEN DETAILS|^TOKEN \S+$/m);
  await assert.rejects(() => text('everything', 'x'), /Choose/);
});

test('slip content over the API: the print window learns the setting from /api/state; only the admin changes it', async () => {
  const api = await startApi();
  assert.equal((await api.call('GET', '/api/state')).body.slip_details, false);
  assert.equal((await api.call('PUT', '/api/settings', { slip_allow_details: true }, api.master)).status, 401);
  const r = await api.call('PUT', '/api/settings', { slip_allow_details: true }, api.admin);
  assert.equal(r.body.slip_allow_details, true); assert.equal(r.body.auto_assign, true);
  assert.equal((await api.call('GET', '/api/state')).body.slip_details, true);
  await api.call('PUT', '/api/settings', { slip_allow_details: false }, api.admin);
  const b = readyBatch(api.db, 'STARTED');
  const res = await api.call('GET', `/api/batches/${b.id}/slip-preview?content=orders`, null, api.master);
  assert.equal(res.status, 403);
  assert.equal((await api.call('GET', `/api/batches/${b.id}/slip-preview`, null, api.master)).status, 200);
  await api.close();
});

test('summary slip: each dosa with its batch total, add-ons and notes named under it with counts; details name them', () => {
  const R = require('../src/renderer'), t = require('../src/templates'), db = freshDb();
  const base = t.pickForPrint(db), tpl = f => ({ ...base, layout_configuration: { ...base.layout_configuration, format: f } });
  const data = { ...R.sampleData(), allocations: [
    { variety_name: 'Masala Dosa', qty: 2, token: '1', kot_no: '1', modifiers: [], notes: [] },
    { variety_name: 'Masala Dosa', qty: 1, token: '2', kot_no: '2', modifiers: ['Extra butter'], notes: [] },
    { variety_name: 'Plain Dosa', qty: 2, token: '2', kot_no: '2', modifiers: [], notes: [] }] };
  const s = R.render({ data, template: tpl('by_variety') }).text;
  assert.match(s, /Masala Dosa\s+3\n\s+Extra butter - 1\n/); assert.doesNotMatch(s, /Notes|Add-on/);
  assert.match(s, /Plain Dosa\s+2\n(?!\s+\S+ - \d)/, 'nothing under a dosa without add-ons or notes');
  assert.match(R.render({ data, template: tpl('by_token') }).text, /Extra butter/);
});

test('production summary from real KOT notes: item + total, notes grouped by name with counts, no "Notes" row, no headings', () => {
  const R = require('../src/renderer'), t = require('../src/templates'), db = freshDb(), pj = require('../src/printjobs');
  const tpl = t.pickForPrint(db);
  // what the batch hands over for 10 Butter Masala Dosas: 4 orders carry "Less Butter - 1" and 1 carries "[Note] Dry", each under the "Add On For Dosa:" heading
  const raw = n => ({ modifiers: [], notes: n });
  const clean = list => list.filter(x => !/^add[\s-]*on\s+for\b[^:]*:?$/i.test(x)).map(x => x.replace(/^\[note\]\s*/i, ''));
  const mk = (qty, notes) => ({ variety_name: 'Butter Masala Dosa', qty, token: String(qty), kot_no: '1', ...raw(clean(notes)) });
  const data = { ...R.sampleData(), allocations: [mk(4, ['Add On For Dosa:', 'Less Butter - 1']), mk(1, ['[Note] Dry']), mk(5, [])] };
  const text = R.render({ data, template: { ...tpl, layout_configuration: { ...tpl.layout_configuration, format: 'by_variety' } } }).text;
  const rows = text.split('\n');
  const i = rows.findIndex(l => /^Butter Masala Dosa\s+10$/.test(l));
  assert.ok(i > 0, 'the item line carries the batch total 10');
  assert.equal(rows[i + 1].trim(), 'Less Butter - 4'); assert.equal(rows[i + 2].trim(), 'Dry - 1');
  assert.doesNotMatch(text, /Notes|\[Note\]|Add On For/);
  assert.match(text, /TOTAL PORTIONS: 10/);
});

test('slip end: blank lines then feed-and-cut, the amount is a printer setting', () => {
  const { escpos } = require('../src/printers');
  const out = { lines: [{ text: 'LAST LINE', bold: false, big: false }], font_size: 'normal' };
  const t3 = escpos(out, 1, { feedLines: 3 }), t0 = escpos(out, 1, { feedLines: 0 });
  assert.equal(t3.length - t0.length, 3, 'three more line feeds');
  assert.ok(t3.subarray(t3.length - 4).equals(Buffer.from([0x1d, 0x56, 0x42, 0x00])), 'ends with feed-to-cutter and partial cut');
  assert.equal(escpos(out).length, t3.length, 'default is 3 blank lines');
});
