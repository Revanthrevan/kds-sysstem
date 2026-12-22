const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { startApi, freshDb } = require('./helpers');
const sp = require('../src/speech');

test('old installs: the Dosa Master login is switched off and only the Admin signs in', async () => {
  const db = freshDb(); const auth = require('../src/auth'); const dbm = require('../src/db');
  auth.createUser(db, 'Admin', 'admin', '111111'); auth.createUser(db, 'Dosa Master', 'master', '222222');
  assert.equal(auth.seedUsers(db), null);
  assert.equal(dbm.get(db, "SELECT active FROM users WHERE name = 'Dosa Master'").active, 0);
  assert.throws(() => auth.login(db, 'Dosa Master', '222222'), /Wrong name or PIN/);
  assert.ok(auth.login(db, 'Admin', '111111').token);
});

test('reset-pin.js: works while the program is running, and the new PIN signs in at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pin-')), file = path.join(dir, 'smash.db');
  const api = await startApi({ db: freshDb(file) });
  try {
    const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'reset-pin.js'), ...a], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
    assert.equal((await api.call('POST', '/api/login', { name: 'Admin', pin: '111111' })).status, 200);
    let r = run('12'); assert.notEqual(r.status, 0); assert.match(r.stdout, /PIN NOT CHANGED/);
    r = run('987654'); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /Admin PIN changed/);
    assert.equal((await api.call('POST', '/api/login', { name: 'Admin', pin: '111111' })).status, 401);
    assert.equal((await api.call('POST', '/api/login', { name: 'Admin', pin: '987654' })).status, 200);
    r = spawnSync(process.execPath, [path.join(__dirname, '..', 'reset-pin.js'), '555555'], { env: { ...process.env, DATA_DIR: path.join(dir, 'nowhere') }, encoding: 'utf8' });
    assert.notEqual(r.status, 0); assert.match(r.stdout, /no data found/);
  } finally { await api.close(); }
});

test('voice: ready alone does not speak by default; the speed is saved, validated and reaches the PC voice', async () => {
  const seen = [], api = await startApi({ speechEngine: async a => { seen.push(a); return Buffer.alloc(2000, 1); } });
  try {
    const c = (await api.call('GET', '/api/display')).body.voice;
    assert.equal(c.on_ready, false); assert.equal(c.rate, 0.8); assert.match(c.template_many, /Token numbers \{n\}/);
    assert.equal((await api.call('PUT', '/api/display', { voice: { rate: 3 } }, api.admin)).status, 400);
    const ok = (await api.call('PUT', '/api/display', { voice: { rate: 0.7, on_ready: true } }, api.admin)).body.voice;
    assert.equal(ok.rate, 0.7); assert.equal(ok.on_ready, true);
    assert.equal((await api.call('PUT', '/api/display', { voice: { on_ready: false } }, api.admin)).body.voice.on_ready, false);
    await fetch(api.base + '/api/speech?text=Token%201&g=female&l=en-IN&r=0.7');
    await fetch(api.base + '/api/speech?text=Token%201&g=female&l=en-IN&r=1');
    assert.deepEqual(seen.map(x => x.rate), [0.7, 1], 'a different speed makes a different sound file');
  } finally { await api.close(); }
});
