// What a production slip can contain, and where each piece may appear.
const FIELDS = [
  { key: 'outlet_name',    label: 'Outlet name',                sections: ['header'] },
  { key: 'title',          label: 'Production Slip title',      sections: ['header'] },
  { key: 'token',          label: 'Token number',               sections: ['header', 'rows', 'footer'] },
  { key: 'customer',       label: 'Customer name',              sections: ['rows', 'footer'] },
  { key: 'kot_ref',        label: 'Original KOT reference',     sections: ['rows', 'footer'] },
  { key: 'variety',        label: 'Dosa variety',               sections: ['rows'] },
  { key: 'qty',            label: 'Quantity',                   sections: ['rows'] },
  { key: 'modifiers',      label: 'Variations and modifiers',   sections: ['rows'] },
  { key: 'notes',          label: 'Special preparation notes',  sections: ['rows'] },
  { key: 'tawa',           label: 'Assigned tawa',              sections: ['header', 'footer'] },
  { key: 'batch_number',   label: 'Production batch number',    sections: ['header', 'footer'] },
  { key: 'batch_start',    label: 'Batch start time',           sections: ['header', 'footer'] },
  { key: 'print_time',     label: 'Print date and time',        sections: ['header', 'footer'] },
  { key: 'total_portions', label: 'Total portions',             sections: ['header', 'footer'] },
  { key: 'prepared_by',    label: 'Prepared by',                sections: ['header', 'footer'] },
  { key: 'reprint',        label: 'Reprint indicator',          sections: ['header'] },
];
const BY_KEY = Object.fromEntries(FIELDS.map(f => [f.key, f]));

const FORMATS = {
  by_variety: 'Grouped by dosa variety',
  by_token: 'Grouped by token, then dosa variety',
  totals_then_tokens: 'Variety totals, then token details',
};
const PAPER = {
  '80mm': { cols: { compact: 64, normal: 48, large: 48 }, thermal: true },
  '58mm': { cols: { compact: 42, normal: 32, large: 32 }, thermal: true },
  'A4':   { cols: { compact: 100, normal: 80, large: 66 }, thermal: false },   // preview/export only: no A4 print service exists
};

// One entry per field and per place it may appear. The designer shows them as one row per field with a tick for each place.
const ORDER = ['outlet_name', 'title', 'tawa', 'batch_number', 'batch_start', 'print_time', 'reprint', 'variety', 'qty', 'modifiers', 'notes', 'total_portions', 'token', 'customer', 'kot_ref', 'prepared_by'];
const ON = new Set(['outlet_name/header', 'title/header', 'tawa/header', 'batch_number/header', 'print_time/header', 'reprint/header',
  'variety/rows', 'qty/rows', 'modifiers/rows', 'notes/rows', 'total_portions/footer', 'token/footer']);
function defaultFieldConfig() {
  const out = [];
  for (const key of ORDER) for (const section of BY_KEY[key].sections) out.push({ key, section, enabled: ON.has(key + '/' + section) });
  return out;
}
const defaultLayout = () => ({ format: 'by_variety', font_size: 'normal', line_spacing: 0, dividers: true, wrap: true, bold_headings: true, align: 'center', info_align: 'left', auto_length: true, fixed_lines: 24 });

module.exports = { FIELDS, BY_KEY, FORMATS, PAPER, defaultFieldConfig, defaultLayout };
