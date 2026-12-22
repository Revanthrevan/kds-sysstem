// Turns a batch + template into slip lines. The preview and the printer both use these same lines,
// so what you see in the designer is what comes out of the printer.
const { PAPER } = require('./fields');

const LABEL = 'PRODUCTION SLIP - NOT ORIGINAL KOT';
const pad2 = n => String(n).padStart(2, '0');
const fmtTime = t => { const d = new Date(t); return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const fmtClock = t => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

function wrapText(text, width, wrap) {
  text = String(text).replace(/\s+/g, ' ').trim();
  if (width < 1) return [text];
  if (!wrap) return [text.length > width ? text.slice(0, Math.max(1, width - 1)) + '~' : text];
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    let w = word;
    while (w.length > width) {                       // a word longer than the paper is cut, never clipped silently
      if (line) { out.push(line); line = ''; }
      out.push(w.slice(0, width)); w = w.slice(width);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ' ' + w;
    else { out.push(line); line = w; }
  }
  if (line || !out.length) out.push(line);
  return out;
}

const alignText = (t, w, a) => a === 'center' ? ' '.repeat(Math.max(0, Math.floor((w - t.length) / 2))) + t : a === 'right' ? t.padStart(w) : t;

function render({ data, template, reprint = null }) {
  const L = template.layout_configuration, F = template.field_configuration;
  const paper = PAPER[template.paper_size];
  if (!paper) throw new Error('Unknown paper size');
  const W = paper.cols[L.font_size] || paper.cols.normal;
  const lines = [];
  const emit = (text, o = {}) => lines.push({ text: o.raw ? text : alignText(text, W, o.align || 'left'), bold: !!o.bold, big: !!o.big });
  const gap = () => lines.push({ text: '', bold: false, big: false });
  const divider = () => { if (L.dividers) emit('-'.repeat(W)); };
  const wrapEmit = (text, o = {}) => { for (const l of wrapText(text, o.width || W, L.wrap)) emit(l, o); };
  const on = (key, section) => F.some(f => f.key === key && f.section === section && f.enabled);
  const order = section => F.filter(f => f.section === section && f.enabled).map(f => f.key);
  const bold = !!L.bold_headings, big = L.font_size === 'large';

  const tokens = [...new Set(data.allocations.map(a => a.token).filter(Boolean))];
  const kots = [...new Set(data.allocations.map(a => a.kot_no).filter(Boolean))];
  const customers = [...new Set(data.allocations.map(a => a.customer).filter(Boolean))];
  const total = data.allocations.reduce((s, a) => s + a.qty, 0);
  const printedAt = data.printed_at;

  const infoLine = (key) => {
    switch (key) {
      case 'tawa': return data.tawa ? `Tawa: ${data.tawa}` : '';
      case 'batch_number': return `Batch: ${data.batch_number}`;
      case 'batch_start': return `Batch start: ${data.started_at ? fmtTime(data.started_at) : 'not started'}`;
      case 'print_time': return `Print time: ${fmtTime(printedAt)}`;
      case 'total_portions': return `TOTAL PORTIONS: ${total}`;
      case 'prepared_by': return data.prepared_by ? `Prepared by: ${data.prepared_by}` : null;
      case 'token': return tokens.length ? `TOKENS: ${tokens.join(', ')}` : null;
      case 'kot_ref': return kots.length ? `KOT: ${kots.join(', ')}` : null;
      case 'customer': return customers.length ? `CUSTOMERS: ${customers.join(', ')}` : null;
    }
    return null;
  };

  const labelLines = () => { for (const t of W >= LABEL.length ? [LABEL] : ['PRODUCTION SLIP', 'NOT ORIGINAL KOT']) emit(t, { align: 'center', bold: true }); };

  // ---- header ----
  const reprintLabel = reprint ? `*** REPRINT ${reprint.n} ***` : null;
  let reprintDone = false;
  const putReprint = () => { if (reprintLabel && !reprintDone) { reprintDone = true; emit(reprintLabel, { align: 'center', bold: true }); } };
  if (reprint && !on('reprint', 'header')) putReprint();      // a reprint is always marked, even if the field is switched off
  for (const key of order('header')) {
    if (key === 'outlet_name') { if (data.outlet_name) wrapEmit(data.outlet_name.toUpperCase(), { align: L.align, bold, big }); }
    else if (key === 'title') {
      wrapEmit('DOSA PRODUCTION SLIP', { align: L.align, bold, big });
      labelLines();
    } else if (key === 'reprint') putReprint();
    else { const t = infoLine(key); if (t) wrapEmit(t, { align: L.info_align, bold: key === 'total_portions' && bold }); }
  }
  if (!on('title', 'header')) labelLines();   // this label can never be removed

  // ---- rows ----
  const showVariety = on('variety', 'rows'), showQty = on('qty', 'rows');
  const showMods = on('modifiers', 'rows'), showNotes = on('notes', 'rows');
  const QW = 4;
  const row = (label, qty, o = {}) => {
    const indent = o.indent || 0;
    const left = showQty && qty != null ? W - QW : W;
    const parts = wrapText(label, left - indent, L.wrap);
    parts.forEach((p, i) => {
      const t = ' '.repeat(indent) + p;
      emit(showQty && qty != null && i === 0 ? t.padEnd(left) + String(qty).padStart(QW) : t, { bold: o.bold, raw: true });
    });
  };
  const spacing = (every) => { if (L.line_spacing >= (every ? 2 : 1)) gap(); };
  const refsFor = (allocs) => {
    const bits = [];
    if (on('token', 'rows')) bits.push(...[...new Set(allocs.map(a => a.token).filter(Boolean))].map(t => '#' + t));
    if (on('kot_ref', 'rows')) bits.push(...[...new Set(allocs.map(a => a.kot_no).filter(Boolean))].map(k => 'K' + k));
    if (on('customer', 'rows')) bits.push(...[...new Set(allocs.map(a => a.customer).filter(Boolean))]);
    return bits;
  };
  // under one variety, each add-on and note by name with how many portions carry it: "Dry - 1", "Less Butter - 4".
  // A name that already ends in "- N" (an add-on printed as "Less Butter - 1") counts N per portion.
  const extras = (allocs, indent, named) => {
    const mods = new Map(), notes = new Map();
    const add = (map, text, q) => { const m = String(text).match(/^(.*?)\s+-\s+(\d+)$/); const key = m ? m[1] : text, n = (m ? +m[2] : 1) * q; map.set(key, (map.get(key) || 0) + n); };
    for (const a of allocs) {
      for (const m of a.modifiers || []) add(mods, m, a.qty);
      for (const n of a.notes || []) add(notes, n, a.qty);
    }
    if (named) {
      for (const [k, q] of [...(showMods ? mods : []), ...(showNotes ? notes : [])]) { row(`${k} - ${q}`, null, { indent }); spacing(true); }
      return;
    }
    if (showMods) for (const [m, q] of mods) { row(m, q, { indent }); spacing(true); }
    if (showNotes) for (const [n, q] of notes) { row('* ' + n, q, { indent }); spacing(true); }
  };
  const groupBy = (arr, fn) => { const m = new Map(); for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  const varietyGroups = allocs => groupBy(allocs, a => a.variety_name);
  const colHead = () => { if (showVariety || showQty) { row(showVariety ? 'DOSA VARIETY' : '', showQty ? 'QTY' : null, { bold }); } };

  divider();
  if (L.format === 'by_token') {
    for (const [tok, allocs] of groupBy(data.allocations, a => a.token || a.kot_no || '-')) {
      const extra = [on('kot_ref', 'rows') && allocs[0].kot_no ? `KOT ${allocs[0].kot_no}` : null, on('customer', 'rows') && allocs[0].customer ? allocs[0].customer : null].filter(Boolean);
      wrapEmit(`TOKEN ${tok}${extra.length ? ' (' + extra.join(', ') + ')' : ''}`, { bold });
      for (const [v, items] of varietyGroups(allocs)) {
        row(showVariety ? v : '', showQty ? items.reduce((s, a) => s + a.qty, 0) : null);
        extras(items, 2);
        spacing(true);
      }
      spacing(false);
    }
  } else {
    colHead();
    for (const [v, items] of varietyGroups(data.allocations)) {
      row(showVariety ? v : '', showQty ? items.reduce((s, a) => s + a.qty, 0) : null);
      extras(items, 2, true);
      if (L.format === 'by_variety') {
        const refs = refsFor(items);
        if (refs.length) wrapEmit('  ' + refs.join(' '), { width: W });
      }
      spacing(false);
    }
    if (L.format === 'totals_then_tokens') {
      divider();
      wrapEmit('TOKEN DETAILS', { bold });
      for (const [tok, allocs] of groupBy(data.allocations, a => a.token || a.kot_no || '-')) {
        const bits = allocs.map(a => `${a.variety_name} x${a.qty}${(showMods && a.modifiers.length) || (showNotes && a.notes.length) ? ' (' + [...(showMods ? a.modifiers : []), ...(showNotes ? a.notes : [])].join(', ') + ')' : ''}`);
        wrapEmit(`${tok}: ${bits.join('; ')}`);
        spacing(false);
      }
    }
  }

  // ---- footer ----
  const foot = order('footer').filter(k => k !== 'token' || tokens.length);
  if (foot.length) {
    divider();
    for (const key of foot) {
      const t = infoLine(key);
      if (t) wrapEmit(t, { align: L.info_align, bold: key === 'total_portions' && bold, big: key === 'total_portions' && big });
    }
  }
  if (!L.auto_length) while (lines.length < Math.max(1, L.fixed_lines | 0)) gap();

  return { lines, cols: W, paper: template.paper_size, text: lines.map(l => l.text.replace(/\s+$/, '')).join('\n'), font_size: L.font_size };
}

function sampleData(outletName = 'Your Outlet') {
  const mk = (variety, qty, token, kot, modifiers = [], notes = [], customer = null) => ({ variety_name: variety, qty, token, kot_no: kot, customer, modifiers, notes });
  return {
    outlet_name: outletName, tawa: 'Tawa 1', batch_number: 'B-024', started_at: Date.now() - 4 * 60000, printed_at: Date.now(), prepared_by: 'Dosa Master', batch_id: 0,
    allocations: [
      mk('Masala Dosa', 3, '1042', '88', ['Extra butter'], [], 'Asha'),
      mk('Masala Dosa', 2, '1045', '91', [], ['Less spicy potato, serve chutney on the side please']),
      mk('Plain Dosa', 3, '1042', '88', ['No oil']),
      mk('Onion Dosa', 2, '1045', '91', ['No onion']),
      mk('Set Dosa', 2, '1047', '93'),
    ],
  };
}

module.exports = { render, sampleData, wrapText, fmtTime, fmtClock };
