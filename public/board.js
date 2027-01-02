/* Kitchen board: New orders > one column per tawa > Dispatch. The server decides what is where; this page only draws it and sends taps. */
const board = $('board');
const orders = new Map();           // id -> order, exactly as the server sent it
let tawas = [];                     // every tawa; the columns are the active ones (and one that still has dosas on it)
let skew = 0;                       // server clock minus this device's clock, so timers agree on every screen
let autoMin = 3;                    // minutes until a ready order is dispatched by itself (0 = off)
fetch('/', { method: 'HEAD' }).then(r => { const d = r.headers.get('Date'); if (d) skew = new Date(d) - Date.now(); }).catch(() => {});

const now = () => Date.now() + skew;
const cleanTable = s => (s || '').replace(/^\s*(table|tbl)\s*[:.\-]?\s*/i, '').trim();
const label = o => String(o.token || o.kotNo || o.id);          // the number the customer has and the TV shows
const who = o => `#${label(o)}`;
const dosaName = i => i.variety || i.name;
const dosas = n => `${n} dosa${n === 1 ? '' : 's'}`;
const isDosa = i => i.production !== false;                      // coffee and the like never go on a tawa
const isNew = i => !i.ready && !i.tawa, onTawa = (i, t) => !i.ready && i.tawa === t;
const tawaName = id => (tawas.find(t => t.id === id) || {}).name || 'Tawa';
// "Add On For Dosa:" / "Vegan - 1" / "[Note] Dry"  ->  "Add On For Dosa: Vegan - 1 · Dry"
const cleanNote = s => (s || '').split('\n').map(l => l.replace(/^\s*\[note\]\s*/i, '').trim()).filter(Boolean).join(' · ').replace(/: · /g, ': ');

/* ---------- taps ---------- */
// When a card leaves, the next one slides under the finger: a second tap in the same place right after the first must not act on it.
let lastTapAt = { at: 0, x: 0, y: 0 };
function tap(el, fn) {
  el.type = 'button';
  el.addEventListener('click', async e => {
    if (el.disabled) return;
    if (state === 'offline') return SB.toast('Offline: this screen cannot reach the kitchen PC');
    if (e.clientX && Date.now() - lastTapAt.at < 600 && Math.hypot(e.clientX - lastTapAt.x, e.clientY - lastTapAt.y) < 40) return;
    lastTapAt = { at: Date.now(), x: e.clientX, y: e.clientY };
    el.disabled = true;
    try { await fn(); } catch (err) { if (err.message !== 'cancelled') SB.toast(err.message); }
    el.disabled = false;
  });
  return el;
}
const button = (cls, text, fn) => tap(h('button', 'btn ' + cls, text), fn);
const post = async url => { let r; try { r = await fetch(url, { method: 'POST' }); } catch (e) { throw new Error('No connection to the kitchen PC'); } if (!r.ok) throw new Error('That order is not open any more'); };
const move = (o, items, tawa) => SB.api('POST', `/api/orders/${o.id}/move`, { items, tawa_id: tawa });
const setReady = (o, i, on) => post(`/item?id=${o.id}&i=${i}&ready=${on ? 1 : 0}`);
async function dispatch(o) {
  await post(`/done?id=${o.id}`);
  const el = SB.showToast(`${who(o)} dispatched`, async () => { SB.closeToast(el); try { await post(`/recall?id=${o.id}`); } catch (e) { SB.toast(e.message); } });
  setTimeout(() => SB.closeToast(el), 5000);
}
// the ready part of an order goes out now; the rest stays on its tawas
async function dispatchPart(o, items) {
  const send = on => SB.api('POST', `/api/orders/${o.id}/send`, { items, on });
  await send(true);
  const el = SB.showToast(`${who(o)}: ${items.map(n => `${o.items[n].qty} ${dosaName(o.items[n])}`).join(', ')} dispatched`, async () => { SB.closeToast(el); try { await send(false); } catch (e) { SB.toast(e.message); } });
  setTimeout(() => SB.closeToast(el), 5000);
}
const undoBtn = (what, fn) => { const b = button('undo-btn', '↩', fn); b.setAttribute('aria-label', what); b.title = 'Undo'; return b; };

