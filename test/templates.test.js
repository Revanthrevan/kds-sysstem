const test = require('node:test');
const assert = require('node:assert/strict');
const t = require('../src/templates');
const { render, sampleData } = require('../src/renderer');
const { freshDb } = require('./helpers');
const dbm = require('../src/db');

const base = db => t.list(db)[0];
const setField = (cfg, key, section, patch) => cfg.map(f => f.key === key && f.section === section ? { ...f, ...patch } : f);
const textOf = (tpl, data = sampleData('Dakshin Thindi'), reprint) => render({ data, template: tpl, reprint });

test('template: create, edit, duplicate, activate/deactivate, default rules', () => {
  const db = freshDb();
  const sys = base(db);
  assert.equal(sys.name, 'Dosa Production Summary');
  assert.equal(sys.is_default, true);
  const mine = t.create(db, 'a', { ...sys, name: 'Evening slip' });
  assert.equal(mine.version, 1);
  const edited = t.update(db, 'a', mine.id, { ...mine, name: 'Evening slip v2', copies: 2 });
  assert.equal(edited.version, 2); assert.equal(edited.copies, 2);
  const dup = t.duplicate(db, 'a', mine.id);
  assert.equal(dup.name, 'Evening slip v2 (copy)');
  t.setDefault(db, 'a', mine.id);
  assert.equal(t.getTemplate(db, mine.id).is_default, true);
  assert.equal(t.getTemplate(db, sys.id).is_default, false);
  t.setActive(db, 'a', mine.id, false);                       // the default is switched off: another active one takes over
  assert.equal(t.list(db).filter(x => x.is_default).length, 1);
  assert.equal(t.list(db).find(x => x.is_default).is_active, true);
  assert.throws(() => t.setDefault(db, 'a', mine.id), /Activate/);
  t.setActive(db, 'a', dup.id, false);
  assert.throws(() => t.setActive(db, 'a', sys.id, false), /At least one/);
});

test('template validation rejects bad input', () => {
  const db = freshDb(), s = base(db);
  assert.throws(() => t.create(db, 'a', { ...s, name: '' }), /name/i);
  assert.throws(() => t.create(db, 'a', { ...s, paper_size: '100mm' }), /Paper/);
  assert.throws(() => t.create(db, 'a', { ...s, copies: 9 }), /Copies/);
  assert.throws(() => t.create(db, 'a', { ...s, layout_configuration: { ...s.layout_configuration, format: 'x' } }), /format/i);
  assert.throws(() => t.create(db, 'a', { ...s, field_configuration: [{ key: 'bogus', section: 'rows', enabled: true }] }), /Unknown field/);
  assert.throws(() => t.create(db, 'a', { ...s, field_configuration: [{ key: 'variety', section: 'footer', enabled: true }] }), /cannot appear/);
  const none = setField(setField(s.field_configuration, 'variety', 'rows', { enabled: false }), 'qty', 'rows', { enabled: false });
  assert.throws(() => t.create(db, 'a', { ...s, field_configuration: none }), /at least/i);
  assert.throws(() => t.create(db, 'a', { ...s, printer_route_id: 999 }), /not configured/);
});

test('restoring defaults resets the built-in template and keeps custom templates', () => {
  const db = freshDb(), sys = base(db);
  const custom = t.create(db, 'a', { ...sys, name: 'Custom A', paper_size: '58mm' });
  const changed = t.update(db, 'a', sys.id, { ...sys, name: 'Messed up', paper_size: '58mm', layout_configuration: { ...sys.layout_configuration, font_size: 'large' } });
  const back = t.restoreDefaults(db, 'a');
  assert.equal(back.name, 'Dosa Production Summary'); assert.equal(back.paper_size, '80mm'); assert.equal(back.layout_configuration.font_size, 'normal');
  assert.equal(back.version, changed.version + 1);
  assert.equal(t.getTemplate(db, custom.id).name, 'Custom A');
  assert.equal(t.list(db).length, 2);
});

test('stale save is refused instead of silently overwriting a newer version', () => {
  const db = freshDb(), s = base(db);
  const a = t.update(db, 'admin1', s.id, { ...s, name: 'Admin 1 edit' });
  assert.throws(() => t.update(db, 'admin2', s.id, { ...s, name: 'Admin 2 edit' }), e => e.status === 409 && e.extra.current.name === 'Admin 1 edit');
  assert.equal(t.getTemplate(db, s.id).name, 'Admin 1 edit');
  assert.equal(a.version, 2);
});

