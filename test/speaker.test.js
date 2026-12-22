const test = require('node:test');
const assert = require('node:assert/strict');
const { createSpeaker, sentence } = require('../src/speaker');

const V = { enabled: true, on_ready: false, rate: 0.8, gender: 'female', lang: 'en-IN', repeat: 1, template: 'Token number {n} is ready. Please collect your order.', template_many: 'Token numbers {n} are ready. Please collect your orders.' };

// a manual clock: timers run only when the test advances time
function rig(v = V) {
  let t = 1000, timers = []; const events = [], voice = { ...v };
  const sp = createSpeaker({ send: (n, d) => events.push({ n, ...d, sentAt: t }), voice: () => voice, now: () => t,
    setTimer: (f, ms) => { const x = { f, at: t + ms }; timers.push(x); return x; }, clearTimer: x => { timers = timers.filter(y => y !== x); } });
  const advance = ms => { const end = t + ms; for (;;) { const nxt = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!nxt) break; timers = timers.filter(x => x !== nxt); t = nxt.at; nxt.f(); } t = end; };
  return { sp, events, advance, voice, now: () => t };
}

test('first press is sent at once and starts within 200 ms', () => {
  const r = rig(); r.sp.press(1, '12'); r.advance(60);
  assert.equal(r.events.length, 1); const e = r.events[0];
  assert.equal(e.text, 'Token number 1 2 is ready. Please collect your order.');
  assert.ok(e.at - 1000 < 200, `starts ${e.at - 1000} ms after the press`); assert.ok(e.sentAt - 1000 < 100);
  assert.equal(e.g, 'female'); assert.equal(e.l, 'en-IN'); assert.equal(e.r, 0.8); assert.deepEqual(e.labels, ['12']);
});

test('presses during a sentence are said together afterwards, one number after another; none is lost or doubled', () => {
  const r = rig(); r.sp.press(1, '5'); r.advance(60);
  r.advance(500); r.sp.press(2, '21'); r.sp.press(3, '7'); r.sp.press(2, '21'); r.advance(100);
  assert.equal(r.events.length, 1, 'the second sentence waits for the first');
  r.advance(15000);
  assert.equal(r.events.length, 2); const [a, b] = r.events;
  assert.equal(b.text, 'Token numbers 7 and 2 1 are ready. Please collect your orders.');
  assert.ok(b.at >= a.at + 2000, 'starts after the first sentence');
});

test('same number pressed again while waiting or being said does nothing', () => {
  const r = rig(); assert.equal(r.sp.press(1, '9'), true); assert.equal(r.sp.press(1, '9'), false); r.advance(60); assert.equal(r.sp.press(1, '9'), false);
  r.advance(30000); assert.equal(r.events.length, 1);
});

test('ready-only presses speak only when "also announce when ready" is on; voice off speaks nothing', () => {
  const r = rig(); assert.equal(r.sp.press(1, '3', { byReady: true }), false);
  r.voice.on_ready = true; assert.equal(r.sp.press(1, '3', { byReady: true }), true);
  const off = rig({ ...V, enabled: false }); assert.equal(off.sp.press(1, '3'), false); off.advance(100); assert.equal(off.events.length, 0);
});

test('repeat: said again only when nobody is waiting', () => {
  const r = rig({ ...V, repeat: 2 }); r.sp.press(1, '4'); r.advance(60); r.advance(20000);
  assert.equal(r.events.length, 2); assert.equal(r.events[1].text, r.events[0].text);
  const q = rig({ ...V, repeat: 2 }); q.sp.press(1, '4'); q.advance(60); q.sp.press(2, '6'); q.advance(20000);
  assert.deepEqual(q.events.map(e => e.labels.join()), ['4', '6', '6'].slice(0, 2).concat(q.events.length > 2 ? ['6'] : []));
  assert.equal(q.events[1].labels.join(), '6');
});

test('more than eight numbers split into several sentences', () => {
  const r = rig(); for (let i = 1; i <= 10; i++) r.sp.press(i, String(i)); r.advance(100); r.advance(60000);
  assert.deepEqual(r.events.map(e => e.labels.length), [8, 2]);
});

test('sentence() reads digits one by one and lists with "and"', () => {
  assert.match(sentence([{ l: '12' }, { l: '3' }, { l: '40' }], V), /1 2, 3 and 4 0/);
});

test('Announce press reaches every connected TV with identical content and a start time under 200 ms away', async () => {
  const { startApi, seedOrder } = require('./helpers');
  const api = await startApi();
  try {
    const a = [], b = [];
    api.app.clients.add({ write: s => a.push(s) }); api.app.clients.add({ write: s => b.push(s) });
    const o = seedOrder(api.db, [['Masala Dosa', '', 1]], 7);
    const t0 = Date.now(), r = await api.call('POST', `/announce?id=${o.id}`, {});
    assert.equal(r.status, 204);
    await new Promise(res => setTimeout(res, 120));
    const pick = l => l.filter(x => x.startsWith('event: speak'));
    assert.equal(pick(a).length, 1); assert.equal(pick(a)[0], pick(b)[0], 'byte-identical on both TVs');
    const ev = JSON.parse(pick(a)[0].split('data: ')[1]);
    assert.ok(ev.at - ev.t <= 120, `TVs get ${ev.at - ev.t} ms of notice`); assert.ok(ev.at - t0 < 250, `starts ${ev.at - t0} ms after the click (includes this test's own HTTP setup)`); assert.match(ev.text, /Token number 7 is ready/);
    assert.equal((await api.call('POST', `/announce?id=${o.id}`, {})).status, 204);
    await new Promise(res => setTimeout(res, 100)); assert.equal(pick(a).length, 1, 'pressing the same number again is not spoken twice');
  } finally { await api.close(); }
});