/* ---------- cards ---------- */
function head(o, menu) {
  const d = h('div', 'k-head'), t = h('time', 'k-time'); t.dataset.since = o.receivedAt;
  d.append(h('strong', 'k-no', who(o)));
  if (o.table) d.append(h('span', 'chip', cleanTable(o.table)));
  d.append(t);
  if (menu) { const m = tap(h('button', 'more', '•••'), () => orderMenu(o)); m.setAttribute('aria-label', `More for ${who(o)}`); d.append(m); }
  return d;
}
function line(i, ...right) {
  const l = h('div', 'k-line'), n = h('div', 'k-txt'), note = cleanNote(i.note);
  n.append(h('span', 'k-name', dosaName(i))); if (note) n.append(h('span', 'k-note', note));
  l.append(h('span', 'k-qty', i.qty), n); if (right.length) { const a = h('div', 'k-act'); a.append(...right); l.append(a); } return l;
}

function newCard(o) {
  const c = h('article', 'k-card'); c.append(head(o, true));
  if (o.image) { const img = h('img', 'slip'); img.src = o.image; img.alt = 'Printed KOT'; c.append(img); }
  else if (o.unreadable) c.append(h('p', 'note bad', 'This print could not be read. In Petpooja, untick "Print without printer driver" for this printer.'));
  else if (!o.items.length) for (const l of o.lines) c.append(h('p', 'note', l));
  if (o.held) { c.classList.add('held'); c.append(h('p', 'k-wait', 'Customer asked to wait')); }
  // dosas made on the same single tawa move together with one tap; a dosa any tawa can make gets a button for each
  const groups = new Map(), rest = [];
  o.items.forEach((i, n) => {
    if (!isNew(i)) return; if (!isDosa(i)) return rest.push([i, n]);
    const key = i.tawas.length === 1 ? 't' + i.tawas[0] : 'i' + n; if (!groups.has(key)) groups.set(key, []); groups.get(key).push([i, n]);
  });
  for (const g of groups.values()) {
    const s = h('div', 'k-group'), row = h('div', 'k-row'), to = g[0][0].tawas; g.forEach(([i]) => s.append(line(i)));
    if (!o.held) { for (const t of to) { const b = button('to', tawaName(t) + ' →', () => move(o, g.map(x => x[1]), t)); b.dataset.t = tone(t); row.append(b); } s.append(row); }
    if (!to.length) s.append(h('p', 'note', 'Switch a tawa on in Settings.'));
    c.append(s);
  }
  if (rest.length) { const s = h('div', 'k-group dim'); rest.forEach(([i]) => s.append(line(i))); c.append(s); }
  if (o.held) c.append(button('wide-btn', 'Cook now', () => SB.api('POST', `/api/orders/${o.id}/resume`, {})));
  else if (o.items.length && o.items.every(i => i.ready || !isDosa(i))) c.append(button('go', 'READY', () => post(`/ready?id=${o.id}`)));
  else if (!o.items.length) c.append(button('go', 'Done', () => dispatch(o)));
  return c;
}
function tawaCard(o, t) {
  const c = h('article', 'k-card'); c.append(head(o));
  o.items.forEach((i, n) => { if (onTawa(i, t)) c.append(line(i,
    undoBtn(`Move ${dosaName(i)} of ${who(o)} back to new orders`, () => move(o, [n], null)),
    (b => { b.setAttribute('aria-label', `${dosaName(i)} of ${who(o)} ready`); return b; })(button('go', 'READY', () => setReady(o, n, true))))); });
  return c;
}
function readyCard(o) {
  const c = h('article', 'k-card' + (o.readyAt ? ' all' : '')); c.append(head(o, true));
  const here = [], out = o.items.filter(i => i.sent);
  o.items.forEach((i, n) => { if (i.ready && !i.sent) { here.push(n); c.append(line(i, undoBtn(`${dosaName(i)} of ${who(o)} is not ready`, () => setReady(o, n, false)))); } });
  if (out.length) c.append(h('p', 'note', 'Already dispatched: ' + out.map(i => `${i.qty} ${dosaName(i)}`).join(', ')));
  if (!o.readyAt) {
    const w = o.items.filter(i => !i.ready && isDosa(i)).map(i => `${i.qty} ${dosaName(i)} (${i.tawa ? tawaName(i.tawa) : 'not started'})`);
    c.append(h('p', 'k-wait', 'Still to come: ' + w.join(', ')));
    const n = here.reduce((s, k) => s + o.items[k].qty, 0), go = button('go wide-btn', `DISPATCH ${n} NOW`, () => dispatchPart(o, here)); go.setAttribute('aria-label', `Dispatch ${dosas(n)} of ${who(o)} now, the rest follows`);
    c.append(go); return c;
  }
  const row = h('div', 'k-row'), bell = button('bell', '🔔', async () => { await post(`/announce?id=${o.id}`); SB.toast('Announced on the TV'); });
  bell.setAttribute('aria-label', `Announce ${who(o)} on the TV`); row.append(bell, button('go', 'DISPATCH', () => dispatch(o))); c.append(row);
  if (autoMin > 0) { const a = h('p', 'k-auto'); a.dataset.leaves = o.readyAt + autoMin * 60000; c.append(a); }
  return c;
}

