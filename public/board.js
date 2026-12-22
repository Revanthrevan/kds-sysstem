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
  head.append(whoEl, elapsed);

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
  el.append(bar, head, ul, auto, ann, btn);
  const t = { data: o, el, age, elapsed, prog, btn, ann, auto, rowsEl, busy: false, allReady: false, readyAt: null };
  tickets.set(o.id, t);
  paint(t);
  return el;
}

// reflect each item's ready state on the switches, the progress chip and the main button
function paint(t) {
  const items = t.data.items || [];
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

/* ---------- production column: waiting dosas, tawa batches, print production slip ---------- */
let prod = null, prodTimer = 0;
function scheduleProd() { clearTimeout(prodTimer); prodTimer = setTimeout(loadProd, 120); }
async function loadProd() {
  try { prod = await SB.api('GET', '/api/production'); renderProd(); } catch (e) { /* the Offline banner already explains this */ }
}
SB.onAuth(() => renderProd());

// same colours as the customer TV: grey = not started, blue = preparing, amber = almost ready / taking long, green = ready
const STATUS = { PLANNED: ['Not started', 'wait'], CONFIRMED: ['Not started', 'wait'], STARTED: ['Preparing', 'prep'], COMPLETED: ['Done', 'ready'] };
const PRINT = { SENT: ['Slip sent', 'ok'], FAILED: ['Slip failed', 'bad'], UNCERTAIN: ['Slip uncertain', 'warn'], QUEUED: ['Printing…', 'info'] };
const act = (fn) => async () => { try { await fn(); } catch (e) { if (e.message !== 'cancelled') SB.toast(e.message); } };

const tag = o => '#' + (o.token || o.kot_no || o.order_id || '?');
const dismissed = new Set();      // "it does not fit" questions the cook chose to leave (the next KOT can still join)
const orderLines = (allocs, key) => {
  const m = new Map();
  for (const a of allocs) { const o = m.get(a.order_id) || { order_id: a.order_id, token: a.token, kot_no: a.kot_no, lines: [] }; o.lines.push(`${a.variety_name} ${a.qty}`); m.set(a.order_id, o); }
  return [...m.values()];
};
const openBatches = () => prod.batches.filter(b => b.status === 'PLANNED' && !b.tawa_id);

function renderProd() {
  const el = $('prod'); if (!el || !prod) return;
  el.textContent = '';
  const head = h('div', 'prod-head'); head.append(h('h2', null, 'Production'));
  const asg = h('button', 'btn primary sm', 'Assign waiting'); asg.type = 'button'; asg.disabled = !prod.pending.length;
  asg.title = 'Put every waiting dosa into a batch';
  asg.addEventListener('click', act(async () => { await SB.login('master'); const r = await SB.api('POST', '/api/batches/auto-assign', {}); SB.toast(r.assigned ? `${r.assigned} dosas assigned` : 'Nothing could be assigned'); await loadProd(); }));
  head.append(asg); el.append(head);
  if (!prod.auto_assign) el.append(h('p', 'muted small', 'New orders are not assigned by themselves (Settings > Tawa Configuration). Press Assign waiting.'));

  // dosas that are in no batch yet (automatic assigning is off, or the menu does not know them)
  const byOrder = new Map();
  for (const v of prod.pending) for (const i of v.items) { const o = byOrder.get(i.order_id) || { order_id: i.order_id, token: i.token, kot_no: i.kot_no, lines: [], held: false }; o.lines.push(`${v.variety} ${i.remaining}`); o.held = o.held || !!i.held; byOrder.set(i.order_id, o); }
  if (byOrder.size || prod.unmapped.length) {
    const wait = h('div', 'card');
    wait.append(h('strong', null, 'Waiting for a batch'));
    for (const o of [...byOrder.values()].sort((a, b) => b.held - a.held)) {      // "customer asked later" orders stay on top
      const r = h('div', 'orow' + (o.held ? ' held' : '')), body = h('div', 'obody'); body.append(h('span', 'otext', o.lines.join(' · ')));
      if (o.held) body.append(h('span', 'chip warn', 'Customer asked later'));
      const b = h('button', 'btn sm', 'Add to batch ▸'); b.type = 'button';
      b.addEventListener('click', act(() => chooseBatch({ title: `Put ${tag(o)} in a batch`, hint: o.lines.join(' · '), exclude: null, go: async bid => { await SB.login('master'); await SB.api('POST', `/api/orders/${o.order_id}/assign`, { batch_id: bid }); SB.toast(`${tag(o)} added`); await loadProd(); } })));
      const act_ = h('div', 'oact'); act_.append(b); r.append(h('span', 'refs', tag(o)), body, act_); wait.append(r);
    }
    if (prod.unmapped.length) {
      wait.append(h('div', 'muted small', 'Not in the menu yet:'));
      const u = h('div', 'waiting');
      for (const x of prod.unmapped) {
        const b = h('button', 'chip warn', `${x.raw_name} ${x.qty}  +`); b.type = 'button'; b.title = 'Add to the menu';
        b.style.border = '0'; b.style.cursor = 'pointer'; b.style.font = 'inherit';
        b.addEventListener('click', act(async () => { if (!SB.canDo('perm:menu')) { SB.toast('Ask the admin to add this dosa to the menu'); return; } SB.addMenuItemDialog(x.raw_name, loadProd); }));
        u.append(b);
      }
      wait.append(u);
    }
    el.append(wait);
  }

  // the next order went to its own batch because it would take this one past the normal size: prepare now, put the dosas here, or wait
  for (const hn of (prod.hints || [])) {
    const key = `${hn.batch_id}:${hn.order_id}:${hn.total}`; if (dismissed.has(key)) continue;
    const c = h('div', 'card hint'), bt = prod.batches.find(x => x.id === hn.batch_id);
    c.append(h('strong', null, `${hn.number} has ${hn.total} of ${prod.limits.normal}`),
      h('p', 'muted small', `#${hn.token || hn.kot_no || hn.order_id} has ${hn.qty} dosas. ` + (hn.whole ? `Add all ${hn.qty} here (${hn.total + hn.take} of ${prod.limits.max})` : `Put ${hn.take} of them here (${hn.total + hn.take} of ${prod.limits.max}), the rest starts the next batch`) + `, or prepare ${hn.number} now as it is.`));
    const row = h('div', 'row');
    const prep = h('button', 'btn sm primary', `Prepare ${hn.number} now`); prep.type = 'button';
    prep.addEventListener('click', act(() => startBatch(bt, { skipAsk: true })));
    const fill = h('button', 'btn sm', hn.whole ? `Add ${hn.qty} here` : `Put ${hn.take} here`); fill.type = 'button';
    fill.addEventListener('click', act(async () => { await SB.login('master'); await SB.api('POST', `/api/batches/${hn.batch_id}/fill`, { order_id: hn.order_id }); await loadProd(); }));
    const skip = h('button', 'btn sm', 'Wait for the next KOT'); skip.type = 'button';
    skip.addEventListener('click', () => { dismissed.add(key); renderProd(); });
    row.append(prep, fill, skip); c.append(row); el.append(c);
  }

  for (const b of openBatches()) el.append(collectCard(b));
  if (!openBatches().length) { const c = h('div', 'card'); c.append(h('strong', null, 'Next batch'), h('p', 'muted small', 'Empty: the next orders collect here, up to ' + prod.limits.normal + ' dosas (stretching to ' + prod.limits.max + '). Then you press Start preparing and choose the tawa.')); el.append(c); }

  const live = prod.batches.filter(b => b.status !== 'CANCELLED');
  for (const t of prod.tawas.filter(t => t.active || live.some(b => b.tawa_id === t.id))) {
    const mine = live.filter(b => b.tawa_id === t.id);
    const cooking = mine.filter(b => b.status === 'STARTED' || b.status === 'CONFIRMED'), done = mine.filter(b => b.status === 'COMPLETED');
    if (!cooking.length && !done.length && !t.active) continue;
    const sec = h('div', 'card batch lane');
    const top = h('div', 'batch-top');
    top.append(h('strong', null, t.name), h('span', 'chip ' + (cooking.length ? 'ok' : 'dim'), cooking.length ? 'Cooking' : 'Free'));
    sec.append(top);
    for (const b of cooking) sec.append(cookCard(b));
    for (const b of done.slice(-1)) { const r = h('div', 'row'); r.style.marginTop = '8px'; r.append(h('span', 'muted small', `${b.number} done · ${b.total} dosas`)); const x = h('button', 'btn sm', b.last_print ? 'Reprint slip' : 'Print Production Slip'); x.type = 'button'; x.addEventListener('click', act(() => printDialog(b))); r.append(x); sec.append(r); }
    el.append(sec);
  }
}

const sumBy = b => { const g = new Map(); for (const a of b.allocations) g.set(a.variety_name, (g.get(a.variety_name) || 0) + a.qty); return g; };

// what is on the tawa right now (locked)
function cookCard(b) {
  const c = h('div', 'batch'); c.style.paddingTop = '10px'; c.style.borderTop = '1px solid rgba(255,255,255,.08)';
  const top = h('div', 'batch-top');
  const [stText, stCls] = STATUS[b.status] || [b.status, 'dim'];
  top.append(h('span', 'batch-title', b.number), h('span', 'chip ' + stCls, stText), h('span', 'muted small', b.started_at ? `started ${SB.time(b.started_at)}` : ''));
  c.append(top);
  for (const [name, q] of sumBy(b)) { const r = h('div', 'alloc'); r.append(h('span', 'q', q), h('span', null, name), h('span', 'refs', [...new Set(b.allocations.filter(a => a.variety_name === name).map(tag))].join(' '))); c.append(r); }
  if (b.status === 'STARTED' || b.status === 'CONFIRMED') {          // an order that is not wanted now leaves the batch: later (waits at the top) or cancelled (can be recalled)
    for (const o of orderLines(b.allocations)) {
      const r = h('div', 'orow');
      const later = h('button', 'btn sm', 'Later'); later.type = 'button'; later.title = 'The customer asked to wait: it goes back to Waiting, at the top';
      later.addEventListener('click', act(async () => { await SB.login('master'); await SB.api('POST', `/api/orders/${o.order_id}/later`, {}); SB.toast(`${tag(o)} taken off: customer asked later`); await loadProd(); }));
      const cx = h('button', 'btn sm danger', 'Cancel'); cx.type = 'button'; cx.title = 'The order is cancelled';
      cx.addEventListener('click', act(async () => {
        if (!await SB.confirm({ title: `Cancel ${tag(o)}?`, message: 'It leaves the board and the TV. You can bring it back from Past orders.', ok: 'Cancel order', danger: true })) return;
        await SB.login('master'); await SB.api('POST', `/api/orders/${o.order_id}/cancel`, {}); SB.toast(`${tag(o)} cancelled`); await loadProd(); }));
      const body = h('div', 'obody'); body.append(h('span', 'otext', o.lines.join(' · ')));
      const act_ = h('div', 'oact'); act_.append(later, cx);
      r.append(h('span', 'refs', tag(o)), body, act_); c.append(r);
    }
  }
  if (b.last_print) { const [t, k] = PRINT[b.last_print.status] || [b.last_print.status, 'dim']; c.append(h('span', 'chip ' + k, t + (b.last_print.count > 1 ? ` ×${b.last_print.count}` : ''))); }
  const row = h('div', 'row');
  const btn = (label, cls, fn) => { const x = h('button', 'btn sm ' + cls, label); x.type = 'button'; x.addEventListener('click', act(fn)); row.append(x); return x; };
  const step = a => async () => { await SB.login('master'); await SB.api('POST', `/api/batches/${b.id}/${a}`, {}); await loadProd(); };
  if (b.status === 'CONFIRMED') btn('Start', 'primary', step('start'));
  btn('Print Production Slip', '', () => printDialog(b));
  if (b.status === 'STARTED') btn('Complete', 'primary', step('complete'));
  if (b.status === 'CONFIRMED') btn('Cancel', 'danger', async () => { if (await SB.confirm({ title: `Cancel ${b.number}?`, message: 'The dosas go back to waiting.', ok: 'Cancel batch', danger: true })) await step('cancel')(); });
  c.append(row);
  return c;
}

// an open batch: orders fall in here by themselves; the cook can move them, print the summary, and press Start preparing (which asks for the tawa)
function collectCard(b) {
  const { normal, max } = prod.limits, total = b.total;
  const c = h('div', 'card batch');
  const top = h('div', 'batch-top');
  top.append(h('span', 'batch-title', b.number), h('span', 'chip wait', 'Not started'), h('span', 'muted small', total > normal ? `${total} of ${normal} · stretched (up to ${max})` : `${total} of ${normal}`));
  c.append(top);
  for (const [name, q] of sumBy(b)) { const r = h('div', 'alloc'); r.append(h('span', 'q', q), h('span', null, name)); c.append(r); }
  const m = h('div', 'meter' + (total > normal ? ' stretch' : total === normal ? ' full' : ''));
  const bar = h('i'); bar.style.width = Math.min(100, total / max * 100) + '%'; m.append(bar);
  if (max > normal) { const mark = h('span', 'mark'); mark.style.left = (normal / max * 100) + '%'; m.append(mark); }
  c.append(m);
  const orders = orderLines(b.allocations);
  const list = h('div', 'orders-in');
  for (const o of orders) {
    const r = h('div', 'alloc'); r.append(h('span', 'refs', tag(o)), h('span', 'muted small', o.lines.join(' · ')));
    const mv = h('button', 'btn sm', 'Move ▸'); mv.type = 'button'; mv.style.marginLeft = 'auto';
    mv.addEventListener('click', act(() => chooseBatch({ title: `Move ${tag(o)}`, hint: o.lines.join(' · '), exclude: b.id, go: async bid => { await SB.login('master'); await SB.api('POST', `/api/batches/${b.id}/move`, { order_id: o.order_id, to_batch_id: bid }); SB.toast(`${tag(o)} moved`); await loadProd(); } })));
    r.append(mv); list.append(r);
  }
  c.append(list);
  const row = h('div', 'row');
  const go = h('button', 'btn sm primary', 'Start preparing'); go.type = 'button';
  go.addEventListener('click', act(() => startBatch(b)));
  const pr = h('button', 'btn sm', 'Print summary'); pr.type = 'button'; pr.addEventListener('click', act(() => printDialog(b)));
  row.append(go, pr); c.append(row);
  return c;
}

// A question with buttons; resolves with the chosen value, or null when cancelled.
const ask = ({ title, lines, choices }) => new Promise(res => {
  let val = null;
  SB.modal({ title, onClose: () => res(val), build: body => lines.forEach(l => body.append(l.nodeType ? l : h('p', 'muted', l))),
    actions: [{ label: 'Cancel', close: true }, ...choices.map(c => ({ label: c.label, kind: c.kind, run: async () => { val = c.value; } }))] });
});
const pickTawa = (b, list) => new Promise(res => {
  let pick = null;
  const m = SB.modal({ title: `Start ${b.number}: which tawa?`, onClose: () => res(pick), build: body => {
    body.append(h('p', 'muted small', `${b.total} dosas: ` + [...sumBy(b)].map(([n, q]) => `${n} ${q}`).join(' · ')));
    const grid = h('div', 'tawa-pick');
    for (const t of list) {
      const busy = prod.batches.find(x => x.tawa_id === t.id && ['STARTED', 'CONFIRMED'].includes(x.status));
      const x = h('button', 'btn tawa-btn'); x.type = 'button';
      x.append(h('strong', null, t.name.replace(/^Tawa\s*/i, '') || t.name), h('span', 'muted small', busy ? `cooking ${busy.number}` : t.name));
      x.addEventListener('click', () => { pick = t; m.close(); });
      grid.append(x);
    }
    body.append(grid);
  }, actions: [{ label: 'Cancel', close: true }] });
});

// Start preparing. 1) If the next order did not fit under the normal size, ask: put some of it here, or prepare as it is.
// 2) The tawa: with one active tawa it starts on that one, with several the cook taps one.
// 3) If earlier orders are still cooking or not marked ready, ask "are they ready?": Yes finishes them (they turn ready on the board and the TV), No keeps them as they are.
async function startBatch(b, { skipAsk } = {}) {
  await SB.login('master');
  const hn = !skipAsk && (prod.hints || []).find(x => x.batch_id === b.id);
  if (hn) {
    const t = `#${hn.token || hn.kot_no || hn.order_id}`;
    const ch = await ask({ title: `${b.number} has ${hn.total} dosas`, lines: [`The next order ${t} has ${hn.qty} dosas.`, hn.whole ? `Add all ${hn.qty} here (${hn.total + hn.take}), or prepare ${b.number} now as it is?` : `Put ${hn.take} of them here (${hn.total + hn.take}), or prepare ${b.number} now as it is?`],
      choices: [{ label: 'Prepare now', kind: 'primary', value: 'now' }, { label: hn.whole ? `Add ${hn.qty} here` : `Put ${hn.take} here`, value: 'fill' }] });
    if (!ch) return;
    if (ch === 'fill') { await SB.api('POST', `/api/batches/${b.id}/fill`, { order_id: hn.order_id }); await loadProd(); b = prod.batches.find(x => x.id === b.id) || b; }
  }
  const active = prod.tawas.filter(t => t.active);
  if (!active.length) { SB.toast('No active tawa. The admin can add one in Settings > Tawa Configuration.'); return; }
  const tawa = active.length === 1 ? active[0] : await pickTawa(b, active);
  if (!tawa) return;
  const busy = prod.batches.find(x => x.tawa_id === tawa.id && x.status === 'STARTED');
  const prev = (prod.previous || []).filter(r => r.status === 'COMPLETED' || r.tawa_id === tawa.id), tags = [...new Map(prev.map(r => [r.order_id, r])).values()].map(r => '#' + (r.token || r.kot_no || r.order_id)).join('  ');
  let finish = !!busy;
  if (prev.length) {
    const yes = await ask({ title: 'Are the earlier orders ready?', lines: [busy ? `${tawa.name} is still cooking ${busy.number}.` : 'These were cooked earlier and are not marked ready.', h('p', null, tags), `Yes: they are marked ready now${busy ? ` and ${busy.number} is finished` : ''}, then ${b.number} starts.`],
      choices: [{ label: 'Yes, they are ready', kind: 'primary', value: 'yes' }, { label: 'No, not yet', value: 'no' }] });
    if (!yes) return;
    finish = yes === 'yes';
  }
  if (busy && !finish) { SB.toast(`${tawa.name} is still cooking ${busy.number}. Choose another tawa, or answer Yes when it is ready.`); return; }
  await SB.api('POST', `/api/batches/${b.id}/begin`, { tawa_id: tawa.id, finish_previous: finish });
  SB.toast(`${tawa.name} is cooking ${b.number}` + (finish && prev.length ? `. Earlier orders marked ready.` : ''));
  await loadProd();
}

// pick a batch for an order (Move / Add): the other open batches, or a new one. Shows how full each is.
function chooseBatch({ title, hint, exclude, go }) {
  const m = SB.modal({ title, build: body => {
    body.append(h('p', 'muted small', hint));
    const opt = (label, detail, id) => {
      const b = h('button', 'btn'); b.type = 'button'; b.style.cssText = 'display:flex;width:100%;justify-content:space-between;margin-bottom:8px';
      b.append(h('strong', null, label), h('span', 'muted', detail));
      b.addEventListener('click', async () => { b.disabled = true; try { await go(id); m.close(); } catch (e) { b.disabled = false; if (e.message !== 'cancelled') m.error(e.message); } });
      body.append(b);
    };
    for (const b of openBatches().filter(b => b.id !== exclude)) opt(b.number, `${b.total} of ${prod.limits.normal} (up to ${prod.limits.max})`, b.id);
    opt('New batch', 'starts empty', null);
  }, actions: [{ label: 'Cancel', close: true }] });
}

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
