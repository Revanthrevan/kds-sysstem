/* Settings: Menu & Production, Tawa Configuration, Production Templates (designer + preview), Printer Configuration, Print History. */
const E = (tag, cls, ...kids) => { const e = h(tag, cls); for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k))); return e; };
const lab = (t, input) => E('label', 'f', t, input);
const inp = (v, o = {}) => { const i = h('input', 'in'); i.type = o.type || 'text'; i.value = v == null ? '' : v; if (o.ph) i.placeholder = o.ph; if (o.min != null) i.min = o.min; if (o.max != null) i.max = o.max; return i; };
// An iOS-style switch row: the text on the left, the switch and its On / Off word on the right. box.checked and label work like a checkbox.
const chk = (checked, text, hint) => {
  const i = h('input'); i.type = 'checkbox'; i.checked = !!checked; i.className = 'sr';
  const st = E('span', 'state', h('b', 'on', 'On'), h('b', 'off', 'Off')), track = h('i', 'track'); track.append(h('i', 'thumb'));   // On / Off word and switch follow the box through CSS, so any code that flips box.checked stays in step
  const l = E('label', 'toggle', E('span', 'ttext', text, hint ? h('small', 'muted', hint) : null), E('span', 'tctl', i, track, st));
  return { box: i, label: l };
};
const btn = (text, cls, fn) => { const b = h('button', 'btn ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', async () => { b.disabled = true; try { await fn(); } catch (e) { if (e.message !== 'cancelled') SB.toast(e.message); } b.disabled = false; }); return b; };
const split = s => s.split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
const dirtyGuard = { dirty: false };
addEventListener('beforeunload', e => { if (dirtyGuard.dirty) { e.preventDefault(); e.returnValue = ''; } });

const SECTIONS = [['menu', 'Menu & Production'], ['tawas', 'Tawa Configuration'], ['templates', 'Production Templates'], ['orders', 'Order Source'], ['printers', 'Printer Configuration'], ['screens', 'Screens & Connection'], ['display', 'Customer Display'], ['access', 'Access & PIN'], ['history', 'Print History'], ['updates', 'Updates']];

