// Customer display: settings and the waiting-time estimate (ETA).
// The estimate is learned from the orders the kitchen really finished, so it follows the kitchen's pace.
const { all, getSetting, setSetting, bad } = require('./db');
const { audit } = require('./audit');

const DEFAULTS = {
  messages: ['Please keep your token number ready', 'Your number turns green when your order is ready', 'Thank you for waiting'],
  banner_seconds: 8,
  columns: 5,               // numbers per row on the TV
  rows: 4,                  // rows visible at once; more orders scroll slowly
  scroll_row_seconds: 6,    // seconds the slow scroll takes per row
  scroll_pause_seconds: 3,  // rest at the top and at the bottom
  auto_dispatch_minutes: 3, // a ready order is dispatched by itself after this long (0 = never)
  auto_clear_minutes: 0,    // an order nobody finished on the board leaves it by itself after this long (0 = never)
  wave_minutes: 4,          // starting guess for one round of dosas, until the kitchen has history
  handover_minutes: 1,      // starting guess for packing and handing over
  show_wait: true,          // header chip: how long a new order would wait right now
  voice: { enabled: true, on_ready: false, rate: 0.8, gender: 'female', lang: 'en-IN', repeat: 2, template: 'Token number {n} is ready. Please collect your order.', template_many: 'Token numbers {n} are ready. Please collect your orders.' },   // on_ready: also call a number by itself when the order turns ready (off: only the Announce button speaks); rate: 0.5 slow to 1.2 fast
};

function config(db) {
  const c = getSetting(db, 'display', {});
  return { ...DEFAULTS, ...c, voice: { ...DEFAULTS.voice, ...(c.voice || {}) } };
}