test('field visibility and order change the slip', () => {
  const db = freshDb(), s = base(db);
  const full = textOf(s).text;
  assert.match(full, /Tawa: Tawa 1/); assert.match(full, /Batch: B-024/);
  // hide tawa and batch
  let cfg = setField(setField(s.field_configuration, 'tawa', 'header', { enabled: false }), 'batch_number', 'header', { enabled: false });
  const hidden = textOf({ ...s, field_configuration: cfg }).text;
  assert.doesNotMatch(hidden, /Tawa:/); assert.doesNotMatch(hidden, /Batch:/);
  // reorder header: print time before tawa
  const hdr = s.field_configuration.filter(f => f.section === 'header');
  const rest = s.field_configuration.filter(f => f.section !== 'header');
  const pt = hdr.find(f => f.key === 'print_time'), tw = hdr.find(f => f.key === 'tawa');
  const reordered = [pt, ...hdr.filter(f => f !== pt), ...rest];
  const txt = textOf({ ...s, field_configuration: reordered }).text;
  assert.ok(txt.indexOf('Print time') < txt.indexOf('Tawa:'), 'print time first');
  assert.ok(full.indexOf('Tawa:') < full.indexOf('Print time'), 'default order unchanged');
  // quantity column off, modifiers off, notes off
  cfg = setField(setField(setField(s.field_configuration, 'qty', 'rows', { enabled: false }), 'modifiers', 'rows', { enabled: false }), 'notes', 'rows', { enabled: false });
  const lean = textOf({ ...s, field_configuration: cfg }).text;
  assert.doesNotMatch(lean, /QTY/); assert.doesNotMatch(lean, /Extra butter/); assert.doesNotMatch(lean, /Less spicy/);
  // footer items: customers + kots on
  cfg = setField(setField(s.field_configuration, 'customer', 'footer', { enabled: true }), 'kot_ref', 'footer', { enabled: true });
  const foot = textOf({ ...s, field_configuration: cfg }).text;
  assert.match(foot, /KOT: 88, 91, 93/); assert.match(foot, /CUSTOMERS: Asha/);
});

test('three formats, long notes wrap without clipping, label can never be removed', () => {
  const db = freshDb(), s = base(db);
  for (const format of ['by_variety', 'by_token', 'totals_then_tokens']) {
    for (const paper of ['80mm', '58mm', 'A4']) {
      const out = textOf({ ...s, paper_size: paper, layout_configuration: { ...s.layout_configuration, format } });
      for (const l of out.lines) assert.ok(l.text.length <= out.cols, `${format}/${paper}: "${l.text}"`);
      assert.match(out.text, /NOT ORIGINAL KOT/); assert.match(out.text, /TOTAL PORTIONS: 12/);
    }
  }
  assert.match(textOf({ ...s, layout_configuration: { ...s.layout_configuration, format: 'by_token' } }).text, /TOKEN 1042/);
  assert.match(textOf({ ...s, layout_configuration: { ...s.layout_configuration, format: 'totals_then_tokens' } }).text, /TOKEN DETAILS[\s\S]*1042:/);
  // notes: every word of a long note still appears (wrapped, not cut)
  const long = sampleData(); long.allocations[1].notes = ['Less spicy potato, serve chutney on the side please and cut the dosa in four pieces']; 
  const out = textOf({ ...s, paper_size: '58mm', layout_configuration: { ...s.layout_configuration, format: 'by_token' } }, long).text.replace(/\s+/g, ' ');
  for (const w of 'serve chutney on the side please and cut the dosa in four pieces'.split(' ')) assert.ok(out.includes(w), w);
  // no wrapping: cut to width with a marker, never wider
  const nw = textOf({ ...s, paper_size: '58mm', layout_configuration: { ...s.layout_configuration, wrap: false } }, long);
  for (const l of nw.lines) assert.ok(l.text.length <= 32);
  // title switched off: the "not original KOT" label is still there
  const noTitle = textOf({ ...s, field_configuration: setField(s.field_configuration, 'title', 'header', { enabled: false }) }).text;
  assert.match(noTitle, /NOT ORIGINAL KOT/);
});

test('reprint is always labelled; fixed length pads; font and spacing options apply', () => {
  const db = freshDb(), s = base(db);
  assert.match(textOf(s, sampleData(), { n: 2 }).text, /\*\*\* REPRINT 2 \*\*\*/);
  const off = setField(s.field_configuration, 'reprint', 'header', { enabled: false });
  assert.match(textOf({ ...s, field_configuration: off }, sampleData(), { n: 1 }).text, /REPRINT 1/);
  assert.doesNotMatch(textOf(s).text, /REPRINT/);
  const fixed = textOf({ ...s, layout_configuration: { ...s.layout_configuration, auto_length: false, fixed_lines: 60 } });
  assert.equal(fixed.lines.length, 60);
  const compact = textOf({ ...s, layout_configuration: { ...s.layout_configuration, font_size: 'compact' } });
  assert.equal(compact.cols, 64);
  const spaced = textOf({ ...s, layout_configuration: { ...s.layout_configuration, line_spacing: 2 } });
  assert.ok(spaced.lines.length > textOf(s).lines.length);
  const noDiv = textOf({ ...s, layout_configuration: { ...s.layout_configuration, dividers: false } }).text;
  assert.doesNotMatch(noDiv, /-{20}/);
});
