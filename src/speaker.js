// Decides WHAT is spoken on the TVs and WHEN, once, on the kitchen PC, so every TV plays the same sentence at the same moment.
// The first press is sent right away (about 150 ms ahead). Presses that arrive while a sentence is still being said wait and
// are said together in the next sentence, one number after another. Each event carries the exact text, voice settings and the
// server time to start at; the TVs only schedule it (their clocks are aligned with the server's).
const spell = l => String(l).split('').join(' ');                       // "12" is read digit by digit: clearer on a noisy floor
const byNum = (x, y) => String(x.l).localeCompare(String(y.l), undefined, { numeric: true });

function sentence(items, v) {
  const list = items.map(x => spell(x.l)), n = list.length === 1 ? list[0] : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
  return (list.length === 1 ? v.template : (v.template_many || v.template)).replace('{n}', n);
}
const rateOf = v => Math.min(1.2, Math.max(0.5, Number(v.rate) || 0.8));
// how long a sentence takes to say (a guess: only used to decide when the next one may start)
const estimateMs = (text, rate) => Math.round(700 + text.length * 70 / rate);

function createSpeaker({ send, voice, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, lead = 100, gather = 20, max = 8, gap = 400 }) {
  let seq = 0, pending = [], timer = null, freeAt = 0, active = new Set(), rep = null;

  function emit(items, text, v, at) {
    const ms = estimateMs(text, rateOf(v));
    send('speak', { seq: ++seq, at, t: now(), text, g: v.gender || 'female', l: v.lang || 'en-IN', r: rateOf(v), labels: items.map(x => x.l) });
    freeAt = at + ms + gap;
    return ms;
  }
  function flush() {
    timer = null;
    const v = voice(); if (!v.enabled) { pending = []; rep = null; return; }
    if (pending.length) {
      const items = pending.splice(0, max).sort(byNum), text = sentence(items, v);
      const at = Math.max(now() + lead, freeAt);
      emit(items, text, v, at);
      active = new Set(items.map(x => x.id)); rep = (v.repeat | 0) > 1 ? { items, text, left: (v.repeat | 0) - 1 } : null;
    } else if (rep) {                                                      // said again, but only if nobody else is waiting
      const r = rep; rep = r.left > 1 ? { ...r, left: r.left - 1 } : null;
      emit(r.items, r.text, v, Math.max(now() + lead, freeAt + 1600));
    }
    plan();
  }
  function plan() {
    if (timer) return;
    if (!pending.length && !rep) { return; }
    const t = now();
    const when = pending.length ? (freeAt > t + lead ? freeAt - lead : t + gather) : Math.max(t, freeAt + 1600 - lead);
    timer = setTimer(flush, Math.max(0, when - t));
  }
  return {
    // returns false when nothing will be spoken (voice off, or this number is already waiting / being said)
    press(id, label, { byReady = false } = {}) {
      const v = voice(); if (!v.enabled || (byReady && !v.on_ready)) return false;
      if (pending.some(x => x.id === id) || (active.has(id) && now() < freeAt)) return false;
      pending.push({ l: String(label), id }); rep = null;
      plan(); return true;
    },
    stop() { clearTimer(timer); timer = null; pending = []; rep = null; },
    _state: () => ({ pending: pending.length, freeAt, seq }),
  };
}
module.exports = { createSpeaker, sentence, estimateMs };