// what the customer asked for: wait, or cancel. Both can be taken back (Cook now on the card, Past orders).
function orderMenu(o) {
  const m = SB.modal({ title: who(o), actions: [{ label: 'Close', close: true }], build: body => {
    const act = (action, text) => SB.api('POST', `/api/orders/${o.id}/${action}`, {}).then(() => SB.toast(text), e => SB.toast(e.message));
    const opt = (cls, name, help, fn) => { const b = h('button', 'btn wide ' + cls); b.type = 'button'; b.append(h('strong', null, name), h('span', 'muted', help)); b.addEventListener('click', () => { m.close(); fn(); }); body.append(b); };
    if (!o.readyAt && !o.held) opt('', 'Customer will wait', 'Do not cook it now', () => act('later', `${who(o)} is on hold`));
    opt('danger', 'Cancel order', 'Leaves the board and the TV', async () => {
      if (await SB.confirm({ title: `Cancel ${who(o)}?`, message: 'You can bring it back from Past orders.', ok: 'Cancel order', danger: true })) act('cancel', `${who(o)} cancelled`); });
  } });
}

/* ---------- columns ---------- */
const cols = new Map();             // key -> { el, list, count, foot, cards }
const shown = () => tawas.filter(t => t.active || [...orders.values()].some(o => o.items.some(i => onTawa(i, t.id))));
const tone = id => tawas.findIndex(t => t.id === id) % 4;
function column(key, title, cls) {
  let c = cols.get(key);
  if (!c) {
    c = { el: h('section', 'k-col ' + cls), title: h('h2'), count: h('span', 'k-count'), list: h('div', 'k-list'), foot: h('footer', 'k-foot'), cards: new Map() };
    c.foot.hidden = true;
    const top = h('header', 'k-top'); top.append(c.title, c.count); c.el.append(top, c.list, c.foot); cols.set(key, c);
  }
  c.title.textContent = title; return c;
}
// only the cards that changed are drawn again, so a tap on another card is never lost and the column keeps its scroll position
function fill(c, list, draw, empty) {
  const want = new Set(list.map(o => o.id)), fresh = [];
  SB.reflow(c.list, () => {
    for (const [id, x] of c.cards) if (!want.has(id)) { c.cards.delete(id); x.el.remove(); }
    list.forEach((o, n) => {
      const sig = JSON.stringify([o, tawas, autoMin]); let x = c.cards.get(o.id);
      if (!x || x.sig !== sig) { const el = draw(o); if (x) x.el.replaceWith(el); else fresh.push(el); x = { el, sig }; c.cards.set(o.id, x); }
      if (c.list.children[n] !== x.el) c.list.insertBefore(x.el, c.list.children[n] || null);
    });
  });
  fresh.forEach(SB.enter); c.list.dataset.empty = list.length ? '' : empty;
}
// under each tawa: how many of each dosa are on it, and how many more are waiting for it in New
function summary(foot, t, list) {
  const sum = new Map(), add = (i, k) => { const s = sum.get(dosaName(i)) || { on: 0, next: 0 }; s[k] += i.qty; sum.set(dosaName(i), s); };
  for (const o of list) for (const i of o.items) { if (onTawa(i, t.id)) add(i, 'on'); else if (isNew(i) && isDosa(i) && !o.held && i.tawas.length === 1 && i.tawas[0] === t.id) add(i, 'next'); }
  const rows = [...sum].sort((a, b) => b[1].on - a[1].on || b[1].next - a[1].next), tot = k => rows.reduce((n, r) => n + r[1][k], 0);
  foot.textContent = ''; foot.hidden = !rows.length;
  if (rows.length) {
    const tb = h('table'), tr = (tag, a, b, c, cls) => { const r = h('tr', cls); r.append(h(tag, null, a), h(tag, null, b), h(tag, null, c)); return r; };
    tb.append(tr('th', 'Dosa', 'On tawa', 'Waiting')); for (const [n, s] of rows) tb.append(tr('td', n, s.on || '–', s.next || '–'));
    if (rows.length > 1) tb.append(tr('td', 'Total', tot('on'), tot('next'), 'tot')); foot.append(tb);
  }
  return tot('on');
}

