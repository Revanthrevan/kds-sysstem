// Reads what Petpooja sends to a network printer (ESC/POS bytes) and turns it into an order.
// Kept separate from printing on purpose: nothing in this file can print.
const zlib = require('zlib');

// ---- ESC/POS cleanup (approximate: calibrate with your real captures) ----
function toText(buf) {
  let s = buf.toString('latin1');
  s = s.replace(/\x1b@/g, '');                       // init
  s = s.replace(/\x1b[\x21-\x7e][\x00-\x7f]?/g, ''); // ESC cmd + 1 param
  s = s.replace(/\x1d[\x21-\x7e][\x00-\x7f]{0,2}/g, ''); // GS cmd (cut, size...)
  s = s.replace(/\x0c/g, '\n');                      // a page break is also a line break
  s = s.replace(/[\x00-\x08\x0b\x0e-\x1f\x7f]/g, ''); // other control chars
  return s.replace(/\r/g, '\n');
}

// ---- Epson driver prints: the slip arrives as a picture (ESC/POS "store graphic" blocks) ----
const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function monoPng(width, height, rows) {          // rows: width/8 bytes per line, bit 1 = white
  const stride = width >> 3, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 1; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
// Finds GS 8 L (store graphics, fn 112) blocks, stacks them top to bottom, trims empty paper at the ends.
function decodeSlip(buf) {
  const blocks = [];
  for (let i = 0; i + 17 < buf.length; i++) {
    if (buf[i] !== 0x1d || buf[i + 1] !== 0x38 || buf[i + 2] !== 0x4c) continue;
    const len = buf.readUInt32LE(i + 3), a = i + 7;
    if (buf[a] !== 0x30 || buf[a + 1] !== 0x70) continue;
    const w = buf.readUInt16LE(a + 6), ht = buf.readUInt16LE(a + 8), stride = (w + 7) >> 3;
    const data = buf.subarray(a + 10, a + 10 + stride * ht);
    if (w && ht && data.length === stride * ht && len >= 10 + data.length) blocks.push({ w, ht, stride, data });
    i = a + len - 1;
  }
  if (!blocks.length) return null;
  const stride = Math.max(...blocks.map(b => b.stride));
  let rows = Buffer.concat(blocks.map(b => {
    if (b.stride === stride) return b.data;
    const o = Buffer.alloc(stride * b.ht);
    for (let y = 0; y < b.ht; y++) b.data.copy(o, y * stride, y * b.stride, (y + 1) * b.stride);
    return o;
  }));
  let h = rows.length / stride;
  const blank = y => { for (let x = 0; x < stride; x++) if (rows[y * stride + x]) return false; return true; };
  let top = 0, end = h;
  while (top < end && blank(top)) top++;
  while (end > top && blank(end - 1)) end--;
  if (end <= top) return null;
  top = Math.max(0, top - 8); end = Math.min(h, end + 8);
  rows = rows.subarray(top * stride, end * stride); h = end - top;
  const inv = Buffer.from(rows); for (let i = 0; i < inv.length; i++) inv[i] ^= 0xff;   // data: 1 = black; PNG: 1 = white
  return 'data:image/png;base64,' + monoPng(stride * 8, h, inv).toString('base64');
}

const isNum = s => /^\d+$/.test(s);
const DASHES = /^-+$/;

// Petpooja prints Item / Special Note / Qty as columns, and each cell wraps by character width, so a plain-text driver gives
// lines like "Butter Masala" / "Dosa (Classic)" / "Add On For" / "Dosa: Vegan -" / "1" / "[Note] Dry" / "1".
// Rows end at the quantity. Inside a row the note starts at the first "Add On ..." or "[Note]" line (or "--" = no note); everything
// before it is the item name, joined back together. A digit that wrapped off an add-on line ("Vegan -" / "1") is that add-on's count.
const NOTE_START = /^(add[\s-]*on\b|\[note\])/i;
const ADDON_HEAD = /^(add[\s-]*on\s+for\s+[^:]*:)\s*(.*)$/i;
function rowToItem(lines, qty) {
  let m = lines.findIndex((l, i) => i > 0 && (NOTE_START.test(l) || DASHES.test(l)));
  let nameLines, noteLines;
  if (m >= 0) { nameLines = lines.slice(0, m); noteLines = lines.slice(m).filter(l => !DASHES.test(l)); }
  else { let k = 1; while (k < lines.length && /^\(.*\)$/.test(lines[k])) k++; nameLines = lines.slice(0, k); noteLines = lines.slice(k); }   // one-line notes without a marker
  // wrapped note lines are joined back into whole notes: "Add On For Dosa:" / "Vegan - 1" / "[Note] Dry"
  const notes = [];
  for (const l of noteLines) { if (!notes.length || NOTE_START.test(l)) notes.push(l); else notes[notes.length - 1] += ' ' + l; }
  const out = [];
  for (const n of notes) {
    const h = n.match(ADDON_HEAD);
    if (h) { out.push(h[1]); if (h[2]) out.push(...h[2].split(/(?<=\s-\s\d+)\s+(?=\S)/)); } else out.push(n);
  }
  return { qty, name: nameLines.join(' '), note: out.join('\n') };
}
function parseColumns(rest) {
  const items = [];
  let row = [];
  for (let i = 0; i < rest.length; i++) {
    const l = rest[i];
    if (isNum(l)) {
      if (!row.length) continue;                                                   // a stray number before any text
      if (row.length > 1 && /\s-$/.test(row[row.length - 1])) { row[row.length - 1] += ' ' + l; continue; }   // "Vegan -" + "1"
      // "Test Item" + "1" + note + qty: the digit belongs to the name when a note (one or more lines) and a qty follow
      if (row.length === 1) {
        let j = i + 1; const txt = []; while (j < rest.length && !isNum(rest[j])) txt.push(rest[j++]);
        if (txt.length && j < rest.length) {
          const n = txt.join(' ');
          items.push({ qty: +rest[j], name: `${row[0]} ${l}`, note: DASHES.test(n) ? '' : n }); row = []; i = j; continue;
        }
      }
      items.push(rowToItem(row, +l)); row = []; continue;
    }
    row.push(l);
  }
  return items;
}

// The column header is "Item  Special Note  Qty." on one line, or wrapped over up to four lines (Item / Special / Note / Qty.)
function headerEnd(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (!/^item/i.test(lines[i])) continue;
    let acc = '';
    for (let j = i; j < Math.min(lines.length, i + 4); j++) {
      acc += lines[j].toLowerCase().replace(/\s+/g, '');
      if (/^itemspecialnoteqty\.?$/.test(acc) || /^itemqty\.?$/.test(acc)) return j;
      if (!'itemspecialnoteqty.'.startsWith(acc.slice(0, Math.min(acc.length, 19)))) break;
    }
  }
  return -1;
}

