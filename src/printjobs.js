// Production-slip printing. This is a separate path from the original Petpooja KOT: it reads a batch,
// renders a slip from a template, sends it to a configured printer route and records the result.
// It never imports or calls the KOT reader, and it never changes a batch's status.
const crypto = require('crypto');
const { all, get, run, getSetting, HttpError, bad } = require('./db');
const { audit } = require('./audit');
const { getBatch } = require('./batches');
const { listMenu, splitNote } = require('./menu');
const templates = require('./templates');
const printers = require('./printers');
const { render, sampleData } = require('./renderer');

// Petpooja's KOT text carries labels that mean nothing on a production slip: "Add On For Dosa:" is only a heading, and "[Note] Dry" is just "Dry".
const cleanExtras = list => list.filter(x => !/^add[\s-]*on\s+for\b[^:]*:?$/i.test(x)).map(x => x.replace(/^\[note\]\s*/i, '').trim()).filter(Boolean);
const PRINTABLE = ['CONFIRMED', 'STARTED', 'COMPLETED'];

// What a slip contains is chosen when printing: the SUMMARY (how many of each dosa) is the default. Token-by-token order details
// (like a KOT list) are available only when the admin has allowed them. The template's own "format" is used for the designer preview only.
const CONTENT = { summary: 'by_variety', orders: 'by_token', both: 'totals_then_tokens' };
function effectiveTemplate(db, tpl, content) {
  const c = content || 'summary';
  if (!CONTENT[c]) throw bad('Choose Summary, Order details, or Summary + order details');
  if (c !== 'summary' && !getSetting(db, 'slip_allow_details', false)) throw new HttpError(403, 'Printing order details is turned off. The admin can allow it in Settings > Printer Configuration.');
  return { ...tpl, layout_configuration: { ...tpl.layout_configuration, format: CONTENT[c] } };
}

function slipData(db, batchId, preparedBy) {
  const b = getBatch(db, batchId);
  if (!b) return null;
  const menu = new Map(listMenu(db).map(m => [m.id, m]));
  const allocations = b.allocations.map(a => {
    const m = menu.get(a.menu_item_id);
    const sp = splitNote(a.note, m ? m.modifiers : []);
    const modifiers = cleanExtras(sp.modifiers), notes = cleanExtras(sp.notes);
    return { variety_name: a.variety_name, qty: a.qty, token: a.token, kot_no: a.kot_no, customer: a.customer, modifiers, notes };
  });
  return { batch_id: b.id, outlet_name: getSetting(db, 'outlet_name', ''), tawa: b.tawa_name, batch_number: b.number, started_at: b.started_at,
    printed_at: Date.now(), prepared_by: preparedBy || '', allocations };
}

const parseJob = (r, withSnapshot) => {
  if (!r) return null;
  const j = { ...r };
  const snap = JSON.parse(j.print_snapshot);
  if (withSnapshot) j.print_snapshot = snap; else { delete j.print_snapshot; j.preview_text = snap.text; j.reprint = snap.reprint; }
  return j;
};
const getJob = (db, id) => parseJob(get(db, 'SELECT * FROM print_jobs WHERE id = ?', id), true);
const listJobs = (db, { batchId, limit = 100 } = {}) => {
  const sql = `SELECT j.*, b.number AS batch_number, b.tawa_name, r.name AS route_name, t.name AS template_name
    FROM print_jobs j JOIN batches b ON b.id = j.production_batch_id LEFT JOIN printer_routes r ON r.id = j.printer_route_id LEFT JOIN production_templates t ON t.id = j.template_id`;
  const rows = batchId ? all(db, sql + ' WHERE j.production_batch_id = ? ORDER BY j.id DESC LIMIT ?', batchId, limit) : all(db, sql + ' ORDER BY j.id DESC LIMIT ?', limit);
  return rows.map(r => parseJob(r, false));
};

// Preview never reaches a printer: no route is read, no socket is opened.
function preview(db, { template, batchId, reprintN }) {
  const v = templates.validate(db, { ...template, printer_route_id: null });
  const t = { paper_size: v.paper, field_configuration: v.fields, layout_configuration: v.layout };
  const data = batchId ? slipData(db, batchId, '') : sampleData(getSetting(db, 'outlet_name', '') || 'Your Outlet');
  if (!data) throw bad('Batch not found');
  return { ...render({ data, template: t, reprint: reprintN ? { n: reprintN } : null }), sample: !batchId };
}

