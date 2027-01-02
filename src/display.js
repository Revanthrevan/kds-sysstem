// Customer display: settings and the waiting-time estimate (ETA).
// The estimate uses exactly the times the admin set, and what is on the tawas right now. Nothing is learned or guessed.
const { all, getSetting, setSetting, bad } = require('./db');
const { audit } = require('./audit');
const { allowedTawas } = require('./orders');

const DEFAULTS = {
  messages: ['Please keep your token number ready', 'Your number turns green when your order is ready', 'Thank you for waiting'],
  banner_seconds: 8,
  columns: 5,               // numbers per row on the TV
  rows: 4,                  // rows visible at once; more orders scroll slowly
  scroll_row_seconds: 6,    // seconds the slow scroll takes per row
  scroll_pause_seconds: 3,  // rest at the top and at the bottom
  auto_dispatch_minutes: 3, // a ready order is dispatched by itself after this long (0 = never)
  auto_clear_minutes: 0,    // an order nobody finished on the board leaves it by itself after this long (0 = never)
  wave_minutes: 4,          // how long a dosa takes, from the moment it is put on the tawa
  handover_minutes: 1,      // packing and handing over, after the last dosa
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

const MIN = 60000;

// When is each order ready? Every tawa has places (its normal number of dosas). A dosa on a tawa is ready one cooking time after it was put there.
// A dosa not on a tawa yet takes the first place that gets free on a tawa that may make it, in the order the KOTs came, and then cooks just as long.
function compute(db, now = Date.now()) {
  const cfg = config(db), cook = cfg.wave_minutes * MIN, handover = cfg.handover_minutes * MIN;
  const tawas = all(db, 'SELECT id, capacity, active FROM tawas'), places = new Map(tawas.map(t => [t.id, new Array(t.capacity).fill(now)]));
  let active = tawas.filter(t => t.active).map(t => t.id);
  if (!active.length) { active = [0]; places.set(0, new Array(12).fill(now)); }
  // one dosa on the first free place of these tawas; returns when it is ready
  const cookOne = ids => {
    let best = null, at = 0;
    for (const id of ids) places.get(id).forEach((free, n) => { if (!best || free < best[at]) { best = places.get(id); at = n; } });
    return best[at] += cook;
  };

  const open = all(db, `SELECT id, token, kot_no, received_at, held FROM orders o WHERE status = 'open' AND EXISTS (SELECT 1 FROM order_items WHERE order_id = o.id) ORDER BY received_at, id`);
  const items = new Map(open.map(o => [o.id, []]));
  for (const i of all(db, `SELECT oi.order_id, oi.qty, oi.ready, oi.tawa_id, oi.tawa_at, m.production, m.tawa_ids FROM order_items oi JOIN orders o ON o.id = oi.order_id
    LEFT JOIN menu_items m ON m.id = oi.menu_item_id WHERE o.status = 'open' ORDER BY oi.id`)) items.get(i.order_id).push(i);
  const isDosa = i => i.production !== 0;                         // a dosa the menu does not know yet counts too

  // what is cooking takes its places first
  for (const o of open) for (const i of items.get(o.id)) {
    if (i.ready || !i.tawa_id || !places.has(i.tawa_id)) continue;
    i.end = (i.tawa_at || now) + cook;
    const p = places.get(i.tawa_id); p.sort((a, b) => a - b);
    for (let n = 0; n < Math.min(i.qty, p.length); n++) p[n] = Math.max(p[n], i.end);
  }

  const out = []; let before = 0;
  for (const o of open) {
    const row = { id: o.id, label: String(o.token || o.kot_no || o.id), received_at: o.received_at }, mine = items.get(o.id), todo = mine.filter(i => !i.ready);
    // "customer asked later": the number stays on the TV, dimmed, with no countdown, and it takes no place
    if (o.held) { out.push({ ...row, state: 'later' }); continue; }
    if (!todo.length) { out.push({ ...row, state: 'ready' }); continue; }
    let end = 0, dosas = 0, queued = false;
    for (const i of todo.filter(isDosa)) {
      dosas += i.qty;
      if (i.end) { end = Math.max(end, i.end); continue; }
      queued = true;
      const ids = allowedTawas(active, i.tawa_ids); for (let n = 0; n < i.qty; n++) end = Math.max(end, cookOne(ids));
    }
    // never in the past: an order that takes longer than planned says "almost ready"
    out.push({ ...row, state: 'preparing', eta: Math.round(Math.max(end + handover, now + MIN / 2)), ahead: queued ? before : 0, dosas });
    before += dosas;
  }
  // what a customer who orders two dosas right now would wait, on the busiest tawa; shown on the TV so people know before they join the queue
  const next = Math.max(...active.map(id => { cookOne([id]); return cookOne([id]); })) + handover;
  return { now, wait_minutes: Math.max(1, Math.round((next - now) / MIN)), orders: out.sort((a, b) => a.id - b.id) };
}

module.exports = { config, saveConfig, compute, DEFAULTS };
