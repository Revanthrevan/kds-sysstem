const { all, get, run, tx, bad, HttpError } = require('./db');
const { audit } = require('./audit');
const { FIELDS, BY_KEY, FORMATS, PAPER, defaultFieldConfig, defaultLayout } = require('./fields');
const printers = require('./printers');

const SYSTEM_KEY = 'dosa_production_summary';
const parse = r => r && ({ ...r, field_configuration: JSON.parse(r.field_configuration), layout_configuration: JSON.parse(r.layout_configuration), is_default: !!r.is_default, is_active: !!r.is_active });
const list = db => all(db, 'SELECT * FROM production_templates ORDER BY is_default DESC, name COLLATE NOCASE').map(parse);
const getTemplate = (db, id) => parse(get(db, 'SELECT * FROM production_templates WHERE id = ?', id));

function validate(db, body) {
  const name = String(body.name || '').trim();
  if (!name) throw bad('Template name is required');
  if (name.length > 80) throw bad('Template name is too long');
  const paper = body.paper_size || '80mm';
  if (!PAPER[paper]) throw bad('Paper size must be 80mm, 58mm or A4');

  const fields = [];
  const seen = new Set();
  for (const f of Array.isArray(body.field_configuration) ? body.field_configuration : []) {
    const def = BY_KEY[f && f.key];
    if (!def) throw bad(`Unknown field "${f && f.key}"`);
    if (!def.sections.includes(f.section)) throw bad(`"${def.label}" cannot appear in the ${f.section}`);
    const id = f.key + '/' + f.section;
    if (seen.has(id)) throw bad(`"${def.label}" is listed twice in the ${f.section}`);
    seen.add(id);
    fields.push({ key: f.key, section: f.section, enabled: !!f.enabled });
  }
  for (const def of FIELDS) {   // any field/place the designer did not send stays available, switched off
    for (const section of def.sections) if (!seen.has(def.key + '/' + section)) fields.push({ key: def.key, section, enabled: false });
  }
  const rowOn = k => fields.some(f => f.key === k && f.section === 'rows' && f.enabled);
  if (!rowOn('variety') && !rowOn('qty')) throw bad('Show at least the dosa variety or the quantity in the rows');

  const l = { ...defaultLayout(), ...(body.layout_configuration || {}) };
  if (!FORMATS[l.format]) throw bad('Unknown slip format');
  if (!['compact', 'normal', 'large'].includes(l.font_size)) throw bad('Font size must be compact, normal or large');
  if (![0, 1, 2].includes(Number(l.line_spacing))) throw bad('Line spacing must be 0, 1 or 2');
  if (!['left', 'center', 'right'].includes(l.align) || !['left', 'center', 'right'].includes(l.info_align)) throw bad('Alignment must be left, center or right');
  const layout = { format: l.format, font_size: l.font_size, line_spacing: Number(l.line_spacing), dividers: !!l.dividers, wrap: !!l.wrap,
    bold_headings: !!l.bold_headings, align: l.align, info_align: l.info_align, auto_length: l.auto_length !== false,
    fixed_lines: Math.min(200, Math.max(1, parseInt(l.fixed_lines, 10) || 24)) };

  const copies = body.copies == null ? 1 : Number(body.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 5) throw bad('Copies must be 1 to 5');

  let routeId = body.printer_route_id ? Number(body.printer_route_id) : null;
  if (routeId) {
    const route = printers.getRoute(db, routeId);
    if (!route) throw bad('That printer is not configured');
    printers.checkTemplateRoute(paper, route);
  }
  return { name, description: String(body.description || '').slice(0, 300), paper, fields, layout, copies, routeId };
}

function create(db, actor, body) {
  const v = validate(db, body);
  return tx(db, () => {
    const now = Date.now();
    const id = Number(run(db, `INSERT INTO production_templates(name, description, template_type, field_configuration, layout_configuration, paper_size, printer_route_id, copies, is_default, is_active, version, created_by, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,0,1,1,?,?,?)`, v.name, v.description, 'dosa_production', JSON.stringify(v.fields), JSON.stringify(v.layout), v.paper, v.routeId, v.copies, actor, now, now).lastInsertRowid);
    if (!get(db, 'SELECT id FROM production_templates WHERE is_default = 1')) run(db, 'UPDATE production_templates SET is_default = 1 WHERE id = ?', id);
    audit(db, actor, 'template_create', 'template', id, { name: v.name });
    return getTemplate(db, id);
  });
}