SB.renderSettings = async function (section) {
  const root = $('settingsView');
  root.textContent = '';
  const side = E('nav', 'side'); side.append(h('h2', null, 'Settings'));
  if (SB.canDo('admin')) side.append(btn('Done', 'primary', async () => { location.hash = '#/'; }));
  for (const [k, t] of SECTIONS) { const a = h('a', null, t); a.href = '#/settings/' + k; if (k === section) a.setAttribute('aria-current', 'page'); side.append(a); }
  const th = E('div', 'seg'); th.setAttribute('role', 'radiogroup'); th.setAttribute('aria-label', 'Screen theme');
  const paintTh = () => th.querySelectorAll('button').forEach(b => { const on = b.dataset.m === SB.theme.get(); b.setAttribute('aria-checked', on); b.classList.toggle('on', on); });
  for (const [m, t] of [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Auto']]) { const b = h('button', null, t); b.type = 'button'; b.dataset.m = m; b.setAttribute('role', 'radio'); b.addEventListener('click', () => { SB.theme.set(m); paintTh(); }); th.append(b); }
  paintTh(); side.insertBefore(E('div', 'themebox', E('span', 'muted small', 'Screen theme (this screen only)'), th), side.children[1]);
  const page = h('div', 'page');
  root.append(side, page);
  if (!SB.canDo('admin')) {
    page.append(h('h1', null, 'Settings'), E('div', 'card', E('p', 'muted', 'Settings are for the admin. Enter the admin PIN to continue.'), btn('Enter admin PIN', 'primary', async () => { await SB.login('admin'); SB.renderSettings(section); })));
    return;
  }
  dirtyGuard.dirty = false;
  const pages = { menu: menuPage, tawas: tawasPage, templates: templatesPage, orders: orderSourcePage, printers: printersPage, screens: screensPage, display: displayPage, access: accessPage, history: historyPage, updates: updatesPage };
  try { await (pages[section] || menuPage)(page); } catch (e) { page.append(E('div', 'card', 'Could not load: ' + e.message)); }
};

/* ---------- Menu & Production ---------- */
SB.addMenuItemDialog = function (name, saved, existing) {
  Promise.all([SB.api('GET', '/api/tawas')]).then(([tawas]) => {
    const it = existing || { name: name || '', display_name: '', aliases: [], modifiers: [], tawa_ids: [], settings: {}, active: true, production: true };
    const n = inp(it.name), d = inp(it.display_name, { ph: 'Same as name' }), al = h('textarea', 'in'), mo = h('textarea', 'in');
    al.value = it.aliases.join('\n'); mo.value = it.modifiers.join('\n'); al.rows = mo.rows = 3;
    const pc = inp(it.settings.pieces, { type: 'number', min: 1, max: 20, ph: '1' });
    const act = chk(it.active, 'Active (new orders can use it)'), pr = chk(it.production, 'Cooked on the tawa (turn off for coffee, drinks, sides)');
    const tw = h('div', 'row'); const boxes = tawas.map(t => { const c = chk(it.tawa_ids.includes(t.id), t.name); tw.append(c.label); return [t.id, c.box]; });
    SB.modal({ title: existing ? 'Edit variety' : 'Add variety', build: b => b.append(E('div', 'form',
      E('div', 'form two', lab('Variety name', n), lab('Display name', d)),
      lab('Names as they print from Petpooja (one per line)', al), lab('Supported variations / modifiers (one per line, for example: Extra butter)', mo),
      lab('Can be cooked on (leave all unticked for every tawa)', tw),
      lab('Dosas in one order (2 for a "2pc" variety, leave 1 otherwise)', pc), pr.label, act.label)),
      actions: [{ label: 'Cancel', close: true }, { label: 'Save', kind: 'primary', run: async () => {
        const body = { name: n.value, display_name: d.value, aliases: split(al.value), modifiers: split(mo.value), tawa_ids: boxes.filter(([, b]) => b.checked).map(([id]) => id),
          settings: { ...it.settings, pieces: pc.value }, active: act.box.checked, production: pr.box.checked };
        await SB.api(existing ? 'PUT' : 'POST', existing ? `/api/menu/${existing.id}` : '/api/menu', body); if (saved) saved();
      } }] });
  });
};

async function menuPage(page) {
  const [menu, s, p, tawas] = await Promise.all([SB.api('GET', '/api/menu'), SB.api('GET', '/api/settings'), SB.api('GET', '/api/production'), SB.api('GET', '/api/tawas')]);
  const reload = () => SB.renderSettings('menu');
  page.append(h('h1', null, 'Menu & Production'), h('p', 'lead', 'The dosa varieties, the names they print as, and which tawas can cook them. Nothing here is built in.'));
  const outlet = inp(s.outlet_name);
  page.append(E('div', 'card form', lab('Outlet name (printed on the production slip)', outlet), E('div', 'row', btn('Save name', '', async () => { await SB.api('PUT', '/api/settings', { outlet_name: outlet.value }); SB.toast('Saved'); }))));
  if (p.unmapped.length) page.append(E('div', 'card', E('strong', null, 'Items on open orders that are not in the menu'), E('div', 'waiting', p.unmapped.map(u => { const b = h('button', 'chip warn', `${u.raw_name} ×${u.qty}  +`); b.type = 'button'; b.style.cssText = 'border:0;cursor:pointer;font:inherit'; b.addEventListener('click', () => SB.addMenuItemDialog(u.raw_name, reload)); return b; }))));
  const tname = id => (tawas.find(t => t.id === id) || {}).name || '?';
  const rows = menu.map(m => E('tr', null,
    E('td', null, E('strong', null, m.display_name), m.display_name !== m.name ? E('div', 'muted small', m.name) : ''),
    E('td', null, E('div', 'tags', m.aliases.map(a => h('span', 'chip dim', a)))),
    E('td', null, E('div', 'tags', m.modifiers.map(a => h('span', 'chip dim', a)))),
    E('td', null, m.tawa_ids.length ? m.tawa_ids.map(tname).join(', ') : 'Any'),
    E('td', null, m.production ? 'Tawa' + (m.settings.pieces ? ` · ${m.settings.pieces} dosas each` : '') : 'Not tawa'),
    E('td', null, h('span', 'chip ' + (m.active ? 'ok' : 'dim'), m.active ? 'Active' : 'Off')),
    E('td', null, btn('Edit', 'sm', async () => SB.addMenuItemDialog(null, reload, m)))));
  page.append(E('div', 'row', btn('Add variety', 'primary', async () => SB.addMenuItemDialog('', reload))),
    E('div', 'card tablewrap', menu.length ? E('table', 't', E('thead', null, E('tr', null, ['Variety', 'Printer names', 'Modifiers', 'Tawas', 'Type', 'Status', ''].map(x => h('th', null, x)))), E('tbody', null, rows)) : h('p', 'muted', 'No varieties yet. Add your dosas, or add them from the orders that come in.')));
}

/* ---------- Updates ---------- */
async function updatesPage(page) {
  const card = E('div', 'card form'), auto = chk(true, 'Update by itself', 'Only when no KOT and no tap came for 30 minutes');
  auto.box.addEventListener('change', async () => { try { await SB.api('PUT', '/api/updates', { auto: auto.box.checked }); SB.toast(auto.box.checked ? 'Updates install by themselves' : 'Updates wait for you'); } catch (e) { auto.box.checked = !auto.box.checked; SB.toast(e.message); } });
  const paint = u => {
    auto.box.checked = u.auto; card.textContent = '';
    const say = u.installing ? 'Installing the new version. The board is away for about 2 minutes and comes back by itself.' : u.available ? `Version ${u.latest} is ready.` : u.offline ? 'Could not look for a new version. Is this PC connected to the internet?' : u.checked_at ? 'This is the newest version.' : 'Not checked yet.';
    card.append(h('strong', null, `Main PC: Smash Board ${u.version}`), h('p', 'muted', say));
    if (u.updated_at) card.append(h('p', 'muted small', `Last update: ${new Date(u.updated_at).toLocaleString()}`));
    if (u.failed) card.append(h('p', 'muted', `The last update did not work: ${u.failed}`));
    if (!u.supported) { card.append(h('p', 'muted', 'Automatic updates work on the main PC, installed with SmashBoard-Setup.')); return; }
    const row = h('div', 'row');
    if (u.available && !u.installing) row.append(btn('Update now', 'primary', async () => {
      if (!await SB.confirm({ title: `Update to ${u.latest}?`, message: 'The board and the TV stop for about 2 minutes. Orders are kept, and KOTs printed meanwhile arrive after it.', ok: 'Update now' })) return;
      paint(await SB.api('POST', '/api/updates/install', {})); }));
    row.append(btn('Check now', '', async () => paint(await SB.api('POST', '/api/updates/check', {})))); card.append(row, auto.label);
  };
  page.append(h('h1', null, 'Updates'), h('p', 'lead', 'New versions of Smash Board. Orders, menu, PIN and printer stay the same.'), card);
  paint(await SB.api('GET', '/api/updates'));
  // the app on a tablet or TV has a version of its own: people look for it here
  const apps = h('div', 'card'); page.append(apps);
  const paintApps = async () => {
    const [st, offer] = await Promise.all([SB.api('GET', '/api/screens'), SB.api('GET', '/api/app')]);
    apps.replaceChildren(h('strong', null, 'Apps on tablets and TVs'), ...(st.apps.length ? st.apps.map(a => h('p', null, `${a.role === 'tv' ? 'Customer TV' : 'Kitchen board'}: app ${a.version}${a.version === offer.version ? ', the newest' : `. Version ${offer.version} is ready: press Back on the device and choose "Update this app"`}`))
      : [h('p', 'muted', 'No app of version 1.2 or newer is connected.')]), h('p', 'muted small', `An app is missing in this list? It is older. Install version ${offer.version} over it once: Screens & Connection shows the code to scan. On Android 12 or newer it then updates by itself.`));
  };
  const timer = setInterval(() => { if (!page.isConnected) return clearInterval(timer); paintApps().catch(() => {}); }, 10000);
  await paintApps().catch(() => apps.remove());
}

/* ---------- Tawa Configuration ---------- */
async function tawasPage(page) {
  const [tawas, menu, prod] = await Promise.all([SB.api('GET', '/api/tawas'), SB.api('GET', '/api/menu'), SB.api('GET', '/api/production')]);
  const reload = () => SB.renderSettings('tawas');
  const dlg = t => { const n = inp(t ? t.name : '', { ph: 'For example: Tawa 4' }), c = inp(t ? t.capacity : 12, { type: 'number', min: 1, max: 99 }), a = chk(t ? t.active : true, 'Active');
    SB.modal({ title: t ? 'Edit tawa' : 'Add tawa', build: b => b.append(E('div', 'form', lab('Name', n), lab('How many dosas it normally cooks at the same time', c), E('p', 'muted small', 'Used for the waiting time on the TV. The board never stops you from putting more on a tawa.'), a.label)),
      actions: [{ label: 'Cancel', close: true }, { label: 'Save', kind: 'primary', run: async () => { await SB.api(t ? 'PUT' : 'POST', t ? `/api/tawas/${t.id}` : '/api/tawas', { name: n.value, capacity: +c.value, active: a.box.checked, sort: t ? t.sort : tawas.length }); reload(); } }] }); };
  // one tap says which tawa makes a dosa; a dosa from the orders that is not in the menu yet is added to it
  const on = tawas.filter(t => t.active);
  const pick = (name, ids, save) => { const row = E('div', 'tawapick', h('strong', null, name)), chips = h('div', 'row');
    for (const t of on) { const b = h('button', 'btn sm', t.name), set = ids.includes(t.id); b.type = 'button'; b.setAttribute('aria-pressed', String(set)); if (set) b.classList.add('primary');
      b.addEventListener('click', async () => { b.disabled = true; try { await save(set ? ids.filter(x => x !== t.id) : [...ids, t.id]); reload(); } catch (e) { b.disabled = false; SB.toast(e.message); } }); chips.append(b); }
    row.append(chips); return row; };
  const rows = [...prod.unmapped.map(u => pick(u.raw_name + '  (new)', [], ids => SB.api('POST', '/api/menu', { name: u.raw_name, tawa_ids: ids }))),
    ...menu.filter(m => m.active && m.production).map(m => pick(m.display_name, m.tawa_ids, ids => SB.api('PUT', `/api/menu/${m.id}`, { ...m, tawa_ids: ids })))];
  page.append(h('h1', null, 'Tawa Configuration'), h('p', 'lead', 'The board has one column for each tawa that is on. Switch off the ones you do not use.'),
    E('div', 'card', E('strong', null, 'Which tawa makes which dosa'), E('p', 'muted', 'Choose one tawa for each dosa: then an order needs one tap to move it there. With none chosen, the board shows a button for every tawa.'), rows.length ? rows : h('p', 'muted', 'No dosas yet. They show here when the first orders come in.')),
    E('div', 'row', btn('Add tawa', 'primary', async () => dlg(null))),
    E('div', 'card tablewrap', E('table', 't', E('thead', null, E('tr', null, ['Tawa', 'Dosas at a time', 'Status', ''].map(x => h('th', null, x)))),
      E('tbody', null, tawas.map(t => E('tr', null, E('td', null, E('strong', null, t.name)), E('td', null, t.capacity), E('td', null, h('span', 'chip ' + (t.active ? 'ok' : 'dim'), t.active ? 'Active' : 'Off')), E('td', null, btn('Edit', 'sm', async () => dlg(t)))))))));
}

/* ---------- Printer Configuration ---------- */
const PURPOSE = { dosa_production: 'Dosa production printer', kitchen_summary: 'Kitchen summary printer', custom: 'Other printer', preview: 'Preview only' };
async function printersPage(page) {
  const [routes, st] = await Promise.all([SB.api('GET', '/api/printer-routes'), SB.api('GET', '/api/settings')]);
  const reload = () => SB.renderSettings('printers');
  const dlg = r => {
    const n = inp(r ? r.name : '', { ph: 'For example: Dosa station printer' }), ad = inp(r ? r.printer_identifier : '', { ph: '192.168.1.50:9100' });
    const pu = h('select', 'in'); for (const k of ['dosa_production', 'kitchen_summary', 'custom']) { const o = h('option', null, PURPOSE[k]); o.value = k; if (r && r.purpose === k) o.selected = true; pu.append(o); }
    const pa = h('select', 'in'); for (const k of ['80mm', '58mm']) { const o = h('option', null, k + ' thermal roll'); o.value = k; if (r && r.paper_width === k) o.selected = true; pa.append(o); }
    const to = inp(r ? r.configuration.timeoutMs : 4000, { type: 'number', min: 500, max: 30000 }), re = inp(r ? r.configuration.retries : 1, { type: 'number', min: 0, max: 3 }), fd = inp(r && r.configuration.feedLines != null ? r.configuration.feedLines : 3, { type: 'number', min: 0, max: 12 }), en = chk(r ? r.is_enabled : true, 'Enabled');
    SB.modal({ title: r ? 'Edit printer' : 'Add printer', build: b => b.append(E('div', 'form', lab('Name', n), lab('Printer address and port (network ESC/POS printers use port 9100)', ad),
      E('div', 'form two', lab('Used for', pu), lab('Paper', pa)), E('div', 'form two', lab('Wait for the printer (ms)', to), lab('Retries if it cannot connect', re)), lab('Blank lines before the cut (raise it if the bottom is cut too close, lower it to save paper)', fd), en.label,
      h('p', 'muted small', 'Do not use this PC\'s own address with the KOT port. A slip sent there would come back as an order.'))),
      actions: [{ label: 'Cancel', close: true }, { label: 'Save', kind: 'primary', run: async () => {
        await SB.api(r ? 'PUT' : 'POST', r ? `/api/printer-routes/${r.id}` : '/api/printer-routes', { name: n.value, printer_identifier: ad.value, purpose: pu.value, paper_width: pa.value, printer_type: 'network', is_enabled: en.box.checked, configuration: { timeoutMs: +to.value, retries: +re.value, feedLines: +fd.value } }); reload(); } }] });
  };
  const det = chk(st.slip_allow_details, 'Allow printing order details (token by token) as well as the summary');
  det.box.addEventListener('change', async () => { try { await SB.api('PUT', '/api/settings', { slip_allow_details: det.box.checked }); SB.toast(det.box.checked ? 'The Print window now offers order details' : 'Only the summary can be printed'); } catch (e) { det.box.checked = !det.box.checked; SB.toast(e.message); } });
  const kotBox = await kotPrintCard();
  page.append(h('h1', null, 'Printer Configuration'), h('p', 'lead', 'Print the original KOT automatically, and choose where production slips are sent.'), kotBox, h('h2', 'sect', 'Production slips'), h('p', 'muted lead2', 'Where production slips can be sent. These are separate from the printer that prints the original KOTs.'),
    E('div', 'card form', E('strong', null, 'What the production slip contains'), E('p', 'muted', 'By default the Print button prints only the summary: how many of each dosa the tawa has to make. Turn this on if the Dosa Master should also be able to print the order details (each token with its dosas and notes, like a KOT list).'), det.label),
    E('div', 'row', btn('Add printer', 'primary', async () => dlg(null))),
    E('div', 'card tablewrap', E('table', 't', E('thead', null, E('tr', null, ['Name', 'Used for', 'Address', 'Paper', 'Status', ''].map(x => h('th', null, x)))),
      E('tbody', null, routes.map(r => {
        const res = h('span', 'muted small');
        return E('tr', null, E('td', null, E('strong', null, r.name)), E('td', null, PURPOSE[r.purpose]), E('td', null, r.printer_type === 'preview' ? 'Nothing is printed' : r.printer_identifier), E('td', null, r.paper_width),
          E('td', null, h('span', 'chip ' + (r.is_enabled ? 'ok' : 'dim'), r.is_enabled ? 'Enabled' : 'Off')),
          E('td', null, r.is_system ? '' : E('div', 'row', btn('Edit', 'sm', async () => dlg(r)), btn('Test connection', 'sm', async () => { res.textContent = 'Testing…'; const t = await SB.api('POST', `/api/printer-routes/${r.id}/test`, {}); res.textContent = t.ok ? 'Connected' : 'Cannot connect: ' + (t.error || ''); res.style.color = t.ok ? '#7be39a' : '#ffb3b3'; }), res)));
      })))));
}

/* ---------- Order Source: KOT printer or the Petpooja API (both stay available; one is active) ---------- */
async function orderSourcePage(page) {
  const cfg = await SB.api('GET', '/api/order-source');
  const urlBase = ip => `http://${ip}:${location.port || 80}${cfg.path}`;
  const scr = await SB.api('GET', '/api/screens').catch(() => ({ ips: [] }));
  const url = urlBase(scr.ips[0] || location.hostname);
  const seg = E('div', 'seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Order source');
  const paint = () => seg.querySelectorAll('button').forEach(b => { const on = b.dataset.v === cfg.source; b.setAttribute('aria-checked', on); b.classList.toggle('on', on); });
  const hint = h('p', 'muted small pad');
  const words = () => { hint.textContent = cfg.source === 'kot'
    ? 'Orders are read from the KOT that Petpooja prints to this PC. Petpooja API pushes are received but ignored.'
    : 'Orders come from the Petpooja API when a bill is printed. KOT prints are ignored. Automatic KOT Printing then prints a KOT drawn in the same layout as Petpooja\'s.'; };
  for (const [v, t] of [['kot', 'KOT printer'], ['webhook', 'Petpooja API']]) {
    const b = h('button', null, t); b.type = 'button'; b.dataset.v = v; b.setAttribute('role', 'radio');
    b.addEventListener('click', async () => { try { await SB.api('PUT', '/api/order-source', { source: v }); cfg.source = v; paint(); words(); SB.toast('Orders now come from: ' + t); } catch (e) { SB.toast(e.message); } });
    seg.append(b);
  }
  paint(); words();
  const tok = inp('', { ph: cfg.token_set ? 'A token is set (type a new one to change it)' : 'Optional shared token' });
  const ids = inp((cfg.rest_ids || []).join(', '), { ph: 'Leave empty to accept all outlets' });
  const last = h('p', 'small');
  const l = cfg.last_webhook; if (l) { last.textContent = `Last push ${new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ${l.note}`; last.className = 'small ' + (l.ok ? 'muted' : 'bad'); }
  page.append(h('h1', null, 'Order Source'), h('p', 'lead', 'Choose where the board gets its orders. Both ways are set up; only the chosen one creates orders, so nothing is ever doubled.'),
    E('div', 'card group', E('div', 'pad', E('strong', null, 'Orders come from'), seg), hint),
    h('h2', 'sect', 'Petpooja API'),
    E('div', 'card form', E('p', 'muted', 'Give Petpooja this address as the webhook URL. It must be reachable from the internet, so Petpooja needs a public address that forwards to this PC. A plain PC address on your shop network will not work for it.'),
      E('div', 'row', E('code', null, url), btn('Copy', 'sm', async () => { await copyText(url); SB.toast('Copied'); })),
      lab('Shared token (optional)', tok), lab('Outlet IDs to accept (restID, comma separated; empty = all)', ids),
      E('div', 'row', btn('Save', 'primary', async () => { const b = { rest_ids: split(ids.value) }; if (tok.value.trim()) b.token = tok.value; await SB.api('PUT', '/api/order-source', b); SB.toast('Saved'); })),
      last));
}

/* ---------- Original KOT: forward what Petpooja printed to the printer on this PC ---------- */
async function kotPrintCard() {
  const cfg = await SB.api('GET', '/api/kot-print');
  const on = chk(cfg.enabled, 'Automatic KOT Printing', 'ON: every KOT is printed as soon as it arrives from Petpooja. OFF: it only shows on the board.');
  const note = h('p', 'small');
  const paintLast = l => { if (!l) { note.textContent = ''; return; } const t = new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    note.textContent = l.ok ? `Last KOT printed at ${t}.` : `Last KOT could not be printed (${t}): ${l.error}`; note.className = 'small ' + (l.ok ? 'muted' : 'bad'); };
  paintLast(cfg.last);
  on.box.addEventListener('change', async () => {
    try { await SB.api('PUT', '/api/kot-print', { enabled: on.box.checked }); SB.toast(on.box.checked ? 'KOTs will print automatically' : 'KOTs will only show on the board'); }
    catch (e) { on.box.checked = !on.box.checked; SB.toast(e.message); }
  });
  // paper width: how many characters fit on one line of the KOT slip
  const wd = E('div', 'seg'); wd.setAttribute('role', 'radiogroup'); wd.setAttribute('aria-label', 'KOT paper width');
  const paintW = v => wd.querySelectorAll('button').forEach(b => { const o = +b.dataset.c === v; b.setAttribute('aria-checked', o); b.classList.toggle('on', o); });
  for (const [c, t] of [[48, '80 mm'], [42, '80 mm, small text'], [32, '58 mm']]) {
    const b = h('button', null, t); b.type = 'button'; b.dataset.c = c; b.setAttribute('role', 'radio');
    b.addEventListener('click', async () => { try { const r = await SB.api('PUT', '/api/kot-print', { cols: c }); paintW(r.cols); SB.toast('Paper width saved'); } catch (e) { SB.toast(e.message); } });
    wd.append(b);
  }
  paintW(cfg.cols);
  return E('div', 'card group', on.label,
    E('p', 'muted small pad', 'Prints on this PC\'s default Windows printer, once per order, laid out like the Petpooja slip (Item, Special Note, Qty.). In Petpooja, give the KOT printer only this PC\'s address.'),
    E('div', 'pad', E('strong', null, 'KOT paper width'), E('p', 'muted small', 'Choose the width of the paper roll in the KOT printer. If the slip only fills part of the paper, pick a wider one.'), wd), note);
}

/* ---------- Print History ---------- */
const JOB = { SENT: ['Sent to printer', 'ok', 'Data was delivered to the printer. The printer does not confirm that paper came out.'], FAILED: ['Not printed', 'bad', 'The printer could not be reached. Nothing was sent.'],
  UNCERTAIN: ['May not have printed', 'warn', 'The connection dropped while sending. It may or may not have printed.'], PREVIEWED: ['Preview only', 'dim', 'Nothing was sent to a printer.'], QUEUED: ['In progress', 'info', ''] };
/* ---------- Screens & Connection ---------- */
function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
  const ta = h('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;left:-999px'; document.body.append(ta); ta.select();
  try { document.execCommand('copy'); } finally { ta.remove(); } return Promise.resolve();
}
const ago = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min ago` : `${Math.floor(m / 1440)} days ago`; };
async function screensPage(page) {
  const s = await SB.api('GET', '/api/screens');
  let ip = s.ips[0] || '';
  const copy = (text, label) => btn('Copy ' + (label || ''), 'sm', async () => { await copyText(text); SB.toast('Copied'); });
  const qr = (text, what) => { const d = h('div', 'qrbox'); d.innerHTML = window.QR.svg(text, { label: 'QR code for ' + what }); return d; };
  const link = (title, url, note) => E('div', 'card', E('div', 'split2', E('div', 'grow', E('strong', null, title), E('div', 'addr', url), E('div', 'row', copy(url, 'link')), E('p', 'muted small', note)), qr(url, title)));
  const body = h('div', 'stack'), status = h('div', 'stack');
  const paintStatus = st => {
    const lastTxt = st.last_kot_at ? `${ago(st.now - st.last_kot_at)} (${SB.time(st.last_kot_at)})` : 'None yet';
    status.replaceChildren(E('div', 'card', E('strong', null, 'Is it working right now?'),
      E('div', 'kv', E('span', 'muted', 'Last print received'), E('span', null, st.last_print ? `${ago(st.now - st.last_print.at)}: ${st.last_print.note}` : 'Nothing since the program started'),
        E('span', 'muted', 'Last order from Petpooja'), E('span', null, lastTxt),
        E('span', 'muted', 'Orders received today'), E('span', null, st.kots_today),
        E('span', 'muted', 'Customer TVs connected'), E('span', null, h('span', 'chip ' + (st.tv_connected ? 'ok' : 'dim'), st.tv_connected ? st.tv_connected + ' connected' : 'None')),
        E('span', 'muted', 'Kitchen screens connected'), E('span', null, st.screens_connected),
        E('span', 'muted', 'Android apps (1.2 or newer)'), E('span', null, (st.apps || []).length ? st.apps.map(a => `${a.role === 'tv' ? 'Customer TV' : 'Kitchen board'}: version ${a.version}${a.turned ? ', turned by the app' : ''}`).join(' · ') : 'None')),
      E('p', 'muted small', st.last_kot_at ? 'If this stays old while orders are being taken, run "Check connection" from the Start menu of the PC that prints the KOT.' : 'Print one KOT from Petpooja to the "kds" printer. It should appear here within seconds.')));
  };
  const paint = () => {
    if (!ip) { body.replaceChildren(E('div', 'card', E('strong', null, 'No network address found'), E('p', 'muted', 'Connect this PC to the shop Wi-Fi or a LAN cable, then reload this page. Without a network the TV and the Petpooja printer cannot reach it.'))); return; }
    const base = `http://${ip}:${s.http_port}`, kot = `${ip}:${s.kot_port}`;
    body.replaceChildren(
      link('App for Android tablets, phones and TVs', base + '/app', 'Full screen, without a browser. Scan the code with the tablet (or type the link), open the downloaded file and allow the installation. The app finds this PC by itself and asks once: kitchen board or customer TV. It updates itself from this PC. Works on Android TV and Google TV, not on Samsung or LG TVs.'),
      link('Customer TV', base + '/display', 'Type this into the TV browser once, or scan the code with a phone to try it. Then bookmark it.'),
      link('Kitchen board on other PCs, laptops and phones', base, 'Any device on the same Wi-Fi or LAN cable can open it.'),
      E('div', 'card', E('strong', null, 'Petpooja on a second POS'),
        E('p', 'muted', 'Run SmashBoard-Setup.exe on that PC and choose "Second POS". It adds the printer, finds this PC by itself and keeps every KOT until it has arrived here. Nothing has to be changed there when this address changes.'),
        E('p', 'muted small', `A printer set up by hand needs this address and has to be corrected after every change: ${kot}, port type Raw, driver Generic / Text Only.`), E('div', 'row', copy(ip, 'IP address'))),
      E('div', 'card', E('strong', null, 'Is Petpooja on this same PC?'),
        E('p', 'muted', 'SmashBoard-Setup.exe already added the printer, with the name you chose ("SmashKDS" unless you changed it). Printer missing? Close Petpooja, open "Set up KOT printer" in the Start menu (or setup-printer.bat in the Smash Board folder), then open Petpooja again. It keeps working when this PC\'s address changes.'),
        E('p', 'muted small', 'In Petpooja, choose that printer for KOT (not Bill) and keep the paper printer as well. Setting it up by hand? Use 127.0.0.1 and untick "SNMP Status Enabled", or Windows can show the printer as offline and hold every KOT.')));
  };
  const head = [h('h1', null, 'Screens & Connection'), h('p', 'lead', 'The addresses the TV, other screens and the Petpooja printer use to reach this PC.')];
  if (s.ip_alert) {
    const a = s.ip_alert;
    head.push(E('div', 'card alert', E('strong', null, `This PC's address changed: ${a.from} to ${a.to}`), E('p', null, 'A printer on the second POS may still send to the old address. Install the newest Smash Board there ("Second POS"): it finds this PC by itself, now and after every later change. This message goes away when an order from there arrives.'),
      E('div', 'row', btn('Done', 'primary', async () => { await SB.api('POST', '/api/screens/ack', {}); if ($('ipAlert')) $('ipAlert').hidden = true; SB.renderSettings('screens'); }))));
  }
  if (s.ips.length > 1) {
    const pick = E('div', 'row'); const buttons = s.ips.map(a => { const b = btn(a, a === ip ? 'primary sm' : 'sm', async () => { ip = a; buttons.forEach(([x, bb]) => bb.className = 'btn ' + (x === ip ? 'primary sm' : 'sm')); paint(); }); pick.append(b); return [a, b]; });
    head.push(E('div', 'card', E('strong', null, 'This PC has more than one network address'), E('p', 'muted', 'Choose the one on the same network as the TV and Petpooja (normally starts with 192.168). A virtual or VPN address will not work.'), pick));
  }
  page.append(...head, body, status,
    E('div', 'card', E('strong', null, 'When this address changes'), E('p', 'muted', 'Routers hand out addresses that can change. The Android app and a second POS set up with SmashBoard-Setup.exe find this PC again by themselves. Only a link typed into a browser has to be typed again.')));
  paint(); paintStatus(s);
  const timer = setInterval(async () => { if (!page.isConnected) return clearInterval(timer); try { paintStatus(await SB.api('GET', '/api/screens')); } catch (e) {} }, 5000);
}

