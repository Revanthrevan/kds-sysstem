/* Kitchen board: live orders from Petpooja KOTs, with the production column beside them. */
const board = $('board');
/* ---------- tickets ---------- */
const tickets = new Map();          // id -> { data, el, age, elapsed }
let skew = 0;                       // server clock minus this device's clock, so timers agree on every screen
fetch('/', { method: 'HEAD' }).then(r => { const d = r.headers.get('Date'); if (d) skew = new Date(d) - Date.now(); }).catch(() => {});

const clean = {
  table: s => (s || '').replace(/^\s*(table|tbl)\s*[:.\-]?\s*/i, '').trim(),
  kot: s => (s || '').replace(/^\s*kot\s*(no|#)?\s*[:.\-]?\s*/i, '').trim(),
};
const who = o => o.kotNo ? `KOT ${o.kotNo}` : `Order #${o.id}`;


function build(o) {
  const el = h('article', 'ticket');
  el.dataset.id = o.id; el.dataset.state = 'fresh';
  const age = h('i'); const bar = h('div', 'age'); bar.append(age);
  const head = h('div', 'head'), whoEl = h('div', 'who'), sub = h('div', 'sub');
  whoEl.append(h('span', 'kotno', who(o)), sub);
  if (o.table) sub.append(h('span', 'chip', 'Table ' + clean.table(o.table)));
  if (o.token && o.token !== o.kotNo) sub.append(h('span', 'chip', 'Token ' + o.token));
  if (o.type) sub.append(h('span', 'chip dim', o.type));
  const prog = h('span', 'chip dim', '');
  const elapsed = h('time', 'elapsed', '0:00');
  const more = h('button', 'more', '•••'); more.type = 'button'; more.setAttribute('aria-label', `More for ${who(o)}`);
  more.addEventListener('click', () => orderMenu(o.id));
  const side = h('div', 'side-r'); side.append(elapsed, more); head.append(whoEl, side);
  const held = h('div', 'heldbar'); held.hidden = true;
  const now = h('button', 'btn', 'Cook now'); now.type = 'button'; now.addEventListener('click', () => orderAction(o.id, 'resume', `${who(o)} is back in the queue`));
  held.append(h('span', null, 'Customer asked to wait'), now);

  const ul = h('ul', 'lines'), rowsEl = [];
  if (o.image) {
    el.classList.add('pic');
    const li = h('li', 'pic'), img = h('img', 'slip');
    img.src = o.image; img.alt = 'Printed KOT';
    li.append(img); ul.append(li);
  } else if (o.unreadable) {
    ul.append(h('li', 'note bad', 'This print could not be read as text. On the Petpooja PC, set the "kds" printer driver to Generic / Text Only.'));
  } else if (o.items.length) {
    sub.append(prog);
    o.items.forEach((it, i) => {
      const li = h('li', 'item'), txt = h('div', 'txt');
      txt.append(h('span', 'nm', it.name));
      if (it.note) txt.append(h('span', 'nt', it.note));
      const sw = h('button', 'sw'); sw.type = 'button';
      sw.setAttribute('role', 'switch'); sw.setAttribute('aria-label', `${it.name} ready`);
      sw.disabled = state === 'offline';
      sw.addEventListener('click', () => toggleItem(o.id, i));
      li.append(h('span', 'qty', it.qty), txt, sw);
      ul.append(li); rowsEl.push({ li, sw });
    });
  } else {
    for (const l of o.lines) ul.append(h('li', 'note', l));
  }
  const btn = h('button', 'ready', 'Mark all ready');
  btn.type = 'button';
  btn.disabled = state === 'offline';
  const ann = h('button', 'announce', '🔔 Announce on TV'); ann.type = 'button'; ann.hidden = true;
  ann.addEventListener('click', () => announceOnTv(o.id));
  const auto = h('div', 'auto'); auto.hidden = true;
  btn.addEventListener('click', () => { const t = tickets.get(o.id); if (!t) return; (!t.data.items.length || t.allReady) ? dispatch(o.id) : markAll(o.id); });
  el.append(bar, head, held, ul, auto, ann, btn);
  const t = { data: o, el, age, elapsed, prog, btn, ann, auto, held, rowsEl, busy: false, allReady: false, readyAt: null };
  tickets.set(o.id, t);
  paint(t);
  return el;
}

// reflect each item's ready state on the switches, the progress chip and the main button
function paint(t) {
  const items = t.data.items || [];
  t.held.hidden = !t.data.held; t.el.classList.toggle('held', !!t.data.held);
  t.rowsEl.forEach((r, i) => {
    const on = !!items[i].ready;
    r.li.classList.toggle('on', on);
    r.sw.setAttribute('aria-checked', String(on));
  });
  const n = items.filter(i => i.ready).length, all = items.length > 0 && n === items.length;
  if (!items.length) return t.btn.textContent = 'Mark ready';
  t.prog.textContent = all ? 'All ready' : `${n}/${items.length} ready`;
  t.prog.classList.toggle('all', all);
  t.allReady = all;
  if (all && !t.readyAt) t.readyAt = t.data.readyAt || (Date.now() + skew);     // starts the automatic-dispatch countdown
  if (!all) t.readyAt = null;
  t.el.classList.toggle('isready', all);
  t.ann.hidden = !all; t.auto.hidden = !all || !(autoMin > 0);
  t.btn.textContent = all ? 'Dispatch' : 'Mark all ready';
  tickAuto(t);
}
let autoMin = 3;                    // minutes until a ready order is dispatched by itself (0 = off); set in Settings > Customer Display
function loadAuto() { fetch('/api/display').then(r => r.json()).then(c => { autoMin = +c.auto_dispatch_minutes || 0; for (const t of tickets.values()) paint(t); }).catch(() => {}); }
function tickAuto(t) {
  if (!t.allReady || !(autoMin > 0) || !t.readyAt) return;
  const left = Math.max(0, Math.ceil((t.readyAt + autoMin * 60000 - (Date.now() + skew)) / 1000));
  t.auto.textContent = `Dispatches by itself in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
setInterval(() => { for (const t of tickets.values()) tickAuto(t); }, 1000);
function announceOnTv(id) {
  fetch(`/announce?id=${id}`, { method: 'POST' }).then(r => { if (!r.ok) throw new Error(); showToast('Announced on the TV', null); })
    .catch(() => showToast('Could not announce: no connection to the kitchen PC', null));
}

// what the customer asked for: wait, or cancel. Both can be taken back (Cook now on the card, Recall in Past orders).
async function orderAction(id, action, text) {
  try { await SB.api('POST', `/api/orders/${id}/${action}`, {}); SB.toast(text); } catch (e) { SB.toast(e.message); }
}
function orderMenu(id) {
  const t = tickets.get(id); if (!t) return; const name = who(t.data);
  const m = SB.modal({ title: name, actions: [{ label: 'Close', close: true }], build: body => {
    const opt = (cls, label, help, fn) => { const b = h('button', 'btn wide ' + cls); b.type = 'button'; b.append(h('strong', null, label), h('span', 'muted', help)); b.addEventListener('click', () => { m.close(); fn(); }); body.append(b); };
    if (!t.allReady && !t.data.held) opt('', 'Customer will wait', 'Do not cook it now', () => orderAction(id, 'later', `${name} is on hold`));
    if (t.data.held) opt('', 'Cook now', 'Back into the queue', () => orderAction(id, 'resume', `${name} is back in the queue`));
    opt('danger', 'Cancel order', 'Leaves the board and the TV', async () => {
      if (await SB.confirm({ title: `Cancel ${name}?`, message: 'You can bring it back from Past orders.', ok: 'Cancel order', danger: true })) orderAction(id, 'cancel', `${name} cancelled`); });
  } });
}

function toggleItem(id, i) {
  const t = tickets.get(id); if (!t || t.busy) return;
  const it = t.data.items[i], val = !it.ready;
  it.ready = val; paint(t);
  fetch(`/item?id=${id}&i=${i}&ready=${val ? 1 : 0}`, { method: 'POST' })
    .then(r => { if (!r.ok) throw new Error('not saved'); })
    .catch(() => { it.ready = !val; if (tickets.get(id) === t) paint(t); });
}

// one tap: flip every remaining switch in a quick cascade. The order is then READY (the TV turns green) and waits for Dispatch.
function markAll(id) {
  const t = tickets.get(id); if (!t || t.busy) return;
  t.busy = true; t.btn.disabled = true;
  const snap = t.data.items.map(i => i.ready);
  const todo = []; t.data.items.forEach((it, i) => { if (!it.ready) todo.push(i); });
  const step = reduce.matches ? 0 : 70;
  todo.forEach((i, k) => setTimeout(() => { if (tickets.get(id) === t) { t.data.items[i].ready = true; paint(t); } }, k * step));
  setTimeout(() => {
    if (tickets.get(id) !== t) return;
    t.busy = false; t.btn.disabled = state === 'offline';
    fetch(`/ready?id=${id}`, { method: 'POST' }).then(r => { if (!r.ok) throw new Error('not saved'); })
      .catch(() => { restore(t.data, snap); if (tickets.get(id) === t) paint(t); showToast(`${who(t.data)} was not marked ready: no connection to the kitchen PC`, null); });
  }, todo.length ? todo.length * step + (step ? 200 : 0) : 0);
}
// dispatch: the order leaves the board and the TV (5 second undo)
function dispatch(id) {
  const t = tickets.get(id); if (!t || t.busy) return;
  markReady(id, t.data.items.map(i => i.ready));
}

/* ---------- columns: tickets flow down their column, no rows ----------
   Each ticket keeps its column; a new one goes to the shortest column, so a 2-item and a 5-item ticket sit naturally under each other.
   Columns: Settings > Kitchen Screen (Auto = as many as fit the screen). */
let kdsCols = 0, mSig = '', mQueued = false;
const GAPX = 16, PADX = 20, MINW = 250, AUTOW = 300;
SB.setColumns = n => { n = Number(n) || 0; if (n !== kdsCols) { kdsCols = n; relayout(true); } };
function masonry() {
  const W = board.clientWidth - 2 * PADX; if (W <= 0) return;
  const fit = Math.max(1, Math.floor((W + GAPX) / (MINW + GAPX)));
  const n = kdsCols > 0 ? Math.min(kdsCols, fit) : Math.max(1, Math.min(6, Math.floor((W + GAPX) / (AUTOW + GAPX))));
  const cw = Math.floor((W - GAPX * (n - 1)) / n);
  const items = [...board.children].filter(c => c.classList.contains('ticket') && !c.classList.contains('ghost')).sort((a, b) => +a.dataset.id - +b.dataset.id);
  if (board._n !== n) { items.forEach(e => { e._col = null; }); board._n = n; }
  for (const e of items) if (e.style.width !== cw + 'px') e.style.width = cw + 'px';
  const hs = new Array(n).fill(0);
  for (const e of items) {
    let c = e._col; if (c == null || c >= n) { c = hs.indexOf(Math.min(...hs)); e._col = c; }
    e.style.left = (PADX + c * (cw + GAPX)) + 'px'; e.style.top = (PADX + hs[c]) + 'px';
    hs[c] += e.offsetHeight + GAPX;
  }
  board.style.height = (PADX + Math.max(0, ...hs)) + 'px';
}
function relayout(animate) {
  if (mQueued) return; mQueued = true;
  requestAnimationFrame(() => { mQueued = false; const sig = [board.clientWidth, kdsCols, ...[...board.children].map(c => c.offsetHeight)].join(','); if (sig === mSig) return; mSig = sig; if (animate) reflow(board, masonry); else masonry(); });
}
if (window.ResizeObserver) new ResizeObserver(() => relayout(true)).observe(board);
addEventListener('resize', () => relayout(false));
setInterval(() => relayout(true), 1500);        // a ticket that grew or shrank (a note, an item added) makes the others close up or make room

function addOrder(o, animate) {
  if (tickets.has(o.id)) {
    if (tickets.get(o.id).data.receivedAt === o.receivedAt) return;
    removeOrder(o.id);              // same number from a restarted bridge: treat as a new order
  }
  const el = build(o);
  reflow(board, () => { board.append(el); masonry(); });
  if (animate) enter(el);
  refresh(); tickTimes();
}
function removeOrder(id) {
  const t = tickets.get(id); if (!t) return;
  tickets.delete(id);
  reflow(board, () => { leave(t.el); masonry(); });
  fadeOut(t.el);
  refresh();
}
function refresh() {
  const n = tickets.size;
  $('count').textContent = `${n} open`;
  $('empty').hidden = n > 0 || state === 'offline';
}
function tickTimes() {
  const now = Date.now() + skew;
  for (const t of tickets.values()) {
    const sec = Math.max(0, Math.floor((now - t.data.receivedAt) / 1000));
    t.elapsed.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    t.age.style.width = Math.min(sec / 900, 1) * 100 + '%';
    t.el.dataset.state = sec >= 900 ? 'late' : sec >= 480 ? 'warn' : 'fresh';
  }
}
setInterval(tickTimes, 1000);

/* ---------- mark ready, with a 5 second undo ---------- */
const pending = new Map();           // id -> { timer, data, toast }
function restore(data, snap) { (data.items || []).forEach((it, i) => { it.ready = !!(snap && snap[i]); }); }
function markReady(id, snap) {
  const t = tickets.get(id); if (!t) return;
  const data = t.data;
  removeOrder(id);
  SB.groupToast('dispatch', id, n => n === 1 ? `${who(data)} dispatched` : `${n} orders dispatched`, () => undo(id, true));
  pending.set(id, { timer: setTimeout(() => commit(id), 5000), data, snap });
}
function commit(id) {
  const p = pending.get(id); if (!p) return;
  pending.delete(id); clearTimeout(p.timer); SB.groupRelease('dispatch', id);
  fetch('/done?id=' + id, { method: 'POST', keepalive: true })
    .then(r => { if (!r.ok) throw new Error('not saved'); })
    .catch(() => { restore(p.data, p.snap); addOrder(p.data, true); showToast(`${who(p.data)} was not dispatched: no connection to the kitchen PC`, null); });
}
function undo(id) {
  const p = pending.get(id); if (!p) return;
  pending.delete(id); clearTimeout(p.timer);
  restore(p.data, p.snap);
  addOrder(p.data, true);
}
addEventListener('pagehide', () => [...pending.keys()].forEach(commit));

/* ---------- live feed from the bridge, with an honest Offline state ---------- */
const OFFLINE_AFTER = 6000, SILENT_AFTER = 25000;   // ms; the bridge sends a heartbeat every 10 s
let es = null, loaded = false, state = 'connecting', badSince = Date.now(), lastSeen = Date.now(), lastTry = 0;
function setState(s) {
  if (s === state) return;
  if (s === 'live') badSince = 0; else if (state === 'live') badSince = Date.now();
  state = s;
  $('pill').dataset.state = s;
  $('pillText').textContent = { live: 'Live', connecting: 'Connecting', offline: 'Offline' }[s];
  document.body.classList.toggle('offline', s === 'offline');
  $('offline').hidden = s !== 'offline';
  if (s === 'live') scheduleProd();
  document.querySelectorAll('.ready,.announce,.sw').forEach(b => { b.disabled = s === 'offline' || b.closest('.ticket') && tickets.get(+b.closest('.ticket').dataset.id)?.busy; });
  refresh();
}
function open() {
  if (es) es.close();
  lastTry = lastSeen = Date.now();
  es = new EventSource('/events');
  es.onopen = () => { lastSeen = Date.now(); setState('live'); };
  es.onerror = () => { if (state === 'live') setState('connecting'); };
  const seen = fn => e => { lastSeen = Date.now(); setState('live'); fn(e); };
  es.addEventListener('ping', seen(() => {}));
  es.addEventListener('init', seen(e => {
    const list = JSON.parse(e.data), ids = new Set(list.map(o => o.id));
    for (const id of [...tickets.keys()]) if (!ids.has(id)) removeOrder(id);
    for (const o of list) if (!pending.has(o.id)) addOrder(o, loaded);
    loaded = true;
  }));
  es.addEventListener('order', seen(e => { const o = JSON.parse(e.data); if (!pending.has(o.id)) addOrder(o, true); }));
  es.addEventListener('item', seen(e => {
    const { id, i, ready } = JSON.parse(e.data), t = tickets.get(id);
    if (t && t.data.items[i]) { t.data.items[i].ready = ready; paint(t); }
  }));
  es.addEventListener('held', seen(e => { const { id, held } = JSON.parse(e.data), t = tickets.get(id); if (t) { t.data.held = held; paint(t); } }));
  es.addEventListener('refresh', seen(e => { scheduleProd(); loadAuto(); try { if (JSON.parse(e.data).topic === 'settings') SB.refreshState && SB.refreshState(); } catch (x) {} }));
  es.addEventListener('done', seen(e => { const { id } = JSON.parse(e.data); if (!pending.has(id)) removeOrder(id); }));
}
setInterval(() => {                       // a dropped Wi-Fi often gives no error at all, so watch for silence
  const now = Date.now();
  if (!navigator.onLine) setState('offline');
  else if (state === 'live' && now - lastSeen > SILENT_AFTER) setState('offline');
  else if (state !== 'live' && badSince && now - badSince > OFFLINE_AFTER) setState('offline');
  if (state !== 'live' && navigator.onLine && now - lastTry > 8000) open();
}, 2000);
addEventListener('online', open);
addEventListener('offline', () => setState('offline'));
open();
loadAuto();
refresh();

/* ---------- cook panel: what to cook next, and what is on each tawa ---------- */
let prod = null, prodTimer = 0, drawn = '', holdDraw = false;
function scheduleProd() { clearTimeout(prodTimer); prodTimer = setTimeout(loadProd, 120); }
async function loadProd() {
  try { prod = await SB.api('GET', '/api/production'); renderProd(); } catch (e) { /* the Offline banner already explains this */ }
}
SB.onAuth(() => renderProd());
// new orders arrive while the cook is tapping: never swap a button out from under a finger
$('prod').addEventListener('pointerdown', () => { holdDraw = true; });
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, () => { if (holdDraw) setTimeout(() => { holdDraw = false; renderProd(); }, 120); });

const PRINT = { SENT: ['Slip sent', 'ok'], FAILED: ['Slip failed', 'bad'], UNCERTAIN: ['Slip uncertain', 'warn'], QUEUED: ['Printing…', 'info'] };
const UNDO_MS = 5000;
const tag = o => '#' + (o.token || o.kot_no || o.order_id || '?');
const dosas = n => `${n} dosa${n === 1 ? '' : 's'}`;
const cookGroups = () => prod.batches.filter(b => b.status === 'PLANNED' && !b.tawa_id && b.total > 0);
const button = (cls, label, fn) => {
  const b = h('button', 'btn ' + cls, label); b.type = 'button';
  b.addEventListener('click', async () => {
    if (b.disabled) return; b.disabled = true;                    // one tap, one action
    try { await fn(); } catch (e) { if (e.message !== 'cancelled') SB.toast(e.message); }
    b.disabled = false; drawn = ''; await loadProd();
  });
  return b;
};
function undoToast(text, url) {
  const el = SB.showToast(text, async () => { SB.closeToast(el); try { await SB.api('POST', url, {}); } catch (e) { SB.toast(e.message); } loadProd(); });
  setTimeout(() => SB.closeToast(el), UNDO_MS);
}

// "Add On For Dosa:" / "Vegan - 1" / "[Note] Dry"  ->  "Add On For Dosa: Vegan - 1 · Dry"
const cleanNote = s => (s || '').split('\n').map(l => l.replace(/^\s*\[note\]\s*/i, '').trim()).filter(Boolean).join(' · ').replace(/: · /g, ': ');
// the same dosas added up, most first, each with its instructions and the numbers they belong to
function dosaList(allocs) {
  const sum = new Map();
  for (const a of allocs) {
    const v = sum.get(a.variety_name) || { name: a.variety_name, qty: 0, notes: new Map() }; v.qty += a.qty; sum.set(a.variety_name, v);
    const note = cleanNote(a.note); if (!note) continue;
    const n = v.notes.get(note.toLowerCase()) || { text: note, qty: 0, tags: new Set() }; n.qty += a.qty; n.tags.add(tag(a)); v.notes.set(note.toLowerCase(), n);
  }
  const ul = h('ul', 'cook-list');
  for (const v of [...sum.values()].sort((a, b) => b.qty - a.qty)) {
    const li = h('li'); li.append(h('span', 'cook-qty', v.qty), h('span', 'cook-name', v.name));
    for (const n of v.notes.values()) { const p = h('span', 'cook-note'); p.append(h('b', null, `${n.qty} × ${n.text}`), h('span', 'refs', [...n.tags].join(' '))); li.append(p); }
    ul.append(li);
  }
  return ul;
}
const minutesOn = b => { const m = Math.max(0, Math.floor((Date.now() + skew - b.started_at) / 60000)); return m ? `${m} min` : 'just now'; };
setInterval(() => { if (prod) for (const el of document.querySelectorAll('[data-batch]')) { const b = prod.batches.find(x => x.id === +el.dataset.batch); if (b) el.textContent = minutesOn(b); } }, 5000);
const panelHead = (title, ...right) => { const d = h('div', 'cook-head'); d.append(h('h2', null, title)); const r = h('span', 'cook-meta'); r.append(...right); d.append(r); return d; };

function renderProd() {
  const el = $('prod'); if (!el || !prod || holdDraw) return;
  const sig = JSON.stringify([prod, SB.canDo('perm:menu')]); if (sig === drawn) return; drawn = sig;
  el.textContent = '';
  el.append(nextCard());
  for (const t of prod.tawas) for (const b of prod.batches.filter(b => b.tawa_id === t.id && b.status === 'STARTED')) el.append(tawaCard(t, b));
  if (prod.unmapped.length) {                                        // a dosa the menu does not know is on its order card, but cannot be counted here yet
    const u = h('section', 'card cook cook-new'); u.append(h('p', 'cook-hint', 'New dosa, not counted above. Tap to add it to the menu:'));
    for (const x of prod.unmapped) u.append(button('warn', `${x.raw_name} × ${x.qty}`, async () => {
      if (!SB.canDo('perm:menu')) throw new Error('Ask the admin to add this dosa to the menu'); SB.addMenuItemDialog(x.raw_name, loadProd); }));
    el.append(u);
  }
}

function nextCard() {
  const c = h('section', 'card cook'), groups = cookGroups(), g = groups[0];
  // waiting outside any group: automatic grouping is switched off in Settings
  const loose = prod.pending.reduce((n, v) => n + v.items.filter(i => !i.held).reduce((s, i) => s + i.remaining, 0), 0);
  c.append(panelHead('Cook next', g ? dosas(g.total) : ''));
  if (g) {
    c.append(dosaList(g.allocations));
    const active = prod.tawas.filter(t => t.active), row = h('div', 'tawas'); let free = 0;
    for (const t of active) {
      const busy = prod.batches.some(b => b.tawa_id === t.id && b.status === 'STARTED'), no = g.cannot.includes(t.id);
      const b = button('primary tawa', null, async () => {
        const r = await SB.api('POST', `/api/batches/${g.id}/begin`, { tawa_id: t.id, leave_others: true });
        undoToast(`${dosas(r.total)} on ${t.name}` + (r.left ? `. ${r.left} cannot be cooked there and stay next` : ''), `/api/batches/${g.id}/undo-begin`);
      });
      b.append(h('span', null, t.name)); if (busy || no) b.append(h('small', null, busy ? 'cooking' : 'not for these'));
      b.disabled = busy || no; if (!b.disabled) free++;
      row.append(b);
    }
    c.append(h('p', 'cook-hint', !active.length ? 'No tawa is switched on. The admin can switch one on in Settings.' : free ? 'Tap the tawa you put them on' : 'Every tawa is cooking. Press Ready on one first.'), row);
  } else if (!loose) c.append(h('p', 'cook-hint', 'Nothing to cook. New orders show here by themselves.'));
  if (loose) c.append(button('', `Add ${dosas(loose)} waiting`, () => SB.api('POST', '/api/batches/auto-assign', {})));
  const more = groups.slice(1).reduce((n, b) => n + b.total, 0);
  if (more) c.append(h('p', 'cook-more', `After this: ${more} more waiting`));
  return c;
}

function tawaCard(t, b) {
  const c = h('section', 'card cook on'), time = h('span', null, minutesOn(b)); time.dataset.batch = b.id;
  c.append(panelHead(t.name, `${dosas(b.total)} · `, time), dosaList(b.allocations), h('p', 'refs', [...new Set(b.allocations.map(tag))].join('  ')));
  c.append(button('go', 'Ready', async () => {
    const r = await SB.api('POST', `/api/batches/${b.id}/finish`, {});
    undoToast(r.ready.length ? `Ready: ${r.ready.map(x => '#' + x).join(' ')}` : `${t.name} is free`, `/api/batches/${b.id}/undo-finish`);
  }));
  return c;
}

// Tools > Print a production slip: the dosas on the tawas and the next groups
SB.printSlipDialog = async () => {
  await loadProd(); const list = prod ? [...prod.batches.filter(b => b.status === 'STARTED'), ...cookGroups()] : [];
  const m = SB.modal({ title: 'Print a production slip', actions: [{ label: 'Close', close: true }], build: body => {
    if (!list.length) body.append(h('p', 'muted', 'Nothing is waiting or cooking.'));
    list.forEach((b, i) => { const x = h('button', 'btn wide'); x.type = 'button'; const p = b.last_print && PRINT[b.last_print.status];
      x.append(h('strong', null, b.tawa_name || (i === list.findIndex(y => !y.tawa_id) ? 'Cook next' : b.number)), h('span', 'muted', dosas(b.total) + (p ? ` · ${p[0]}` : '')));
      x.addEventListener('click', () => { m.close(); printDialog(b).catch(e => SB.toast(e.message)); }); body.append(x); });
  } });
};

// The only place a production slip is printed from. It calls the slip endpoint, never the KOT path.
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
    const note = h('p', 'muted small', (prev ? 'A reprint prints the same slip again. ' : csel ? 'Summary is the normal choice. ' : 'This prints the summary of the batch: how many of each dosa. ') + 'The original KOT is not printed again, and the batch and orders do not change.');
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
    loadProd();
  } }] });
}

SB.reloadProd = loadProd;
loadProd();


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