let queued = false, finger = false;
function render() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; draw(); }); } }
// never move a button away from under a finger
board.addEventListener('pointerdown', () => { finger = true; });
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, () => { if (finger) setTimeout(() => { finger = false; render(); }, 80); });
function draw() {
  if (finger) return;
  const list = [...orders.values()].sort((a, b) => a.receivedAt - b.receivedAt || a.id - b.id), want = [];
  const c = column('new', 'New orders', 'new'), fresh = list.filter(o => !o.items.length || (!o.readyAt && (o.items.some(i => isNew(i) && isDosa(i)) || o.items.every(i => i.ready || !isDosa(i)))));
  fill(c, fresh, newCard, 'New orders show here by themselves'); c.count.textContent = fresh.length || ''; want.push(c.el);
  for (const t of shown()) {
    const k = column('t' + t.id, t.name, 'tawa'), at = o => Math.min(...o.items.filter(i => onTawa(i, t.id)).map(i => i.tawaAt || 0)); k.el.dataset.t = tone(t.id);
    fill(k, list.filter(o => o.items.some(i => onTawa(i, t.id))).sort((a, b) => at(a) - at(b) || a.id - b.id), o => tawaCard(o, t.id), 'Empty');
    const n = summary(k.foot, t, list); k.count.textContent = n ? dosas(n) : ''; want.push(k.el);
  }
  // whole orders first: they can go now
  const d = column('done', 'Dispatch', 'done'), rd = list.filter(o => o.readyAt || o.items.some(i => i.ready && !i.sent && isDosa(i))).sort((a, b) => !a.readyAt - !b.readyAt || (a.readyAt || 0) - (b.readyAt || 0) || a.id - b.id), all = rd.filter(o => o.readyAt).length;
  fill(d, rd, readyCard, 'Ready orders show here'); d.count.textContent = all ? `${all} ready` : ''; want.push(d.el);
  if (want.length !== board.children.length || want.some((el, n) => board.children[n] !== el)) board.replaceChildren(...want);
  $('count').textContent = `${orders.size} open`;
  tickTimes();
}
function tickTimes() {
  const t = now(), mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  for (const e of board.querySelectorAll('[data-since]')) { const s = Math.max(0, Math.floor((t - e.dataset.since) / 1000)); e.textContent = mmss(s); e.dataset.age = s >= 900 ? 'late' : s >= 480 ? 'warn' : ''; }
  for (const e of board.querySelectorAll('[data-leaves]')) e.textContent = `Leaves by itself in ${mmss(Math.max(0, Math.ceil((e.dataset.leaves - t) / 1000)))}`;
}
setInterval(tickTimes, 1000);