/* ---------- Customer Display (TV) ---------- */
async function displayPage(page) {
  const c = await SB.api('GET', '/api/display');
  const msgs = h('textarea', 'in'); msgs.rows = 5; msgs.value = (c.messages || []).join('\n'); msgs.style.cssText = 'width:100%;font:inherit';
  const secs = inp(c.banner_seconds, { type: 'number', min: 3, max: 60 });
  const colsI = inp(c.columns, { type: 'number', min: 2, max: 8 }), rowsI = inp(c.rows, { type: 'number', min: 1, max: 8 }), srow = inp(c.scroll_row_seconds, { type: 'number', min: 2, max: 30 }), spause = inp(c.scroll_pause_seconds, { type: 'number', min: 1, max: 20 }), adis = inp(c.auto_dispatch_minutes, { type: 'number', min: 0, max: 15 });
  const aclr = h('select', 'in'); [[0, 'Never'], [60, 'After 1 hour'], [120, 'After 2 hours'], [180, 'After 3 hours'], [360, 'After 6 hours']].forEach(([v, t]) => { const o = h('option', null, t); o.value = v; aclr.append(o); }); aclr.value = String(c.auto_clear_minutes || 0);
  const wave = inp(c.wave_minutes, { type: 'number', min: 1, max: 30 }), hand = inp(c.handover_minutes, { type: 'number', min: 0, max: 10 });
  const vOn = chk(c.voice.enabled, 'Voice announcements on (off = the Announce button rings nothing)');
  const vReady = chk(c.voice.on_ready, 'Also announce by itself when an order is marked Ready (off: only the Announce button speaks)');
  const rate = h('select', 'in'); [[0.6, 'Very slow'], [0.7, 'Slow'], [0.8, 'A little slow (recommended)'], [0.9, 'Almost normal'], [1, 'Normal'], [1.1, 'Fast']].forEach(([v, t]) => { const o = h('option', null, t); o.value = v; rate.append(o); });
  rate.value = String([0.6, 0.7, 0.8, 0.9, 1, 1.1].reduce((a, b) => Math.abs(b - c.voice.rate) < Math.abs(a - c.voice.rate) ? b : a));
  const gender = h('select', 'in'); [['female', 'Female voice'], ['male', 'Male voice']].forEach(([v, t]) => { const o = h('option', null, t); o.value = v; gender.append(o); }); gender.value = c.voice.gender;
  const rep = inp(c.voice.repeat, { type: 'number', min: 1, max: 3 }), tpl = inp(c.voice.template), tplMany = inp(c.voice.template_many), lang = inp(c.voice.lang);
  let host = /^(localhost|127\.)/.test(location.hostname) ? null : location.origin;
  if (!host) { try { const sc = await SB.api('GET', '/api/screens'); if (sc.ips[0]) host = `http://${sc.ips[0]}:${sc.http_port}`; } catch (e) {} }
  const url = (host || 'http://<this PC\'s IP address>:' + (location.port || 80)) + '/display';
  const showWait = chk(c.show_wait, 'Show how long a new order would wait (top of the screen)');
  const total = h('strong'), sum = () => { total.textContent = `Customers see: about ${Math.ceil((+wave.value || 0) + (+hand.value || 0))} min when the tawas are free`; };
  wave.addEventListener('input', sum); hand.addEventListener('input', sum); sum();
  page.append(h('h1', null, 'Customer Display'), h('p', 'lead', 'The TV opens this address in its browser:'),
    E('div', 'card', E('strong', null, url), E('p', 'muted', 'Use the PC\'s network address, never "localhost", on the TV. Shows numbers only, no names or items.')),
    E('div', 'card form', E('strong', null, 'Automatic touches'), E('p', 'muted', 'The page also reloads itself after an update, hides the mouse, keeps the layout steady for any screen size and shows a welcome screen when there are no orders. Nothing to set for those.'),
      showWait.label),
    E('div', 'card form', E('strong', null, 'Sliding banner'), lab('Messages (one per line, up to 10)', msgs), lab('Seconds each message stays', secs)),
    E('div', 'card form', E('strong', null, 'Many orders'), E('p', 'muted', 'The TV shows this many numbers per row and rows at once. When there are more, it scrolls down slowly, rests, then glides quickly back to the top. A number that just turned ready is brought into view.'),
      lab('Numbers per row (2 to 8)', colsI), lab('Rows on screen (1 to 8)', rowsI), lab('Seconds the slow scroll takes per row', srow), lab('Seconds to rest at the top and the bottom', spause)),
    E('div', 'card form', E('strong', null, 'Dispatch'), E('p', 'muted', 'When every item switch of an order is on, the order is READY: its number turns green on the TV and the voice calls it. The kitchen then presses Dispatch. If nobody does, it is dispatched by itself after this many minutes.'),
      lab('Automatic dispatch after (minutes, 0 = never)', adis),
      lab('Clear orders nobody finished on the board', aclr), E('p', 'muted small', 'For orders that were served without pressing Ready. They leave the board and the TV by themselves.')),
    E('div', 'card form', E('strong', null, 'Waiting time'), E('p', 'muted', 'The TV uses exactly these times. The countdown starts when the dosa is put on a tawa. When the tawas are full, the wait for a free place is added.'),
      lab('Minutes a dosa needs on the tawa', wave), lab('Minutes to pack and hand over', hand), total),
    E('div', 'card form', E('strong', null, 'Voice'), vOn.label, vReady.label, lab('Speed', rate), lab('Voice', gender), lab('Language code (en-IN, en-GB, hi-IN, kn-IN…)', lang), lab('Times to repeat (1 to 3)', rep), lab('What it says for one number. Keep {n} where the number goes', tpl), lab('What it says when several numbers are announced together. {n} becomes every number one by one, like "1 2, 1 5 and 2 1"', tplMany),
      E('div', 'row', btn('Test on the TV', '', async () => { await SB.api('POST', '/api/display/test', {}); SB.toast('Sent: the TV shows 0 and says it'); }), E('span', 'muted small', 'Shows number 0 on the TV for a few seconds and speaks it. If nothing is heard, press OK on the TV remote once.')),
      E('p', 'muted', 'The voice is made by the TV\'s browser; if the TV cannot speak, the kitchen PC makes it with its Windows voices and the TV plays it (run test-voice.bat to check). The exact male or female sound depends on the voices installed. Someone must press OK on the TV remote once after the page opens, otherwise browsers keep the sound off.')),
    btn('Save', 'primary', async () => {
      await SB.api('PUT', '/api/display', { messages: msgs.value.split('\n'), banner_seconds: +secs.value, columns: +colsI.value, rows: +rowsI.value, scroll_row_seconds: +srow.value, scroll_pause_seconds: +spause.value, auto_dispatch_minutes: +adis.value, auto_clear_minutes: +aclr.value, wave_minutes: +wave.value, handover_minutes: +hand.value, show_wait: showWait.box.checked,
        voice: { enabled: vOn.box.checked, on_ready: vReady.box.checked, rate: +rate.value, gender: gender.value, repeat: +rep.value, template: tpl.value, template_many: tplMany.value, lang: lang.value } });
      SB.toast('Saved. The TV updates by itself.');
    }));
}

