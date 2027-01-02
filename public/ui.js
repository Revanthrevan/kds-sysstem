/* Shared helpers: animation engine, DOM helper, modals, toasts, API + PIN login. */
const SB = window.SB = {};
const $ = id => document.getElementById(id);
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
SB.h = h;
SB.esc = s => String(s == null ? '' : s);

/* ---------- spring engine (no libraries: this screen runs offline on the LAN) ---------- */
// Each element has x, y, scale, opacity channels. A channel always moves from its CURRENT
// value and velocity toward a new target, so any motion can be interrupted and redirected.
const springs = new Map(), running = new Set();
let raf = 0, last = 0;
const ch = v => ({ p: v, v: 0, t: v });
function st(el) {
  let s = springs.get(el);
  if (!s) { s = { x: ch(0), y: ch(0), sc: ch(1), op: ch(1), r: .4, d: 1, done: null }; springs.set(el, s); }
  return s;
}
function apply(el, s) {
  el.style.transform = (s.x.p || s.y.p || s.sc.p !== 1) ? `translate3d(${s.x.p}px,${s.y.p}px,0) scale(${s.sc.p})` : '';
  el.style.opacity = s.op.p >= .999 ? '' : String(Math.max(0, s.op.p));
}
function go(el, target, cfg = {}, done = null) {
  const s = st(el);
  for (const k in target) s[k].t = target[k];
  s.r = cfg.r || .4; s.d = cfg.d ?? 1; s.done = done;     // response (s), damping ratio (1 = no bounce)
  running.add(el);
  if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
}
function tick(now) {
  const dt = Math.min((now - last) / 1000 || .016, .05); last = now;
  const n = Math.ceil(dt / .004), h = dt / n;
  for (const el of [...running]) {
    const s = springs.get(el);
    if (!s) { running.delete(el); continue; }
    const w = 2 * Math.PI / s.r;
    let settled = true;
    for (const k of ['x', 'y', 'sc', 'op']) {
      const c = s[k];
      for (let i = 0; i < n; i++) { c.v += (-w * w * (c.p - c.t) - 2 * s.d * w * c.v) * h; c.p += c.v * h; }
      if (Math.abs(c.p - c.t) > .002 || Math.abs(c.v) > .01) settled = false;
    }
    if (settled) for (const k of ['x', 'y', 'sc', 'op']) { s[k].p = s[k].t; s[k].v = 0; }
    apply(el, s);
    if (settled) { running.delete(el); const d = s.done; s.done = null; if (d) d(); }
  }
  raf = running.size ? requestAnimationFrame(tick) : 0;
}

// Layout changes (add/remove): neighbours keep their on-screen position, then spring to the new slot.
function reflow(container, mutate) {
  const before = new Map();
  for (const el of container.children) if (!el.classList.contains('ghost')) before.set(el, [el.offsetLeft, el.offsetTop]);
  mutate();
  if (reduce.matches) return;
  for (const [el, [x, y]] of before) {
    if (!el.isConnected || el.classList.contains('ghost')) continue;
    const dx = x - el.offsetLeft, dy = y - el.offsetTop;
    if (!dx && !dy || Math.abs(dy) > innerHeight || Math.abs(dx) > innerWidth) continue;      // from far outside the screen there is nothing to follow with the eyes
    const s = st(el); s.x.p += dx; s.y.p += dy;
    go(el, { x: 0, y: 0 }, { r: .45, d: 1 });
  }
}
function enter(el) {
  if (reduce.matches) {
    el.style.opacity = '0';
    requestAnimationFrame(() => { el.style.transition = 'opacity .15s'; el.style.opacity = ''; });
    return;
  }
  const s = st(el); s.sc.p = .92; s.op.p = 0; s.y.p = 14; apply(el, s);
  go(el, { sc: 1, op: 1, y: 0 }, { r: .4, d: 1 });
}
// leave(): take the element out of the flow right away (neighbours close the gap), then fade it out in place
function leave(el) {
  const l = el.offsetLeft, t = el.offsetTop, w = el.offsetWidth;
  el.classList.add('ghost');
  Object.assign(el.style, { position: 'absolute', left: l + 'px', top: t + 'px', width: w + 'px', pointerEvents: 'none' });
}
function fadeOut(el) {
  const gone = () => { springs.delete(el); running.delete(el); el.remove(); };
  if (reduce.matches) { el.style.transition = 'opacity .15s'; el.style.opacity = '0'; setTimeout(gone, 170); return; }
  go(el, { sc: .94, op: 0 }, { r: .3, d: 1 }, gone);
}