async function loadTawas() { try { tawas = await SB.api('GET', '/api/tawas'); render(); } catch (e) { /* the Offline banner already explains this */ } }
function loadAuto() { fetch('/api/display').then(r => r.json()).then(c => { const n = +c.auto_dispatch_minutes || 0; if (n !== autoMin) { autoMin = n; render(); } }).catch(() => {}); }

/* ---------- live feed from the kitchen PC, with an honest Offline state ---------- */
const OFFLINE_AFTER = 6000, SILENT_AFTER = 25000;   // ms; the server sends a heartbeat every 10 s
let es = null, state = 'connecting', badSince = Date.now(), lastSeen = Date.now(), lastTry = 0;
function setState(s) {
  if (s === state) return;
  if (s === 'live') badSince = 0; else if (state === 'live') badSince = Date.now();
  state = s;
  $('pill').dataset.state = s;
  $('pillText').textContent = { live: 'Live', connecting: 'Connecting', offline: 'Offline' }[s];
  document.body.classList.toggle('offline', s === 'offline');
  $('offline').hidden = s !== 'offline';
}
// after an update the page loads itself again, but never while someone is typing or deciding something
let pageVersion = '';
const offlineText = $('offline').textContent;
function freshPage() { if (document.querySelector('.modal') || dirtyGuard.dirty) return void setTimeout(freshPage, 3000); location.reload(); }
function open() {
  if (es) es.close();
  lastTry = lastSeen = Date.now();
  es = new EventSource('/events');
  es.onopen = () => { lastSeen = Date.now(); setState('live'); $('offline').textContent = offlineText; loadTawas(); };
  es.onerror = () => { if (state === 'live') setState('connecting'); };
  const on = (ev, fn) => es.addEventListener(ev, e => { lastSeen = Date.now(); setState('live'); if (fn) fn(JSON.parse(e.data)); });
  const reset = list => { orders.clear(); for (const o of list) orders.set(o.id, o); loadTawas(); render(); };
  const put = o => { orders.set(o.id, o); render(); };
  on('hello', v => { if (!pageVersion) pageVersion = v.version; else if (v.version !== pageVersion) freshPage(); });
  on('updating', () => { $('offline').textContent = 'Updating Smash Board. It is back in about 2 minutes; KOTs printed now arrive after that.'; });
  on('ping'); on('init', reset); on('orders', reset); on('order', put); on('update', put);
  on('done', ({ id }) => { orders.delete(id); render(); });
  on('refresh', ({ topic }) => { if (topic === 'display') loadAuto(); if (topic === 'settings' && SB.refreshState) SB.refreshState(); });
}
setInterval(() => {                       // a dropped Wi-Fi often gives no error at all, so watch for silence
  const t = Date.now();
  if (!navigator.onLine) setState('offline');
  else if (state === 'live' && t - lastSeen > SILENT_AFTER) setState('offline');
  else if (state !== 'live' && badSince && t - badSince > OFFLINE_AFTER) setState('offline');
  if (state !== 'live' && navigator.onLine && t - lastTry > 8000) open();
}, 2000);
addEventListener('online', open);
addEventListener('offline', () => setState('offline'));
open();
loadAuto();

