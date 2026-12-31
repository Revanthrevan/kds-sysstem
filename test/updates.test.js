// New versions: when the program looks, when it installs, and what it shows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { create, newer, QUIET_MS } = require('../src/updates');
const { startApi, seedOrder } = require('./helpers');

function shop(o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-up-')), s = { t: 1e12, runs: 0, latest: '1.4.0', dir };
  s.wrote = r => fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ at: s.t, note: '', retry: true, ...r }));
  s.opts = { dir, version: '1.3.0', supported: true, now: () => s.t, load: async () => { if (!s.latest) throw new Error('offline'); return { version: s.latest }; }, startTask: async () => { s.runs++; }, ...o };
  s.u = create(s.opts); s.quiet = () => ({ auto: true, lastActivity: s.t - QUIET_MS - 1 }); return s;
}

test('versions are compared by number', () => { assert.ok(newer('1.10.0', '1.9.9')); assert.ok(!newer('1.3.0', '1.3.0')); assert.ok(!newer('1.2.9', '1.3.0')); });

test('installs by itself only when a new version exists and the shop is quiet', async () => {
  const s = shop();
  assert.equal(await s.u.tick(s.quiet()), false, 'nothing known yet'); await s.u.check();
  assert.equal(await s.u.tick({ auto: true, lastActivity: s.t - 60000 }), false, 'a KOT a minute ago');
  assert.equal(await s.u.tick({ ...s.quiet(), auto: false }), false, 'switched off');
  assert.equal(await s.u.tick(s.quiet()), true); assert.equal(s.u.view().installing, true);
  assert.equal(await s.u.tick(s.quiet()), false, 'only once'); assert.equal(s.runs, 1);
  const same = shop(); same.latest = '1.3.0'; await same.u.check(); assert.equal(await same.u.tick(same.quiet()), false);
});

test('no internet or a strange answer changes nothing', async () => {
  for (const bad of [null, 'latest', '1.4', '9;calc']) { const s = shop(); s.latest = bad; const v = await s.u.check(); assert.equal(v.offline, true); assert.equal(v.available, false); assert.equal(await s.u.tick(s.quiet()), false); }
});

test('a version that did not start here is not tried again by itself; the next one and a failed download are', async () => {
  const s = shop(); await s.u.check(); s.wrote({ state: 'failed', version: '1.4.0', retry: false, note: 'It did not start.' });
  s.t += 7 * 3600000; assert.equal(await s.u.tick(s.quiet()), false); assert.equal(s.u.view().failed, 'It did not start.');
  s.latest = '1.4.1'; await s.u.check(); assert.equal(await s.u.tick(s.quiet()), true);
  const d = shop(); await d.u.check(); d.wrote({ state: 'failed', version: '1.4.0' }); assert.equal(await d.u.tick(d.quiet()), false, 'not at once');
  d.t += 7 * 3600000; assert.equal(await d.u.tick(d.quiet()), true, 'some hours later');
});

test('routes: only the admin; a tap or a KOT keeps the board from updating', async () => {
  const s = shop({ now: Date.now }), api = await startApi({ updater: s.opts });
  try {
    for (const [m, p] of [['GET', ''], ['PUT', ''], ['POST', '/check'], ['POST', '/install']]) assert.equal((await api.call(m, '/api/updates' + p, m === 'GET' ? null : {})).status, 401);
    const v = (await api.call('POST', '/api/updates/check', {}, api.admin)).body; assert.deepEqual([v.available, v.latest, v.auto], [true, '1.4.0', true]);
    assert.equal(await api.app.updateTick(), false, 'someone just used it');
    assert.equal((await api.call('PUT', '/api/updates', { auto: false }, api.admin)).body.auto, false);
    seedOrder(api.db); assert.equal((await api.call('POST', '/api/updates/install', {}, api.admin)).body.installing, true); assert.equal(s.runs, 1);
    assert.match((await api.call('GET', '/ping')).body.version, /^\d+\.\d+\.\d+$/);
  } finally { await api.close(); }
});

test('a PC without the update task says so instead of pretending', async () => {
  const api = await startApi({ updater: shop({ supported: false }).opts });
  try { assert.equal((await api.call('POST', '/api/updates/install', {}, api.admin)).status, 400); } finally { await api.close(); }
});
