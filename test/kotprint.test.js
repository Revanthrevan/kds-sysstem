const test = require('node:test');
const assert = require('node:assert/strict');
const { parseKot, isKot } = require('../src/kot');
const rawprint = require('../src/rawprint');
const { startApi } = require('./helpers');

const KOT7 = Buffer.from('Running Table\r\ntest\r\n31/10/26 11:45\r\nKOT - 7\r\nDine In\r\nTable No: 1\r\nItem\r\nSpecial\r\nNote\r\nQty.\r\nButter Masala Dosa\r\n(Classic)\r\n--\r\n1\r\n', 'latin1');

test('real KOT-7 (header wrapped over four lines, name wrapped over two) is read correctly', () => {
  const p = parseKot(KOT7);
  assert.equal(p.kotNo, '7'); assert.equal(p.table, '1'); assert.equal(p.type, 'Dine In');
  assert.deepEqual(p.items, [{ qty: 1, name: 'Butter Masala Dosa (Classic)', note: '' }]);
});

test('header on one line with a variant line and a note', () => {
  const p = parseKot(Buffer.from('KOT - 8\r\nTable No: 2\r\nItem Special Note Qty.\r\nButter Masala Dosa\r\n(Classic)\r\n--\r\n1\r\nGarlic Masala Dosa\r\nno onion\r\n2\r\n', 'latin1'));
  assert.deepEqual(p.items, [{ qty: 1, name: 'Butter Masala Dosa (Classic)', note: '' }, { qty: 2, name: 'Garlic Masala Dosa', note: 'no onion' }]);
});

test('probes, bills and token slips are not KOTs', () => {
  assert.equal(isKot(parseKot(Buffer.from([0x0a]))), false);
  assert.equal(isKot(parseKot(Buffer.from('Bill\r\nSub Total 100\r\nThank you\r\n', 'latin1'))), false);
  assert.equal(isKot(parseKot(KOT7)), true);
});

test('raw feed and cut are added once, only in receipt mode', () => {
  const b = rawprint.prepare(KOT7, { mode: 'receipt', cut: true });
  assert.ok(b.subarray(0, KOT7.length).equals(KOT7)); assert.ok(b.includes(Buffer.from([0x1d, 0x56])));
  assert.ok(rawprint.prepare(KOT7, { mode: 'receipt', cut: false }).equals(KOT7));
  const withCut = Buffer.concat([KOT7, Buffer.from([0x1d, 0x56, 0x00])]);
  assert.ok(rawprint.prepare(withCut, { mode: 'receipt', cut: true }).equals(withCut));
});

test('Automatic KOT Printing: OFF only shows on the board, ON prints once; repeats and junk never print', async () => {
  const sent = [];
  const api = await startApi({ kotPrinter: async (cfg, raw) => { sent.push({ cfg, raw }); } });
  const wait = () => new Promise(r => setTimeout(r, 25));
  try {
    assert.equal(api.app.onKot(parseKot(Buffer.from([0x0a])), Buffer.from([0x0a])), null, 'empty probe is ignored');
    assert.equal((await api.call('GET', '/api/kot-print')).body.enabled, false);
    const a = Buffer.from(KOT7.toString('latin1').replace('KOT - 7', 'KOT - 70'), 'latin1');
    const o0 = api.app.onKot(parseKot(a), a); await wait();
    assert.ok(o0.id, 'shown on the board'); assert.equal(sent.length, 0, 'OFF: nothing is printed');

    assert.equal((await api.call('PUT', '/api/kot-print', { enabled: true })).status, 401, 'only the admin can change it');
    const put = await api.call('PUT', '/api/kot-print', { enabled: true }, api.admin);
    assert.equal(put.status, 200); assert.equal(put.body.enabled, true);

    const o = api.app.onKot(parseKot(KOT7), KOT7); await wait();
    assert.equal(sent.length, 1);
    const slip = sent[0].raw.toString('latin1');
    assert.ok(slip.includes('Special') && slip.includes('Qty.') && slip.includes('Butter Masala Dosa') && slip.includes('(Classic)') && slip.includes('31/10/26 11:45') && !slip.includes('test'), 'plain-text capture is printed in the POS layout, with the POS date and without the extra header line');
    assert.ok(slip.split('\n').some(l => /^Item\s+Special Note\s+Qty\./.test(l)), 'the Item / Special Note / Qty. heading is one row, not one word per line');
    assert.equal(o.items[0].name, 'Butter Masala Dosa (Classic)');

    assert.equal(api.app.onKot(parseKot(KOT7), KOT7), null, 'the same print job again within seconds is not a second order');
    await api.app.forwardKot(o.id, KOT7); await wait();
    assert.equal(sent.length, 1, 'one order is never printed twice');

    const b = Buffer.from(KOT7.toString('latin1').replace('KOT - 7', 'KOT - 8'), 'latin1');
    api.app.onKot(parseKot(b), b); await wait(); assert.equal(sent.length, 2, 'the next KOT prints');

    await api.call('PUT', '/api/kot-print', { enabled: false }, api.admin);
    const c = Buffer.from(KOT7.toString('latin1').replace('KOT - 7', 'KOT - 9'), 'latin1');
    api.app.onKot(parseKot(c), c); await wait(); assert.equal(sent.length, 2, 'OFF again: board only');
    assert.equal((await api.call('POST', `/api/orders/${o.id}/reprint-kot`, {})).status, 404, 'there is no reprint button or route');
  } finally { await api.close(); }
});