/* ---------- toasts ---------- */
// Many actions at once (marking a whole rush ready) must never bury the screen: at most 3 toasts show, quick ones merge into one
// "N orders dispatched · Undo last", and plain messages with the same text replace each other.
const toasts = $('toasts');
const MAX_TOASTS = 3;
function trim() {
  const live = [...toasts.children].filter(t => !t.classList.contains('ghost'));
  for (const t of live.slice(0, Math.max(0, live.length - MAX_TOASTS))) { if (t._onDrop) t._onDrop(); closeToast(t); }
}
function showToast(text, onUndo, opts = {}) {
  if (!onUndo) { const same = [...toasts.children].find(t => t._text === text && !t.classList.contains('ghost')); if (same) closeToast(same); }
  const el = h('div', 'toast'); el._text = text;
  el.append(h('span', null, text));
  if (onUndo) {
    const b = h('button', 'undo', opts.label || 'Undo'); b.type = 'button';
    b.addEventListener('click', onUndo);
    el.append(b);
  } else setTimeout(() => closeToast(el), opts.ms || 5000);
  el.append(h('div', 't'));
  reflow(toasts, () => toasts.append(el));
  enter(el); trim();
  return el;
}
function closeToast(el) { if (!el.isConnected || el.classList.contains('ghost')) return; reflow(toasts, () => leave(el)); fadeOut(el); }
// a group toast for repeated actions: add(key, id, textFor, undo) every time one happens; the text shows the running count and Undo takes back the latest
// release(key, id) when an action is final (its undo window ended); the toast closes with the last one
SB.groupToast = (key, id, textFor, onUndo) => {
  const g = SB._groups || (SB._groups = new Map());
  let e = g.get(key);
  if (!e || !e.el || !e.el.isConnected || e.el.classList.contains('ghost')) { e = { items: new Map(), el: null }; g.set(key, e); }
  e.items.set(id, onUndo);
  const paint = () => { const t = textFor(e.items.size); e.el._text = t; e.el.firstChild.textContent = t; };
  if (e.el && e.el.isConnected) { paint(); const t = e.el.querySelector('.t'); if (t) { t.style.animation = 'none'; void t.offsetWidth; t.style.animation = ''; } }
  else {
    e.el = showToast(textFor(e.items.size), () => { const last = [...e.items.keys()].pop(), u = e.items.get(last); e.items.delete(last); if (u) u(); if (!e.items.size) closeToast(e.el); else paint(); }, { label: e.items.size > 1 ? 'Undo last' : 'Undo' });
  }
  return e.el;
};
SB.groupRelease = (key, id) => {
  const e = SB._groups && SB._groups.get(key); if (!e) return;
  e.items.delete(id);
  if (!e.items.size) closeToast(e.el);
  else { const b = e.el.querySelector('.undo'); if (b) b.textContent = e.items.size > 1 ? 'Undo last' : 'Undo'; }
};
SB.toast = (t, o) => showToast(t, null, o);
SB.showToast = showToast; SB.closeToast = closeToast;
SB.reflow = reflow; SB.enter = enter; SB.leave = leave; SB.fadeOut = fadeOut; SB.go = go; SB.reduce = reduce;

/* ---------- modal ---------- */
SB.modal = function ({ title, wide, build, actions = [], onClose, sticky }) {   // sticky: a tap outside does not close it (the admin PIN box)
  const scrim = h('div', 'scrim'), box = h('div', 'modal' + (wide ? ' wide' : ''));
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
  if (title) box.append(h('h3', null, title));
  const body = h('div'); box.append(body);
  const err = h('div', 'err'); err.setAttribute('role', 'alert'); box.append(err);
  const bar = h('div', 'actions'); box.append(bar);
  scrim.append(box); document.body.append(scrim);
  const prev = document.activeElement;
  const api = { body, error: m => { err.textContent = m || ''; }, close: () => {
    scrim.classList.remove('show'); document.removeEventListener('keydown', key);
    setTimeout(() => { scrim.remove(); if (prev && prev.focus) prev.focus(); }, reduce.matches ? 0 : 200);
    if (onClose) onClose();
  }, buttons: {} };
  const key = e => { if (e.key === 'Escape') api.close(); };
  document.addEventListener('keydown', key);
  scrim.addEventListener('mousedown', e => { if (e.target === scrim && !sticky) api.close(); });
  for (const a of actions) {
    const b = h('button', 'btn ' + (a.kind || ''), a.label); b.type = 'button';
    b.addEventListener('click', async () => {
      if (a.close) return api.close();
      b.disabled = true; api.error('');
      try { const r = await a.run(api); if (r !== false) api.close(); } catch (e) { api.error(e.message); }
      b.disabled = false;
    });
    api.buttons[a.id || a.label] = b; bar.append(b);
  }
  if (build) build(body, api);
  requestAnimationFrame(() => { scrim.classList.add('show'); const f = box.querySelector('input,select,textarea'); if (f) f.focus(); });
  return api;
};
SB.confirm = ({ title, message, ok = 'OK', danger }) => new Promise(res => {
  let answered = false;
  SB.modal({ title, build: b => b.append(h('p', 'muted', message)), onClose: () => { if (!answered) res(false); },
    actions: [{ label: 'Cancel', close: true }, { label: ok, kind: danger ? 'danger' : 'primary', run: () => { answered = true; res(true); } }] });
});