/* ---------- Tools > Print a production slip: what is on a tawa now ---------- */
SB.printSlipDialog = async () => {
  const list = shown().map(t => [t, [...orders.values()].flatMap(o => o.items).filter(i => onTawa(i, t.id)).reduce((n, i) => n + i.qty, 0)]).filter(x => x[1]);
  const m = SB.modal({ title: 'Print a production slip', actions: [{ label: 'Close', close: true }], build: body => {
    if (!list.length) body.append(h('p', 'muted', 'Nothing is on a tawa.'));
    for (const [t, n] of list) { const x = h('button', 'btn wide'); x.type = 'button'; x.append(h('strong', null, t.name), h('span', 'muted', dosas(n)));
      x.addEventListener('click', async () => { m.close(); try { const b = await SB.api('POST', `/api/tawas/${t.id}/slip`, {}), j = (await SB.api('GET', `/api/print-jobs?batchId=${b.id}`)).filter(p => p.status !== 'PREVIEWED')[0]; await printDialog({ ...b, last_print: j }); } catch (e) { SB.toast(e.message); } }); body.append(x); }
  } });
};
async function printDialog(batch) {
  await SB.login('master');
  const [tpls, routes, st] = await Promise.all([SB.api('GET', '/api/templates'), SB.api('GET', '/api/printer-routes'), SB.api('GET', '/api/state')]);
  const active = tpls.filter(t => t.is_active);
  const usable = routes.filter(r => r.is_enabled);
  const prev = batch.last_print && ['SENT', 'UNCERTAIN'].includes(batch.last_print.status) ? batch.last_print : null;
  let key = SB.uid();
  SB.modal({ title: prev ? `Reprint slip for ${batch.number}` : `Print Production Slip for ${batch.number}`, wide: true, build: (body, api) => {
    const tsel = h('select', 'in'); for (const t of active) { const o = h('option', null, t.name + (t.is_default ? '  (default)' : '')); o.value = t.id; if (t.is_default) o.selected = true; tsel.append(o); }
    const rsel = h('select', 'in'); for (const r of usable) { const o = h('option', null, r.name + (r.printer_type === 'preview' ? '  (nothing is printed)' : `  ·  ${r.printer_identifier}  ·  ${r.paper_width}`)); o.value = r.id; rsel.append(o); }
    if (!usable.length) rsel.append(h('option', null, 'No printer set up'));
    const pick = () => { const t = active.find(x => x.id === +tsel.value); if (t && t.printer_route_id && usable.some(r => r.id === t.printer_route_id)) rsel.value = t.printer_route_id; else { const d = usable.find(r => r.purpose === 'dosa_production'); if (d) rsel.value = d.id; } };
    const copies = h('input', 'in'); copies.type = 'number'; copies.min = 1; copies.max = 5; copies.value = 1;
    const reason = h('input', 'in'); reason.placeholder = 'Why is it printed again? (for example: slip torn)';
    const f = h('div', 'form two');
    const L = (t, x) => { const l = h('label', 'f', t); l.append(x); return l; };
    // the summary (how many of each dosa) is what normally prints; order details only appear when the admin has allowed them
    const csel = !prev && st.slip_details ? h('select', 'in') : null;
    if (csel) for (const [k, t] of [['summary', 'Summary (how many of each dosa)'], ['orders', 'Order details (token by token)'], ['both', 'Summary + order details']]) { const o = h('option', null, t); o.value = k; csel.append(o); }
    f.append(L('Template', tsel), L('Printer', rsel), L('Copies', copies));
    if (csel) f.append(L('What to print', csel));
    if (prev) f.append(L('Reason for reprint', reason));
    body.append(f);
    const note = h('p', 'muted small', (prev ? 'A reprint prints the same slip again. ' : csel ? 'Summary is the normal choice. ' : 'This prints the summary of the tawa: how many of each dosa. ') + 'The original KOT is not printed again, and the batch and orders do not change.');
    const pre = h('pre', 'snap'); pre.textContent = 'Loading preview…';
    body.append(note, pre);
    const loadPrev = async () => { try { const r = await SB.api('GET', `/api/batches/${batch.id}/slip-preview?templateId=${tsel.value}&content=${csel ? csel.value : 'summary'}`); pre.textContent = r.text; } catch (e) { pre.textContent = e.message; } };
    tsel.addEventListener('change', () => { pick(); loadPrev(); }); if (csel) csel.addEventListener('change', loadPrev); pick(); loadPrev();
    api.get = () => ({ templateId: +tsel.value, routeId: +rsel.value, copies: +copies.value || 1, reason: reason.value.trim(), content: csel ? csel.value : 'summary' });
  }, actions: [{ label: 'Cancel', close: true }, { label: prev ? 'Reprint slip' : 'Print slip', kind: 'primary', id: 'go', run: async api => {
    const v = api.get(); if (!usable.length) throw new Error('Add a printer in Settings > Printer Configuration first');
    let job;
    try {
      job = prev
        ? await SB.api('POST', `/api/print-jobs/${prev.id}/reprint`, { reason: v.reason, routeId: v.routeId, idempotencyKey: key })
        : await SB.api('POST', `/api/batches/${batch.id}/print`, { templateId: v.templateId, routeId: v.routeId, copies: v.copies, content: v.content, idempotencyKey: key });
    } catch (e) { key = SB.uid(); throw e; }          // a refused request gets a fresh key; the same key would just return the same answer
    if (job.status === 'FAILED') { key = SB.uid(); throw new Error('Not printed: ' + (job.error_message || 'printer error') + '. Nothing came out, so you can try again.'); }
    if (job.status === 'UNCERTAIN') SB.toast('The connection dropped while sending. Check the printer: the slip may or may not have printed. Use Reprint only if it did not.', { ms: 9000 });
    else if (job.status === 'PREVIEWED') SB.toast('Preview only: nothing was sent to a printer.');
    else SB.toast('Slip sent to the printer. The printer does not confirm paper output, so check that it came out.', { ms: 6000 });
  } }] });
}

