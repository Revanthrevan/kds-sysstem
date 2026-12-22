/* Production Templates: designer (fields, paper and printer, format) with a live preview that uses the server's own renderer. */
const clone = o => JSON.parse(JSON.stringify(o));
const SECS = ['header', 'rows', 'footer'];
const SEC_NAME = { header: 'Header', rows: 'Item rows', footer: 'Footer' };

async function templatesPage(page) {
  let [list, routes, catalog, prod] = await Promise.all([SB.api('GET', '/api/templates'), SB.api('GET', '/api/printer-routes'), SB.api('GET', '/api/catalog'), SB.api('GET', '/api/production')]);
  const fdef = Object.fromEntries(catalog.fields.map(f => [f.key, f]));
  let base = list.find(t => t.is_default) || list[0], draft = clone(base), seq = 0, timer = 0;
  const setDirty = v => { dirtyGuard.dirty = v; dirtyLabel.textContent = v ? 'Unsaved changes' : ''; };
  const dirtyLabel = h('span', 'unsaved');
  const changed = () => { setDirty(JSON.stringify(strip(draft)) !== JSON.stringify(strip(base))); schedulePreview(); };
  const strip = t => ({ name: t.name, description: t.description, paper_size: t.paper_size, printer_route_id: t.printer_route_id || null, copies: +t.copies, field_configuration: t.field_configuration, layout_configuration: t.layout_configuration });

  page.append(h('h1', null, 'Production Templates'), h('p', 'lead', 'Design what the dosa production slip shows. This is only the production slip. The original Petpooja KOT is never changed by anything here.'));
  const listBox = h('div', 'tlist'), tools = h('div', 'row');
  const designer = h('div', 'designer'), left = h('div', 'page'), right = h('div', 'previewcol');
  designer.append(left, right);
  page.append(E('div', 'card', E('div', 'prod-head', h('strong', null, 'Templates'), tools), listBox), designer);

  const confirmLeave = async () => !dirtyGuard.dirty || SB.confirm({ title: 'Discard unsaved changes?', message: 'Your changes to this template have not been saved.', ok: 'Discard', danger: true });
  const choose = async id => { if (id === (draft.id || 0) && !dirtyGuard.dirty) return; if (!(await confirmLeave())) return; base = list.find(t => t.id === id); draft = clone(base); setDirty(false); renderAll(); };
  const refreshList = async (selectId) => { list = await SB.api('GET', '/api/templates'); if (selectId) { base = list.find(t => t.id === selectId); draft = clone(base); setDirty(false); } renderAll(); };

  /* ---- template list + actions ---- */
  tools.append(
    btn('New template', '', async () => { if (!(await confirmLeave())) return; const b = list.find(t => t.system_key) || list[0]; draft = clone(b); delete draft.id; draft.name = 'New template'; draft.version = 0; draft.is_default = false; draft.is_active = true; base = { ...clone(draft), name: '' }; setDirty(true); renderAll(); }),
    btn('Restore system defaults', '', async () => { if (!(await SB.confirm({ title: 'Restore the built-in template?', message: '"Dosa Production Summary" goes back to its factory settings. Your own templates are not touched.', ok: 'Restore', danger: true }))) return; if (!(await confirmLeave())) return; const r = await SB.api('POST', '/api/templates/restore-defaults', {}); SB.toast('Built-in template restored'); await refreshList(r.id); }));
  function renderList() {
    listBox.textContent = '';
    for (const t of list) {
      const c = h('div', 'titem'); c.tabIndex = 0; c.setAttribute('aria-current', String(t.id === draft.id));
      c.append(E('div', 'row', E('strong', 'grow', t.name), t.is_default ? h('span', 'chip ok', 'Default') : '', h('span', 'chip ' + (t.is_active ? 'info' : 'dim'), t.is_active ? 'Active' : 'Off'), t.system_key ? h('span', 'chip dim', 'Built in') : ''),
        E('span', 'muted small', `${t.paper_size} · ${catalog.formats[t.layout_configuration.format]} · v${t.version}`));
      c.addEventListener('click', () => choose(t.id)); c.addEventListener('keydown', e => { if (e.key === 'Enter') choose(t.id); });
      if (t.id === draft.id) {
        const r = h('div', 'row');
        r.append(btn('Duplicate', 'sm', async () => { if (!(await confirmLeave())) return; const d = await SB.api('POST', `/api/templates/${t.id}/duplicate`, {}); SB.toast('Duplicated'); await refreshList(d.id); }),
          btn(t.is_active ? 'Deactivate' : 'Activate', 'sm', async () => { if (!(await confirmLeave())) return; await SB.api('POST', `/api/templates/${t.id}/${t.is_active ? 'deactivate' : 'activate'}`, {}); await refreshList(t.id); }));
        if (!t.is_default) r.append(btn('Make default', 'sm', async () => { if (!(await confirmLeave())) return; await SB.api('POST', `/api/templates/${t.id}/default`, {}); await refreshList(t.id); }));
        r.addEventListener('click', e => e.stopPropagation()); c.append(r);
      }
      listBox.append(c);
    }
    if (!draft.id) listBox.append(E('div', 'titem', E('strong', null, 'New template (not saved yet)')));
  }

  /* ---- editor ---- */
  const fieldBox = h('div'), paperBox = h('div'), fmtBox = h('div'), nameBox = h('div'), actionBox = h('div', 'row');
  left.append(E('div', 'card form', h('strong', null, 'Template'), nameBox), E('div', 'card', E('strong', null, 'A. Fields: show, hide and reorder'), E('p', 'muted small', 'Tick where each field appears. Use the arrows to change the order. The preview updates as you click.'), fieldBox),
    E('div', 'card', E('strong', null, 'B. Paper and printer'), paperBox), E('div', 'card', E('strong', null, 'C. Slip format'), fmtBox), E('div', 'card row', actionBox, dirtyLabel));

  function renderName() {
    nameBox.textContent = '';
    const n = inp(draft.name), d = inp(draft.description, { ph: 'Optional note' });
    n.addEventListener('input', () => { draft.name = n.value; changed(); }); d.addEventListener('input', () => { draft.description = d.value; changed(); });
    nameBox.append(E('div', 'form two', lab('Name', n), lab('Description', d)));
  }
  const keysInOrder = () => { const k = []; for (const f of draft.field_configuration) if (!k.includes(f.key)) k.push(f.key); return k; };
  function move(key, dir) {
    const ks = keysInOrder(), i = ks.indexOf(key), j = i + dir; if (j < 0 || j >= ks.length) return;
    [ks[i], ks[j]] = [ks[j], ks[i]];
    draft.field_configuration = ks.flatMap(k => draft.field_configuration.filter(f => f.key === k).sort((a, b) => SECS.indexOf(a.section) - SECS.indexOf(b.section)));
    renderFields(); changed();
  }
  function renderFields() {
    fieldBox.textContent = '';
    const head = E('div', 'fieldrow head', E('span'), E('span', null, 'Field'), SECS.map(s => E('span', 'cell', SEC_NAME[s])));
    fieldBox.append(head);
    const ks = keysInOrder();
    ks.forEach((key, idx) => {
      const def = fdef[key], mv = h('div', 'mv');
      const up = h('button', null, '▲'), dn = h('button', null, '▼'); up.type = dn.type = 'button'; up.disabled = idx === 0; dn.disabled = idx === ks.length - 1;
      up.setAttribute('aria-label', 'Move ' + def.label + ' up'); dn.setAttribute('aria-label', 'Move ' + def.label + ' down');
      up.addEventListener('click', () => move(key, -1)); dn.addEventListener('click', () => move(key, 1)); mv.append(up, dn);
      const row = E('div', 'fieldrow', mv, E('span', 'nm2', def.label));
      for (const s of SECS) {
        const cell = h('span', 'cell');
        const entry = draft.field_configuration.find(f => f.key === key && f.section === s);
        if (entry) { const c = h('input'); c.type = 'checkbox'; c.checked = entry.enabled; c.setAttribute('aria-label', `${def.label} in ${SEC_NAME[s]}`); c.addEventListener('change', () => { entry.enabled = c.checked; changed(); }); cell.append(c); }
        row.append(cell);
      }
      fieldBox.append(row);
    });
  }
  function renderPaper() {
    paperBox.textContent = '';
    const L = draft.layout_configuration;
    const sel = (opts, val, fn) => { const s = h('select', 'in'); for (const [v, t] of opts) { const o = h('option', null, t); o.value = v; if (String(v) === String(val)) o.selected = true; s.append(o); } s.addEventListener('change', () => { fn(s.value); changed(); }); return s; };
    const paper = sel([['80mm', '80 mm thermal roll'], ['58mm', '58 mm thermal roll'], ['A4', 'A4 (preview and export only)']], draft.paper_size, v => { draft.paper_size = v; renderPaper(); });
    const usable = routes.filter(r => draft.paper_size === 'A4' ? r.printer_type === 'preview' : (r.printer_type === 'preview' || r.paper_width === draft.paper_size));
    if (draft.printer_route_id && !usable.some(r => r.id === draft.printer_route_id)) draft.printer_route_id = null;
    const route = sel([['', 'Choose when printing'], ...usable.map(r => [r.id, r.name + (r.printer_type === 'preview' ? ' (preview only)' : ` (${PURPOSE[r.purpose]})`)])], draft.printer_route_id || '', v => { draft.printer_route_id = v ? +v : null; });
    const copies = inp(draft.copies, { type: 'number', min: 1, max: 5 }); copies.addEventListener('input', () => { draft.copies = +copies.value || 1; changed(); });
    const font = sel([['compact', 'Compact'], ['normal', 'Normal'], ['large', 'Large']], L.font_size, v => L.font_size = v);
    const spacing = sel([[0, 'Tight'], [1, 'Space between varieties'], [2, 'Space between every line']], L.line_spacing, v => L.line_spacing = +v);
    const align = sel([['left', 'Left'], ['center', 'Center'], ['right', 'Right']], L.align, v => L.align = v);
    const info = sel([['left', 'Left'], ['center', 'Center'], ['right', 'Right']], L.info_align, v => L.info_align = v);
    const fixed = inp(L.fixed_lines, { type: 'number', min: 1, max: 200 }); fixed.addEventListener('input', () => { L.fixed_lines = +fixed.value || 24; changed(); });
    const bool = (v, text, fn) => { const c = chk(v, text); c.box.addEventListener('change', () => { fn(c.box.checked); changed(); renderPaperKeep(); }); return c.label; };
    const renderPaperKeep = () => { fixed.disabled = L.auto_length; };
    const note = draft.paper_size === 'A4' ? h('p', 'muted small', 'There is no A4 print service. An A4 template can be previewed but not sent to a thermal printer.') : routes.some(r => r.printer_type === 'network' && r.paper_width === draft.paper_size) ? '' : h('p', 'muted small', `No ${draft.paper_size} printer is set up yet. Add one under Printer Configuration to print.`);
    paperBox.append(E('div', 'opts', lab('Paper size', paper), lab('Printer', route), lab('Copies', copies), lab('Font size', font), lab('Line spacing', spacing), lab('Heading alignment', align), lab('Other lines alignment', info)),
      E('div', 'opts', bool(L.dividers, 'Divider lines between sections', v => L.dividers = v), bool(L.wrap, 'Wrap long text (off = cut at the edge)', v => L.wrap = v), bool(L.bold_headings, 'Bold headings', v => L.bold_headings = v), bool(L.auto_length, 'Slip length follows the content', v => L.auto_length = v), lab('Fixed length in lines (when not automatic)', fixed)), note);
    renderPaperKeep();
  }
  function renderFormat() {
    fmtBox.textContent = '';
    const g = h('div', 'radio');
    for (const [k, t] of Object.entries(catalog.formats)) {
      const r = h('input'); r.type = 'radio'; r.name = 'fmt'; r.checked = draft.layout_configuration.format === k; r.addEventListener('change', () => { draft.layout_configuration.format = k; changed(); });
      g.append(E('label', null, r, t));
    }
    fmtBox.append(g, h('p', 'muted small', 'This is how the preview is drawn. When printing, the Print window decides: Summary by default, and order details only if the admin allowed them in Printer Configuration.'));
  }
  function renderActions() {
    actionBox.textContent = '';
    actionBox.append(
      btn('Save changes', 'primary', async () => {
        try {
          const body = { ...strip(draft), version: draft.version };
          const saved = draft.id ? await SB.api('PUT', `/api/templates/${draft.id}`, body) : await SB.api('POST', '/api/templates', body);
          SB.toast('Template saved'); await refreshList(saved.id);
        } catch (e) {
          if (e.status === 409) { await new Promise(res => SB.modal({ title: 'Changed by someone else', build: b => b.append(h('p', 'muted', 'Another admin saved this template while you were editing. Your changes were not saved so nothing is overwritten. Load their version, then make your changes again.')), onClose: res, actions: [{ label: 'Load latest version', kind: 'primary', run: async () => { await refreshList(draft.id); } }] })); }
          else throw e;
        }
      }),
      btn('Save as new template', '', async () => {
        const name = await new Promise(res => { const n = inp(draft.name + ' (copy)'); SB.modal({ title: 'Save as a new template', build: b => b.append(lab('Name', n)), onClose: () => res(null), actions: [{ label: 'Cancel', close: true }, { label: 'Save', kind: 'primary', run: async () => { res(n.value); } }] }); });
        if (!name) return; const saved = await SB.api('POST', '/api/templates', { ...strip(draft), name }); SB.toast('Saved as a new template'); await refreshList(saved.id);
      }),
      btn('Cancel changes', '', async () => { if (!dirtyGuard.dirty) return; if (!(await SB.confirm({ title: 'Discard changes?', message: 'This puts the template back to its last saved version.', ok: 'Discard', danger: true }))) return; if (draft.id) { draft = clone(base); setDirty(false); renderAll(); } else { base = list[0]; draft = clone(base); setDirty(false); renderAll(); } }));
  }

  /* ---- live preview ---- */
  const src = h('select', 'in'); { const o = h('option', null, 'Sample orders'); o.value = ''; src.append(o); for (const b of prod.batches.filter(b => b.status !== 'CANCELLED')) { const p = h('option', null, `Batch ${b.number} · ${b.tawa_name} (${b.total} portions)`); p.value = b.id; src.append(p); } }
  const rep = chk(false, 'Show as a reprint'), paperWrap = h('div', 'paperwrap'), paperEl = h('div', 'paper'), perr = h('div', 'err'), stat = h('div', 'muted small');
  paperWrap.append(paperEl);
  right.append(E('div', 'card form', E('strong', null, 'Preview'), lab('Show with', src), rep.label, perr, paperWrap, stat, E('div', 'chip warn', 'Preview only: nothing is sent to a printer')));
  src.addEventListener('change', schedulePreview); rep.box.addEventListener('change', schedulePreview);
  function schedulePreview() { clearTimeout(timer); timer = setTimeout(runPreview, 120); }
  async function runPreview() {
    const mine = ++seq;
    try {
      const r = await SB.api('POST', '/api/templates/preview', { template: strip(draft), batchId: src.value ? +src.value : undefined, reprintN: rep.box.checked ? 1 : undefined });
      if (mine !== seq) return;
      perr.textContent = ''; paperEl.textContent = ''; paperEl.className = 'paper ' + r.font_size; paperEl.style.width = `calc(${r.cols}ch + 20px)`;
      for (const l of r.lines) paperEl.append(h('div', 'ln' + (l.bold ? ' b' : '') + (l.big ? ' big' : ''), l.text || ' '));
      stat.textContent = `${draft.paper_size} · ${r.cols} characters wide · ${r.lines.length} lines` + (r.sample ? ' · sample data' : '');
    } catch (e) { if (mine === seq) perr.textContent = e.message; }
  }

  function renderAll() { renderList(); renderName(); renderFields(); renderPaper(); renderFormat(); renderActions(); runPreview(); }
  renderAll(); setDirty(false);
}