async function historyPage(page) {
  const [jobs, audit] = await Promise.all([SB.api('GET', '/api/print-jobs'), SB.api('GET', '/api/audit')]);
  page.append(h('h1', null, 'Print History'), h('p', 'lead', 'Every production slip that was printed or previewed, and every change made in settings.'));
  const showSnap = async id => { const j = await SB.api('GET', `/api/print-jobs/${id}`); SB.modal({ title: `Slip ${j.id}`, build: b => { const p = h('pre', 'snap'); p.textContent = j.print_snapshot.text; b.append(p); }, actions: [{ label: 'Close', close: true }] }); };
  page.append(E('div', 'card tablewrap', h('strong', null, 'Production slips'),
    jobs.length ? E('table', 't', E('thead', null, E('tr', null, ['Time', 'Slip', 'Printer', 'Template', 'Result', 'By', ''].map(x => h('th', null, x)))),
      E('tbody', null, jobs.map(j => { const [t, k, why] = JOB[j.status] || [j.status, 'dim', '']; return E('tr', null,
        E('td', null, SB.time(j.created_at)), E('td', null, `${j.batch_number} · ${j.tawa_name}`), E('td', null, j.route_name || '-'), E('td', null, `${j.template_name || '-'} v${j.template_version}`),
        E('td', null, h('span', 'chip ' + k, t), j.reprint_of ? E('div', 'muted small', `Reprint of #${j.reprint_of}: ${j.reprint_reason || 'retry'}`) : '', E('div', 'muted small', j.error_message || why), j.attempts > 1 ? E('div', 'muted small', j.attempts + ' attempts') : ''),
        E('td', null, j.requested_by || ''), E('td', null, btn('View slip', 'sm', async () => showSnap(j.id)))); }))) : h('p', 'muted', 'Nothing printed yet.')));
  page.append(E('div', 'card tablewrap', h('strong', null, 'Audit trail'), E('table', 't', E('thead', null, E('tr', null, ['Time', 'Who', 'What', 'Details'].map(x => h('th', null, x)))),
    E('tbody', null, audit.map(a => E('tr', null, E('td', null, SB.time(a.at)), E('td', null, a.actor || ''), E('td', null, a.action.replace(/_/g, ' ')), E('td', 'muted small', a.details ? Object.entries(a.details).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join(' · ') : '')))))));
}