async function printSlip(db, o, deps = {}) {
  const send = deps.send || printers.sendTcp;
  const key = o.idempotencyKey || crypto.randomUUID();
  const existing = get(db, 'SELECT id FROM print_jobs WHERE idempotency_key = ?', key);
  if (existing) return { ...parseJob(get(db, 'SELECT * FROM print_jobs WHERE id = ?', existing.id), false), duplicate: true };

  const batch = getBatch(db, o.batchId);
  if (!batch) throw new HttpError(404, 'Batch not found');
  if (!PRINTABLE.includes(batch.status)) throw bad('Confirm the batch before printing its production slip');

  let original = null;
  if (o.reprintOf) {
    original = getJob(db, o.reprintOf);
    if (!original || original.production_batch_id !== batch.id) throw bad('That print job does not belong to this batch');
    if (!String(o.reason || '').trim() && original.status !== 'FAILED') throw bad('Say why this slip is being printed again');
  }

  // template and printer: a reprint keeps the content of the original slip
  const picked = original ? original.print_snapshot.template : (templates.pickForPrint(db, o.templateId));
  if (!picked) throw bad('No active production-slip template');
  if (!original && !picked.is_active) throw bad('That template is switched off');
  const content = original ? (original.print_snapshot.content || 'summary') : (o.content || 'summary');
  const tpl = original ? picked : effectiveTemplate(db, picked, content);
  const routeId = o.routeId || (original && original.printer_route_id) || tpl.printer_route_id;
  if (!routeId) throw bad('Choose a printer for this slip');
  const route = printers.getRoute(db, routeId);
  if (!route) throw bad('That printer is not configured');
  if (!route.is_enabled) throw bad(`Printer "${route.name}" is switched off`);
  printers.checkTemplateRoute(tpl.paper_size, route);

  const sentBefore = all(db, `SELECT id, status FROM print_jobs WHERE production_batch_id = ? AND status IN ('SENT','UNCERTAIN') ORDER BY id`, batch.id);
  if (!original && sentBefore.length && route.printer_type !== 'preview')
    throw new HttpError(409, 'A slip for this batch was already sent to a printer. Use Reprint and give a reason.', { code: 'already_printed', last_job_id: sentBefore[sentBefore.length - 1].id });

  const copies = Math.max(1, Math.min(5, Number(o.copies || tpl.copies) || 1));
  const data = original ? { ...original.print_snapshot.data, printed_at: Date.now() } : slipData(db, batch.id, o.user && o.user.name);
  if (original && o.user) data.prepared_by = o.user.name;
  const wasPrinted = original && ['SENT', 'UNCERTAIN'].includes(original.status);
  const reprint = wasPrinted ? { n: sentBefore.length } : null;
  const out = render({ data, template: tpl, reprint });
  const snapshot = { template: { id: tpl.id, name: tpl.name, version: tpl.version, paper_size: tpl.paper_size, field_configuration: tpl.field_configuration, layout_configuration: tpl.layout_configuration },
    content, route: { id: route.id, name: route.name, type: route.printer_type, address: route.printer_identifier }, data, text: out.text, lines: out.lines, cols: out.cols, copies, reprint };

  let jobId;
  try {
    jobId = Number(run(db, `INSERT INTO print_jobs(production_batch_id, template_id, template_version, printer_route_id, print_snapshot, copies_requested, status, created_at, reprint_of, reprint_reason, requested_by, idempotency_key)
      VALUES(?,?,?,?,?,?, 'QUEUED', ?,?,?,?,?)`, batch.id, tpl.id, tpl.version, route.id, JSON.stringify(snapshot), copies, Date.now(), o.reprintOf || null, o.reason || null, o.user ? o.user.name : null, key).lastInsertRowid);
  } catch (e) {   // two identical requests at the same moment: the second one gets the first job back
    const again = get(db, 'SELECT id FROM print_jobs WHERE idempotency_key = ?', key);
    if (again) return { ...parseJob(get(db, 'SELECT * FROM print_jobs WHERE id = ?', again.id), false), duplicate: true };
    throw e;
  }
  const actor = o.user ? o.user.name : 'system';
  audit(db, actor, original ? 'slip_reprint_requested' : 'slip_print_requested', 'print_job', jobId, { batch: batch.number, printer: route.name, reason: o.reason || null });

  let status, error = null, attempts = 0;
  if (route.printer_type === 'preview') status = 'PREVIEWED';
  else {
    try {
      const r = await send(route.printer_identifier, printers.escpos(out, copies, { feedLines: route.configuration.feedLines == null ? 3 : route.configuration.feedLines }), route.configuration);
      attempts = r.attempts || 1;
      if (r.ok) status = 'SENT';
      else { status = r.sent ? 'UNCERTAIN' : 'FAILED'; error = r.error || 'Printer error'; }
    } catch (e) { status = 'FAILED'; error = e.message; }
  }
  run(db, 'UPDATE print_jobs SET status = ?, attempts = ?, completed_at = ?, error_message = ? WHERE id = ?', status, attempts, Date.now(), error, jobId);
  audit(db, actor, 'slip_print_' + status.toLowerCase(), 'print_job', jobId, { batch: batch.number, error });
  return parseJob(get(db, 'SELECT * FROM print_jobs WHERE id = ?', jobId), false);
}

module.exports = { printSlip, preview, listJobs, getJob, slipData, effectiveTemplate };