// expectedVersion stops two admins from silently overwriting each other
function update(db, actor, id, body) {
  const v = validate(db, body);
  return tx(db, () => {
    const cur = getTemplate(db, id);
    if (!cur) throw bad('Template not found');
    if (Number(body.version) !== cur.version) throw new HttpError(409, 'This template was changed by someone else. Reload it to see their changes.', { current: cur });
    run(db, `UPDATE production_templates SET name=?, description=?, field_configuration=?, layout_configuration=?, paper_size=?, printer_route_id=?, copies=?, version=version+1, updated_at=? WHERE id=?`,
      v.name, v.description, JSON.stringify(v.fields), JSON.stringify(v.layout), v.paper, v.routeId, v.copies, Date.now(), id);
    audit(db, actor, 'template_update', 'template', id, { name: v.name, from_version: cur.version });
    return getTemplate(db, id);
  });
}

function duplicate(db, actor, id) {
  const cur = getTemplate(db, id);
  if (!cur) throw bad('Template not found');
  let name = `${cur.name} (copy)`, n = 2;
  while (get(db, 'SELECT id FROM production_templates WHERE lower(name) = lower(?)', name)) name = `${cur.name} (copy ${n++})`;
  const t = create(db, actor, { ...cur, name, printer_route_id: cur.printer_route_id });
  audit(db, actor, 'template_duplicate', 'template', t.id, { from: id });
  return t;
}

function setActive(db, actor, id, active) {
  return tx(db, () => {
    const cur = getTemplate(db, id);
    if (!cur) throw bad('Template not found');
    if (!active) {
      const others = all(db, 'SELECT id FROM production_templates WHERE is_active = 1 AND id != ?', id);
      if (!others.length) throw bad('At least one template must stay active');
      run(db, 'UPDATE production_templates SET is_active = 0, is_default = 0, version = version + 1, updated_at = ? WHERE id = ?', Date.now(), id);
      if (cur.is_default) run(db, 'UPDATE production_templates SET is_default = 1 WHERE id = ?', others[0].id);
    } else run(db, 'UPDATE production_templates SET is_active = 1, version = version + 1, updated_at = ? WHERE id = ?', Date.now(), id);
    audit(db, actor, active ? 'template_activate' : 'template_deactivate', 'template', id);
    return getTemplate(db, id);
  });
}

function setDefault(db, actor, id) {
  return tx(db, () => {
    const cur = getTemplate(db, id);
    if (!cur) throw bad('Template not found');
    if (!cur.is_active) throw bad('Activate the template before making it the default');
    run(db, 'UPDATE production_templates SET is_default = 0 WHERE is_default = 1');
    run(db, 'UPDATE production_templates SET is_default = 1 WHERE id = ?', id);
    audit(db, actor, 'template_set_default', 'template', id);
    return getTemplate(db, id);
  });
}

function systemDefaults() {
  return { name: 'Dosa Production Summary', description: 'Standard production slip grouped by dosa variety.', paper_size: '80mm', copies: 1,
    field_configuration: defaultFieldConfig(), layout_configuration: defaultLayout(), printer_route_id: null };
}

function seedDefault(db) {
  if (get(db, 'SELECT id FROM production_templates WHERE system_key = ?', SYSTEM_KEY)) return;
  const d = systemDefaults(), now = Date.now();
  run(db, `INSERT INTO production_templates(name, description, template_type, system_key, field_configuration, layout_configuration, paper_size, printer_route_id, copies, is_default, is_active, version, created_by, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,NULL,1,?,1,1,'system',?,?)`, d.name, d.description, 'dosa_production', SYSTEM_KEY, JSON.stringify(d.field_configuration), JSON.stringify(d.layout_configuration), d.paper_size,
    get(db, 'SELECT id FROM production_templates WHERE is_default = 1') ? 0 : 1, now, now);
}

// Puts the built-in template back to factory settings. Custom templates are not touched.
function restoreDefaults(db, actor) {
  return tx(db, () => {
    seedDefault(db);
    const cur = get(db, 'SELECT * FROM production_templates WHERE system_key = ?', SYSTEM_KEY);
    const d = systemDefaults();
    run(db, `UPDATE production_templates SET name=?, description=?, field_configuration=?, layout_configuration=?, paper_size=?, printer_route_id=NULL, copies=1, is_active=1, version=version+1, updated_at=? WHERE id=?`,
      d.name, d.description, JSON.stringify(d.field_configuration), JSON.stringify(d.layout_configuration), d.paper_size, Date.now(), cur.id);
    if (!get(db, 'SELECT id FROM production_templates WHERE is_default = 1 AND is_active = 1')) run(db, 'UPDATE production_templates SET is_default = 1 WHERE id = ?', cur.id);
    audit(db, actor, 'template_restore_defaults', 'template', cur.id);
    return getTemplate(db, cur.id);
  });
}

const pickForPrint = (db, id) => id ? getTemplate(db, id)
  : (parse(get(db, 'SELECT * FROM production_templates WHERE is_default = 1 AND is_active = 1')) || parse(get(db, 'SELECT * FROM production_templates WHERE is_active = 1 ORDER BY id')));

module.exports = { list, getTemplate, create, update, duplicate, setActive, setDefault, restoreDefaults, seedDefault, validate, pickForPrint, SYSTEM_KEY };