test('a printer failure never loses the order, is reported, and is not retried into a duplicate', async () => {
  let calls = 0;
  const api = await startApi({ kotPrinter: async () => { calls++; throw new Error('No default printer'); } });
  try {
    await api.call('PUT', '/api/kot-print', { enabled: true }, api.admin);
    const o = api.app.onKot(parseKot(KOT7), KOT7); await new Promise(r => setTimeout(r, 25));
    assert.ok(o.id); assert.equal(calls, 1);
    const last = (await api.call('GET', '/api/kot-print')).body.last; assert.equal(last.ok, false); assert.match(last.error, /No default printer/);
  } finally { await api.close(); }
});

test('network mode delivers the exact bytes to a printer', async () => {
  const net = require('net'); const got = [];
  const srv = net.createServer(s => { s.on('data', d => got.push(d)); }); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    await rawprint.sendRaw({ mode: 'network', host: '127.0.0.1', port: srv.address().port, cut: false }, KOT7, { kotPort: 9100 });
    await new Promise(r => setTimeout(r, 50));
    assert.ok(Buffer.concat(got).equals(KOT7));
  } finally { srv.close(); }
});

test('a KOT that already carries printer commands is passed on byte for byte', async () => {
  const sent = [];
  const api = await startApi({ kotPrinter: async (cfg, raw) => { sent.push(raw); } });
  try {
    await api.call('PUT', '/api/kot-print', { enabled: true }, api.admin);
    const fancy = Buffer.concat([Buffer.from([0x1b, 0x40, 0x1b, 0x61, 0x01]), Buffer.from(KOT7.toString('latin1').replace('KOT - 7', 'KOT - 71'), 'latin1')]);
    api.app.onKot(parseKot(fancy), fancy); await new Promise(r => setTimeout(r, 25));
    assert.equal(sent.length, 1); assert.ok(sent[0].equals(fancy));
  } finally { await api.close(); }
});

const kotText = (...body) => Buffer.from(['Running Table', '01/11/26 10:25', 'KOT - 7', 'Dine In', 'Table No: 1', 'Item', 'Special', 'Note', 'Qty.', ...body].join('\r\n') + '\r\n', 'latin1');

test('real KOT with add-on and note: one item, the note is never an item of its own', () => {
  const one = parseKot(kotText('Butter Masala Dosa', '(Palya On Sid)', 'Add On For Dosa:', 'Vegan -', '1', '[Note] Dry', '1'));
  assert.deepEqual(one.items, [{ qty: 1, name: 'Butter Masala Dosa (Palya On Sid)', note: 'Add On For Dosa:\nVegan - 1\n[Note] Dry' }]);
  const two = parseKot(kotText('Butter Masala Dosa', '(Classic)', 'Add On For Dosa:', 'Vegan -', '1', '1', 'Techa Masala Dosa', '(Palya On Sid)', '[Note] Dry', '1', 'Plain Dosa', '(Classic)', '--', '2'));
  assert.deepEqual(two.items.map(i => [i.name, i.qty, i.note]), [
    ['Butter Masala Dosa (Classic)', 1, 'Add On For Dosa:\nVegan - 1'], ['Techa Masala Dosa (Palya On Sid)', 1, '[Note] Dry'], ['Plain Dosa (Classic)', 2, '']]);
  assert.deepEqual(parseKot(kotText('Paneer Butter Masala', 'Dosa', '(Classic)', '--', '3')).items, [{ qty: 3, name: 'Paneer Butter Masala Dosa (Classic)', note: '' }]);
});

