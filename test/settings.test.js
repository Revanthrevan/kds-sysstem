const test = require('node:test');
const assert = require('node:assert/strict');
const { startApi, seedOrder } = require('./helpers');
const batches = require('../src/batches');

// every on/off setting: switch it on, read it back, switch it off, read it back; and check it really changes behaviour
test('settings: every enable/disable switch saves, reads back and takes effect', async () => {
  const api = await startApi(); const { call, admin } = api;
  try {
    // --- kitchen permissions (menu / tawas / tv) ---
    for (const k of ['menu', 'tawas', 'tv']) {
      for (const v of [true, false, true, false]) {
        assert.equal((await call('PUT', '/api/settings', { employee_perms: { [k]: v } }, admin)).status, 200);
        assert.equal((await call('GET', '/api/settings', null, admin)).body.employee_perms[k], v, `${k}=${v} read back`);
        assert.equal((await call('GET', '/api/state')).body.perms[k], v, `${k}=${v} visible to the kitchen screens`);
      }
    }
    await call('PUT', '/api/settings', { employee_perms: { menu: false, tawas: false } }, admin);
    assert.equal((await call('POST', '/api/menu', { name: 'X' })).status, 403);
    assert.equal((await call('POST', '/api/menu', { name: 'X' })).body.error, 'Contact Admin', 'no permission: only "Contact Admin"');
    await call('PUT', '/api/settings', { employee_perms: { menu: true, tawas: true } }, admin);
    assert.equal((await call('POST', '/api/menu', { name: 'Masala Dosa' })).status, 200, 'permission given: no login needed');
    assert.equal((await call('PUT', '/api/tawas/1', { name: 'Tawa 1', capacity: 12, active: false })).status, 200);
    assert.equal((await call('GET', '/api/tawas')).body.find(t => t.id === 1).active, false, 'a tawa switched off from the kitchen screen');
    assert.equal((await call('PUT', '/api/tawas/1', { name: 'Tawa 1', capacity: 12, active: true })).status, 200);
    assert.equal((await call('GET', '/api/tawas')).body.find(t => t.id === 1).active, true);

    // --- automatic assignment ---
    await call('PUT', '/api/settings', { auto_assign: false }, admin);
    assert.equal((await call('GET', '/api/settings', null, admin)).body.auto_assign, false);
    seedOrder(api.db, [['Masala Dosa', '', 3]], 1); batches.autoAssign(api.db);
    assert.equal(batches.listBatches(api.db).length, 0, 'off: nothing is assigned by itself');
    assert.equal((await call('POST', '/api/batches/auto-assign', {})).status, 200);
    assert.equal(batches.listBatches(api.db).length, 1, 'the Assign waiting button still works');
    await call('PUT', '/api/settings', { auto_assign: true }, admin);
    assert.equal((await call('GET', '/api/settings', null, admin)).body.auto_assign, true);

    // --- slip details ---
    for (const v of [true, false]) { await call('PUT', '/api/settings', { slip_allow_details: v }, admin); assert.equal((await call('GET', '/api/state')).body.slip_details, v); }

    // --- kitchen screen columns ---
    for (const n of [0, 1, 2, 3, 4, 5, 6]) { assert.equal((await call('PUT', '/api/settings', { kds_columns: n }, admin)).status, 200); assert.equal((await call('GET', '/api/state')).body.kds_columns, n); }
    assert.equal((await call('PUT', '/api/settings', { kds_columns: 7 }, admin)).status, 400);
    assert.equal((await call('PUT', '/api/settings', { kds_columns: 2 })).status, 401, 'only the admin');

    // --- customer display switches ---
    for (const v of [false, true, false]) { await call('PUT', '/api/display', { show_wait: v }, admin); assert.equal((await call('GET', '/api/display')).body.show_wait, v); }
    for (const k of ['enabled', 'on_ready']) for (const v of [true, false, true, false]) {
      assert.equal((await call('PUT', '/api/display', { voice: { [k]: v } }, admin)).status, 200);
      assert.equal((await call('GET', '/api/display')).body.voice[k], v, `voice.${k}=${v}`);
    }
    // saving the display page again does not undo a voice switch
    await call('PUT', '/api/display', { voice: { enabled: false, on_ready: false } }, admin);
    await call('PUT', '/api/display', { columns: 4 }, admin);
    assert.equal((await call('GET', '/api/display')).body.voice.enabled, false);

    // --- menu variety and printer on/off ---
    const m = (await call('GET', '/api/menu')).body[0];
    for (const v of [false, true]) { await call('PUT', `/api/menu/${m.id}`, { ...m, active: v, production: v }, admin); const r = (await call('GET', '/api/menu')).body.find(x => x.id === m.id); assert.equal(r.active, v); assert.equal(r.production, v); }
    const rt = (await call('POST', '/api/printer-routes', { name: 'Dosa station', printer_identifier: '192.168.1.50:9100' }, admin)).body;
    for (const v of [false, true]) { const r = await call('PUT', `/api/printer-routes/${rt.id}`, { ...rt, name: rt.name, printer_identifier: rt.printer_identifier || '192.168.1.50:9100', is_enabled: v }, admin); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await call('GET', '/api/printer-routes', null, admin)).body.find(x => x.id === rt.id).is_enabled, v); }
  } finally { await api.close(); }
});