/* ---------- Access & PINs ---------- */
async function accessPage(page) {
  const st = await SB.api('GET', '/api/settings'), p = st.employee_perms;
  page.append(h('h1', null, 'Access & PIN'), h('p', 'lead', 'The kitchen screens need no PIN. Settings open only after tapping the top-right corner 7 or more times in a row and entering the admin PIN, and close again when you press Done.'));
  const mk = (key, text) => { const c = chk(p[key], text); c.box.addEventListener('change', async () => { try { await SB.api('PUT', '/api/settings', { employee_perms: { [key]: c.box.checked } }); SB.toast('Saved'); SB.refreshState && SB.refreshState(); } catch (e) { c.box.checked = !c.box.checked; SB.toast(e.message); } }); return c.label; };
  page.append(E('div', 'card form', E('strong', null, 'What the kitchen screens may do besides running the board'),
    mk('menu', 'Add and edit dosa varieties (menu)'), mk('tawas', 'Add tawas and switch them on or off'), mk('tv', 'Change the messages on the customer TV')));
  const a = inp('', { type: 'password', ph: 'New PIN (4 to 8 digits)' }), b2 = inp('', { type: 'password', ph: 'Repeat new PIN' }); a.inputMode = b2.inputMode = 'numeric'; a.maxLength = b2.maxLength = 8;
  page.append(E('div', 'card form', E('strong', null, 'Admin PIN'), a, b2, E('div', 'row', btn('Change PIN', '', async () => {
    if (a.value !== b2.value) throw new Error('The two PINs are not the same');
    await SB.api('POST', '/api/pin', { pin: a.value }); a.value = b2.value = ''; SB.toast('Admin PIN changed. Use the new PIN next time.');
    SB.endAdmin(); location.hash = '#/';
  })), E('p', 'muted small', 'Forgot the PIN? On the kitchen PC, run reset-pin.bat.')));
}