/* ---------- API + login ---------- */
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
// The kitchen screens have no login. Only the admin has a PIN, and that access lives in memory.
SB.BUILD = 16;   // must match the program on the kitchen PC (see /api/state)
SB.user = { name: 'Employee', role: 'master' }; SB.token = null;
store.set('sb_token', null); store.set('sb_user', null);   // forget the old employee login of earlier versions
SB.adminToken = null; SB.adminUser = null;               // admin access lives in memory only: closing Settings, locking or a reload ends it
SB.perms = { menu: false, tawas: false, tv: true };
const listeners = new Set();
SB.onAuth = f => listeners.add(f);
SB.endAdmin = () => { if (!SB.adminToken) return; const t = SB.adminToken; SB.adminToken = null; SB.adminUser = null; fetch('/api/logout', { method: 'POST', headers: { authorization: 'Bearer ' + t } }).catch(() => {}); listeners.forEach(f => f()); };
SB.api = async (method, url, body) => {
  let r; const tok = SB.adminToken;
  try {
    r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) { throw new Error('Cannot reach the kitchen PC. Check the Wi-Fi.'); }
  let j = null; try { j = await r.json(); } catch (e) {}
  if (r.status === 401 && tok) { SB.adminToken = null; SB.adminUser = null; listeners.forEach(f => f()); }   // the admin session ended (PIN changed or the program restarted)
  if (r.status === 401 && !tok && j && /^Please log in/.test(j.error || '')) j = { error: 'The program on the kitchen PC is older than this page. Close its black window and double-click start.bat again.' };
  if (!r.ok) { const e = new Error((j && j.error) || `Error ${r.status}`); e.status = r.status; e.data = j; throw e; }
  return j;
};
// role: 'admin' (only while elevated), 'master' (the kitchen: always), 'perm:menu' / 'perm:tawas' / 'perm:tv' (admin, or the kitchen when the admin allowed it)
SB.canDo = role => {
  if (role === 'admin') return !!SB.adminUser;
  if (SB.adminUser || role === 'master') return true;
  return String(role).startsWith('perm:') ? !!SB.perms[role.slice(5)] : true;
};

// the admin PIN box. It stays until Cancel or a correct PIN: extra taps on the corner or outside it do not close it
let pinOpen = false;
SB.login = role => new Promise((resolve, reject) => {
  if (SB.canDo(role)) return resolve(SB.user);
  if (role !== 'admin') return reject(new Error('Contact Admin'));
  if (pinOpen) return reject(new Error('cancelled'));
  pinOpen = true; let done = false;
  SB.modal({ title: 'Admin PIN', sticky: true, onClose: () => { pinOpen = false; if (!done) reject(new Error('cancelled')); },
    build: (b, api) => {
      const pin = h('input', 'in pin'); pin.type = 'password'; pin.inputMode = 'numeric'; pin.maxLength = 8; pin.autocomplete = 'off'; pin.placeholder = 'PIN';
      pin.addEventListener('keydown', e => { if (e.key === 'Enter') api.buttons['Log in'].click(); });
      api.pin = () => pin.value; b.append(h('div', 'form')); b.firstChild.append(pin);
      setTimeout(() => pin.focus(), 50);
    },
    actions: [{ label: 'Cancel', close: true }, { label: 'Log in', kind: 'primary', run: async api => { const r = await SB.api('POST', '/api/login', { name: 'Admin', pin: api.pin() }); done = true; SB.adminToken = r.token; SB.adminUser = r.user; listeners.forEach(f => f()); resolve(r.user); } }] });
});
SB.isPinOpen = () => pinOpen;

/* ---------- screen theme: Dark, Light or Auto (follows the device). Kept per screen. ---------- */
SB.theme = (() => {
  const KEY = 'sb_theme', mq = window.matchMedia ? matchMedia('(prefers-color-scheme: light)') : null;
  const get = () => { const v = store.get(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; };
  const apply = () => { const m = get(), eff = m === 'auto' ? (mq && mq.matches ? 'light' : 'dark') : m;
    document.documentElement.dataset.theme = eff; document.documentElement.style.colorScheme = eff;
    const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = eff === 'light' ? '#f2f2f7' : '#101827'; };
  if (mq) (mq.addEventListener ? mq.addEventListener('change', apply) : mq.addListener && mq.addListener(apply));
  apply();
  return { get, apply, set: m => { store.set(KEY, m === 'auto' ? null : m); apply(); } };
})();

SB.time = t => { const d = new Date(t); const p = n => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
SB.uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