test('menu item is found from the full POS name (variant and the word Dosa are ignored)', async () => {
  const api = await startApi();
  try {
    const m = await api.call('POST', '/api/menu', { name: 'Butter Masala' }, api.admin); assert.equal(m.status, 200);
    const b = kotText('Butter Masala Dosa', '(Palya On Sid)', 'Add On For Dosa:', 'Vegan -', '1', '[Note] Dry', '1');
    const o = api.app.onKot(parseKot(b), b);
    assert.equal(o.items.length, 1); assert.ok(o.items[0].menuItemId, 'matched to the menu item Butter Masala');
  } finally { await api.close(); }
});

test('KOT slip layout: fills the 80 mm paper, aligned columns, bold name, one note per line, no extra header line', () => {
  const { render } = require('../src/kotslip');
  const buf = render({ kotNo: '7', type: 'Dine In', table: '1', stampText: '01/11/26 10:25',
    items: [{ qty: 1, name: 'Butter Masala Dosa (Palya On Sid)', note: 'Add On For Dosa:\nVegan - 1\n[Note] Dry' }, { qty: 2, name: 'Plain Dosa (Classic)', note: '' }] });
  const text = buf.toString('latin1').replace(/\x1b[@]|\x1bE[\x00\x01]/g, '');
  const lines = text.split('\n').filter(Boolean);
  assert.ok(lines.every(l => l.length <= 48), 'no line is wider than the paper');
  assert.equal(lines.filter(l => l.length === 48 && /^-+$/.test(l)).length, 3, 'three full-width dashed lines');
  assert.match(lines[0], /^\s+Running Table$/); assert.match(lines[1], /01\/11\/26 10:25/); assert.match(lines[2], /KOT - 7/);
  assert.ok(!text.includes('test'));
  const rows = lines.slice(lines.findIndex(l => /^Item\s+Special Note\s+Qty\.$/.test(l)) + 2, -1);
  assert.equal(rows[0].trimEnd().length, 48); assert.match(rows[0], /^Butter Masala Dosa\s+Add On For Dosa:\s+1$/);
  assert.match(rows[1], /^\(Palya On Sid\)\s+Vegan - 1\s*$/); assert.match(rows[2], /^\s+\[Note\] Dry\s*$/);
  assert.match(rows[3], /^Plain Dosa\s+--\s+2$/); assert.match(rows[4], /^\(Classic\)\s*$/);
  assert.ok(buf.includes(Buffer.from([0x1b, 0x45, 1])), 'bold is used');
});

test('paper width is a setting: 58 mm, 80 mm or 80 mm small text, admin only', async () => {
  const api = await startApi();
  try {
    assert.equal((await api.call('GET', '/api/kot-print')).body.cols, 48, 'default is 80 mm');
    assert.equal((await api.call('PUT', '/api/kot-print', { cols: 32 })).status, 401);
    assert.equal((await api.call('PUT', '/api/kot-print', { cols: 50 }, api.admin)).status, 400);
    const r = await api.call('PUT', '/api/kot-print', { cols: 32 }, api.admin); assert.equal(r.body.cols, 32);
    assert.equal(r.body.enabled, false, 'changing the width does not switch printing on');
  } finally { await api.close(); }
});

// the shop's own captures from the real Petpooja (text-only driver), unedited
test('real captures: KOT 5, 7 and 8 and the form feed are read exactly as printed', () => {
  const fs = require('node:fs'), path = require('node:path');
  const fx = n => parseKot(fs.readFileSync(path.join(__dirname, 'fixtures', n)));
  assert.deepEqual(fx('kot5-real.bin').items, [
    { qty: 1, name: 'Butter Masala Dosa (Classic)', note: 'Add On For Dosa:\nVegan - 1' },
    { qty: 1, name: 'Techa Masala Dosa (Palya On Sid)', note: '[Note] Dry' }]);
  assert.deepEqual(fx('kot7-real.bin').items, [{ qty: 1, name: 'Butter Masala Dosa (Palya On Sid)', note: 'Add On For Dosa:\nVegan - 1\n[Note] Dry' }]);
  assert.deepEqual(fx('kot8-real.bin').items, [{ qty: 1, name: 'Butter Masala Dosa (Palya On Sid)', note: '' }]);
  for (const [f, n] of [['kot5-real.bin', '5'], ['kot7-real.bin', '7'], ['kot8-real.bin', '8']]) { const p = fx(f); assert.equal(p.kotNo, n); assert.equal(p.table, '1'); assert.equal(p.type, 'Dine In'); }
  assert.equal(isKot(fx('formfeed-real.bin')), false, 'a lone form feed is not an order');
  const pic = fx('epson-picture-real.bin');                      // the same POS printed through the Epson driver: a picture
  assert.match(pic.image, /^data:image\/png;base64,/); assert.equal(isKot(pic), true);
});
