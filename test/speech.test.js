const test = require('node:test');
const assert = require('node:assert/strict');
const { startApi } = require('./helpers');

const raw = (api, q) => fetch(api.base + '/api/speech?' + q);

test('TV voice: sentence is made once, remembered, and bad requests are refused', async () => {
  let made = 0; const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(200, 1)]);
  const api = await startApi({ speechEngine: async a => { made++; assert.equal(a.gender, 'female'); assert.equal(a.lang, 'en-IN'); return wav; } });
  try {
    assert.equal((await api.call('GET', '/api/display')).body.server_voice, true);
    const url = api.base;
    assert.ok(url, 'helper must expose base url');
    const q = 'text=' + encodeURIComponent('Token 1 2 is ready. Please collect your order.');
    const a = await fetch(url + '/api/speech?' + q), b = await fetch(url + '/api/speech?' + q);
    assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/wav');
    assert.equal(Buffer.from(await a.arrayBuffer()).length, wav.length); await b.arrayBuffer();
    assert.equal(made, 1);
    assert.equal((await fetch(url + '/api/speech?text=' + encodeURIComponent('x'.repeat(400)))).status, 400);
    assert.equal((await fetch(url + '/api/speech')).status, 400);
  } finally { await api.close(); }
});

test('TV voice: reports not available when the PC has no voice engine', async () => {
  const api = await startApi({ speechEngine: null });
  try {
    assert.equal((await api.call('GET', '/api/display')).body.server_voice, false);
    assert.equal((await fetch(api.base + '/api/speech?text=hello')).status, 501);
  } finally { await api.close(); }
});

test('TV voice: the PC reports which methods failed and why (and tries them in turn)', async () => {
  const sp = require('../src/speech');
  const bad = sp.create(async () => { throw new Error('No voice method worked on this PC. method one: exit 1: boom'); });
  const r = await bad.selfTest();
  assert.equal(r.ok, false); assert.match(r.error, /No voice method worked/);
  const good = sp.create(async () => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2000, 2)]));
  const g = await good.selfTest(); assert.equal(g.ok, true); assert.ok(g.bytes > 1000);
  const api = await startApi({ speechEngine: async () => Buffer.alloc(2000) });
  try { const d = await (await fetch(api.base + '/api/speech?diag=1')).json(); assert.equal(d.available, true); } finally { await api.close(); }
});

test('TV voice: on a PC without Windows voices every method is named in the error', async () => {
  const sp = require('../src/speech'); const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { const v = sp.create(); const r = await v.selfTest(); assert.equal(r.ok, false);
    for (const n of ['in memory', 'file', 'speech script', 'eSpeak']) assert.ok(r.error.includes(n), n + ' missing from: ' + r.error);
    assert.equal(v.diag().last.ok, false);
  } finally { Object.defineProperty(process, 'platform', orig); }
});