function saveConfig(db, actor, body) {
  const cur = config(db), out = { ...cur };
  if (body.messages !== undefined) {
    if (!Array.isArray(body.messages)) throw bad('Messages must be a list');
    const m = body.messages.map(x => String(x).trim()).filter(Boolean);
    if (m.length > 10) throw bad('Up to 10 messages');
    if (m.some(x => x.length > 140)) throw bad('Each message can be up to 140 characters');
    out.messages = m;
  }
  const num = (k, lo, hi, label) => { if (body[k] === undefined) return; const n = Number(body[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${label} must be between ${lo} and ${hi}`); out[k] = n; };
  num('banner_seconds', 3, 60, 'Seconds per message'); num('auto_dispatch_minutes', 0, 15, 'Auto-dispatch minutes');
  if (body.auto_clear_minutes !== undefined) { if (![0, 60, 120, 180, 360].includes(body.auto_clear_minutes)) throw bad('Choose when unfinished orders are cleared'); out.auto_clear_minutes = body.auto_clear_minutes; }
  num('wave_minutes', 1, 30, 'Minutes per round of dosas'); num('columns', 2, 8, 'Numbers per row'); num('rows', 1, 8, 'Rows'); num('scroll_row_seconds', 2, 30, 'Seconds per row'); num('scroll_pause_seconds', 1, 20, 'Pause seconds'); num('handover_minutes', 0, 10, 'Handover minutes');
  if (body.show_wait !== undefined) out.show_wait = body.show_wait !== false;
  if (body.voice) {
    const v = { ...cur.voice, ...body.voice };
    if (!['female', 'male'].includes(v.gender)) throw bad('Voice must be female or male');
    v.repeat = Math.round(Number(v.repeat));
    if (!(v.repeat >= 1 && v.repeat <= 3)) throw bad('Repeat must be 1 to 3');
    v.template = String(v.template || '').trim().slice(0, 140);
    if (!v.template.includes('{n}')) throw bad('The announcement must contain {n} where the token number goes');
    v.template_many = String(v.template_many || DEFAULTS.voice.template_many).trim().slice(0, 140);
    if (!v.template_many.includes('{n}')) throw bad('The announcement for several numbers must contain {n} where the numbers go');
    v.rate = Math.round(Number(v.rate) * 20) / 20;
    if (!(v.rate >= 0.5 && v.rate <= 1.2)) throw bad('Voice speed must be between 0.5 (slow) and 1.2 (fast)');
    v.lang = String(v.lang || 'en-IN').slice(0, 12); v.enabled = v.enabled !== false; v.on_ready = v.on_ready === true;
    out.voice = v;
  }
  setSetting(db, 'display', out);
  audit(db, actor, 'display_update', 'settings', 'display', { messages: out.messages.length, voice: out.voice.enabled });
  return out;
}

const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const MIN = 60000;

// dosas an order still needs cooked (items that are not on the production list do not count; unknown items are assumed to be dosas)
const DOSA_SQL = `COALESCE(SUM(CASE WHEN m.production = 0 THEN 0 ELSE oi.qty END), 0)`;

function compute(db, now = Date.now()) {
  const cfg = config(db);
  const cap = Math.max(1, all(db, 'SELECT capacity FROM tawas WHERE active = 1').reduce((s, t) => s + t.capacity, 0));
  const waves = n => Math.max(1, Math.ceil(n / cap));

  // what the kitchen really did in the last 3 hours: minutes per round, including packing and handover
  // the end of the work is when the last switch went on (ready_at), not when the order was handed over
  const hist = all(db, `SELECT o.received_at, COALESCE(o.ready_at, o.done_at) AS done_at, ${DOSA_SQL} AS dosas FROM orders o JOIN order_items oi ON oi.order_id = o.id
    LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE o.status = 'done' AND o.done_at IS NOT NULL AND o.done_at > ? GROUP BY o.id ORDER BY COALESCE(o.ready_at, o.done_at)`, now - 3 * 60 * MIN);
  const samples = []; let prevDone = 0;
  for (const h of hist) {
    const start = Math.max(h.received_at, prevDone); prevDone = h.done_at;
    if (h.done_at <= start) continue;
    samples.push((h.done_at - start) / MIN / waves(Math.max(1, h.dosas)));
  }
  const recent = samples.slice(-15).map(x => Math.min(15, Math.max(1.5, x)));
  const w = Math.min(1, recent.length / 10);                      // trust history more as it grows
  const perWave = recent.length >= 3 ? w * median(recent) + (1 - w) * cfg.wave_minutes : cfg.wave_minutes;
  const extra = cfg.handover_minutes * (1 - (recent.length >= 3 ? w : 0));
  const lastDone = hist.length ? hist[hist.length - 1].done_at : 0;

  const open = all(db, `SELECT o.id, o.token, o.kot_no, o.received_at, o.held,
      ${DOSA_SQL.replace('oi.qty', '(CASE WHEN oi.ready = 0 THEN oi.qty ELSE 0 END)')} AS dosas, COUNT(oi.id) AS items, SUM(oi.ready) AS ready_items
    FROM orders o JOIN order_items oi ON oi.order_id = o.id LEFT JOIN menu_items m ON m.id = oi.menu_item_id
    WHERE o.status = 'open' GROUP BY o.id ORDER BY o.received_at, o.id`);
  const label = o => String(o.token || o.kot_no || o.id);
  const out = [];
  // "customer asked later": the number stays on the TV, dimmed, with no countdown, and it does not push the other orders' times back
  const waiting = open.filter(o => !o.held && o.items > 0 && o.ready_items < o.items);
  const start = waiting.length ? Math.max(waiting[0].received_at, lastDone) : now;
  let cum = 0;
  for (const o of open) {
    if (o.held) { out.push({ id: o.id, label: label(o), state: 'later', received_at: o.received_at }); continue; }
    if (o.items > 0 && o.ready_items >= o.items) { out.push({ id: o.id, label: label(o), state: 'ready', received_at: o.received_at }); continue; }
    const own = Math.max(1, o.dosas), ahead = cum; cum += own;
    let eta = start + (waves(cum) * perWave + extra) * MIN;
    eta = Math.max(eta, o.received_at + 1.5 * MIN, now + Math.max(0.5, perWave * 0.2) * MIN);   // never in the past: a late order simply gets a later estimate
    out.push({ id: o.id, label: label(o), state: 'preparing', received_at: o.received_at, eta: Math.round(eta), ahead, dosas: own });
  }
  // what a customer who orders right now (about two dosas) would wait; shown on the TV so people know before they join the queue
  const newEta = Math.max(start + (waves(cum + 2) * perWave + extra) * MIN, now + 1.5 * MIN);
  return { now, wait_minutes: Math.max(2, Math.round((newEta - now) / MIN)), capacity: cap, per_wave_minutes: Math.round(perWave * 100) / 100, samples: recent.length, orders: out.sort((a, b) => a.id - b.id) };
}

module.exports = { config, saveConfig, compute, DEFAULTS };
