// A KOT drawn the way Petpooja prints it, for orders that arrive without a printed KOT (the Petpooja API source):
//   Running Table / date time / KOT - N / Dine In / Table No: N / ---- / Item  Special Note  Qty. / rows
const ESC = 0x1b, GS = 0x1d;
const ascii = s => String(s == null ? '' : s).normalize('NFKD').replace(/[^\x20-\x7e]/g, '?');
const two = n => String(n).padStart(2, '0');
const stamp = ms => { const d = new Date(ms); return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${two(d.getFullYear() % 100)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
function wrap(text, w) {   // word wrap; a word longer than the column is split
  const out = []; let line = '';
  for (let word of ascii(text).split(/\s+/).filter(Boolean)) {
    while (word.length > w) { if (line) { out.push(line); line = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
    if (!line) line = word; else if (line.length + 1 + word.length <= w) line += ' ' + word; else { out.push(line); line = word; }
  }
  if (line) out.push(line); return out.length ? out : [''];
}

// order: { kotNo, type, table, receivedAt, items: [{ qty, name, note }], stampText?: the POS's own date text };
// cols = characters per line: 48 = 80 mm paper, 42 = 80 mm small font, 32 = 58 mm paper.
// Layout (as on the POS slip): centred header, Dine In / Table in bold, dashed line, the column heading, then one block per item:
// the item name in bold (the "(variant)" on its own line), its notes in the middle column one per line, the quantity at the right of the first line.
function render(order, { cols = 48 } = {}) {
  const parts = [];
  const put = (...b) => parts.push(Buffer.from(b)), raw = s => parts.push(Buffer.from(s, 'latin1'));
  const center = s => ' '.repeat(Math.max(0, Math.floor((cols - s.length) / 2))) + s;
  const line = s => raw(s + '\n');
  const bold = on => put(ESC, 0x45, on ? 1 : 0);
  const qtyW = 4, noteW = Math.max(10, Math.floor(cols * 0.4)), nameW = cols - noteW - qtyW - 2;
  const nameLines = n => { const m = String(n || '').match(/^(.*?)\s*(\([^()]*\))\s*$/); return (m && m[1] ? [m[1], m[2]] : [String(n || '')]).flatMap(x => wrap(x, nameW)); };
  const noteLines = t => { const l = String(t || '').split('\n').map(x => x.trim()).filter(Boolean); return (l.length ? l : ['--']).flatMap(x => wrap(x, noteW)); };
  const row = (nm, nt, q, boldName) => { if (boldName && nm) bold(true); raw(nm.padEnd(nameW)); if (boldName && nm) bold(false); line(' ' + nt.padEnd(noteW) + ' ' + q.padStart(qtyW)); };
  const rule = '-'.repeat(cols);

  put(ESC, 0x40);
  if (/dine/i.test(order.type || '')) line(center('Running Table'));
  line(center(ascii(order.stampText || stamp(order.receivedAt || Date.now()))));
  line(center('KOT - ' + ascii(order.kotNo || order.token || '')));
  bold(true);
  if (order.type) line(center(ascii(order.type)));
  if (order.table) line(center('Table No: ' + ascii(order.table)));
  bold(false);
  line(rule);
  row('Item', 'Special Note', 'Qty.', false);
  line(rule);
  (order.items || []).forEach((it, k) => {
    if (k) line('');                                  // a blank line keeps one item apart from the next
    const n = nameLines(it.name), m = noteLines(it.note);
    for (let i = 0; i < Math.max(n.length, m.length); i++) row(n[i] || '', m[i] || '', i === 0 ? String(it.qty) : '', true);
  });
  line(rule);
  return Buffer.concat(parts);
}

module.exports = { render };