/* ---------- past orders: bring a dispatched order back ---------- */
$('pastBtn').addEventListener('click', async () => {
  let list;
  try { const r = await fetch('/api/orders/recent'); if (!r.ok) throw new Error(); list = await r.json(); }
  catch (e) { return showToast('Could not load past orders: no connection to the kitchen PC', null); }
  let m;
  m = SB.modal({ title: 'Past orders (last 3 hours)', wide: true, actions: [{ label: 'Close', close: true }], build: b => {
    if (!list.length) return b.append(h('p', 'muted', 'No dispatched orders in the last 3 hours.'));
    for (const o of list) {
      const row = h('div', 'past'), info = h('div');
      const at = o.doneAt ? new Date(o.doneAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      info.append(h('strong', null, who(o) + (o.token && o.token !== o.kotNo ? ` · Token ${o.token}` : '') + (o.cancelled ? '  ·  CANCELLED' : '')), h('div', 'muted', `${at} · ` + (o.items.length ? o.items.map(i => `${i.qty} × ${i.name}`).join(', ') : 'print only')));
      const rb = h('button', 'btn sm', 'Recall'); rb.type = 'button';
      rb.addEventListener('click', async () => {
        rb.disabled = true;
        try { const r = await fetch(`/recall?id=${o.id}`, { method: 'POST' }); if (!r.ok) throw new Error(); showToast(`${who(o)} is back on the board`, null); m.close(); }
        catch (e) { rb.disabled = false; showToast('Could not bring it back: it may already be open, or the kitchen PC is not reachable', null); }
      });
      row.append(info, rb); b.append(row);
    }
  } });
});