// Real KOT or something else (bill test, token slip, empty probe)? Only a KOT may become an order.
const isKot = p => !!(p && (p.image || (p.items && p.items.length) || p.kotNo));

// Turns one print job from Petpooja into a plain order object (no database here).
function parseKot(buf) {
  const image = decodeSlip(buf);
  if (image) return { kotNo: null, token: null, customer: null, table: null, type: null, items: [], lines: [], image, unreadable: false };
  const text = toText(buf);
  const high = (text.match(/[\x80-\xff]/g) || []).length;
  const unreadable = !/[A-Za-z]{3,}/.test(text) || high / Math.max(text.length, 1) > 0.1;  // picture data, not text
  const lines = unreadable ? [] : text.split('\n').map(l => l.trim()).filter(l => l && !/^[-=.*_~]{3,}$/.test(l));

  let kotNo = null, table = null, type = null, token = null, customer = null;
  for (const l of lines) {
    let m;
    if (!kotNo && (m = l.match(/^kot\b\s*(?:no\.?)?\s*[-:#.]?\s*(\d+)\s*$/i))) kotNo = m[1];
    else if (!table && (m = l.match(/^(?:table|tbl)\s*(?:no\.?)?\s*[-:#.]?\s*(.+)$/i))) table = m[1].trim();
    else if (!token && (m = l.match(/^token\s*(?:no\.?)?\s*[-:#.]?\s*(\w+)\s*$/i))) token = m[1];
    else if (!customer && (m = l.match(/^(?:customer|name)\s*(?:name)?\s*[-:#.]\s*(.+)$/i)) && m[1].trim()) customer = m[1].trim();
    else if (!type && /^(dine[\s-]*in|take[\s-]*away|takeaway|delivery|pick[\s-]*up)\b/i.test(l)) type = l;
  }

  let items = [];
  const head = headerEnd(lines);
  if (head >= 0) items = parseColumns(lines.slice(head + 1));
  if (!items.length) {                       // simple one-line-per-item layouts
    for (const l of lines) {
      let m = l.match(/^(\d+)\s*[xX]?\s+(.+)$/);
      if (m) { items.push({ qty: +m[1], name: m[2], note: '' }); continue; }
      m = l.match(/^(.+?)\s+[xX]\s*(\d+)$/);
      if (m) items.push({ qty: +m[2], name: m[1], note: '' });
    }
  }
  return { kotNo, token: token || kotNo, customer, table, type, items, lines, image: null, unreadable };
}

// Two KOTs can arrive as one print job, separated by a page break. A page with its own "KOT - N" line starts a new KOT;
// a page without one is the rest of a long KOT. A single KOT is returned byte for byte.
const hasKotNo = buf => /^\s*kot\b\s*(?:no\.?)?\s*[-:#.]?\s*\d+\s*$/im.test(toText(buf));
function splitJobs(buf) {
  if (!buf.includes(0x0c) || decodeSlip(buf)) return [buf];
  const parts = [];
  let start = 0, seen = false;
  for (let p = 0; p < buf.length;) {
    const ff = buf.indexOf(0x0c, p), end = ff < 0 ? buf.length : ff + 1, own = hasKotNo(buf.subarray(p, end));
    if (own && seen) { parts.push(buf.subarray(start, p)); start = p; }
    seen = seen || own; p = end;
  }
  parts.push(buf.subarray(start));
  return parts;
}

// When was this KOT printed? Petpooja writes "02/01/27 15:04" on it (day first). A KOT that waited in a print queue arrives late, and it is as old
// as its print. Anything odd (no time, the future, older than a week) counts as printed now. Without AM or PM the later of both readings is taken,
// so a 12-hour clock can never make a new order look old.
const LATE_MS = 5 * 60000, WEEK_MS = 7 * 86400000;
function printedAt(lines, now = Date.now()) {
  for (const l of lines || []) {
    const m = l.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})[\s,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?\b/i); if (!m) continue;
    const day = +m[1], month = +m[2], year = +m[3] % 100 + 2000, half = (m[6] || '').toLowerCase(); let hour = +m[4];
    if (half) hour = hour % 12 + (half === 'pm' ? 12 : 0);
    const at = h => new Date(year, month - 1, day, h, +m[5]).getTime(), d = new Date(year, month - 1, day);
    if (d.getMonth() !== month - 1 || hour > 23 || +m[5] > 59) return now;
    let t = at(hour); if (!half && hour <= 12 && at(hour % 12 + 12) <= now + LATE_MS) t = at(hour % 12 + 12);
    return now - t > LATE_MS && now - t < WEEK_MS ? t : now;
  }
  return now;
}

module.exports = { printedAt, splitJobs, isKot, parseKot, decodeSlip, toText, parseColumns };
