const test = require('node:test');
const assert = require('node:assert/strict');
const { fromPayload, tokenOk } = require('../src/petpooja');
const { parseKot } = require('../src/kot');
const { startApi } = require('./helpers');

// shaped like the samples in Petpooja's Global API document
const bill = (over = {}, itemsOver) => ({
  token: '', event: 'orderdetails',
  properties: {
    Restaurant: { res_name: 'Dakshin Thindi', address: 'x', contact_information: '1', restID: over.restID || 'cp81ghin' },
    Customer: { name: 'Rohan', address: '', phone: '', gstin: '' },
    Order: { orderID: over.orderID ?? 114, customer_invoice_id: String(over.orderID ?? 114), order_type: 'Pick Up', table_no: '', token_no: over.token_no, status: over.status || 'Success', comment: 'less oil' },
    Tax: [], Discount: [],
    OrderItem: itemsOver || [
      { name: 'Butter Masala Dosa', itemid: 1, quantity: 2, specialnotes: 'no onion', addon: [] },
      { name: 'Plain Dosa', itemid: 2, quantity: 1, specialnotes: '', addon: [{ name: 'Garlic Sauce', quantity: '2' }] },
    ],
  },
});

test('a Petpooja bill becomes the same order shape the KOT reader makes', () => {
  const r = fromPayload(bill({ token_no: '81' }));
  assert.equal(r.externalId, 'cp81ghin:114'); assert.equal(r.parsed.token, '81'); assert.equal(r.parsed.type, 'Pick Up');
  assert.deepEqual(r.parsed.items, [{ name: 'Butter Masala Dosa', qty: 2, note: 'no onion' }, { name: 'Plain Dosa', qty: 1, note: 'Garlic Sauce x2' }]);
  assert.equal(fromPayload(bill()).parsed.token, '114', 'no token_no: the bill number is the token');
  assert.throws(() => fromPayload({ properties: {} }), /order payload/);
  assert.equal(fromPayload(bill({ status: 'Cancelled' })).cancelled, true);
});

test('token check is only enforced when a secret is configured', () => {
  assert.equal(tokenOk({ token: 'x' }, ''), true); assert.equal(tokenOk({ token: 'abc' }, 'abc'), true);
  assert.equal(tokenOk({ Token: 'abc' }, 'abc'), true); assert.equal(tokenOk({ token: 'abd' }, 'abc'), false); assert.equal(tokenOk({}, 'abc'), false);
});

test('webhook and KOT both exist; only the chosen source makes orders; repeats and cancels are handled', async () => {
  const api = await startApi();
  try {
    const post = b => api.call('POST', '/api/petpooja/webhook', b);
    assert.equal((await api.call('GET', '/api/order-source')).body.source, 'kot', 'default keeps the KOT printer');
    assert.equal((await post(bill())).body.ignored, 'source', 'API push is received but ignored while KOT is the source');
    assert.equal((await api.call('GET', '/api/orders/recent')).body.length, 0);

    assert.equal((await api.call('PUT', '/api/order-source', { source: 'webhook' })).status, 401, 'admin only');
    assert.equal((await api.call('PUT', '/api/order-source', { source: 'nope' }, api.admin)).status, 400);
    await api.call('PUT', '/api/order-source', { source: 'webhook' }, api.admin);
    const kot = Buffer.from('KOT - 5\r\nDine In\r\nItem\r\nQty.\r\nPlain Dosa\r\n1\r\n', 'latin1');
    assert.equal(api.app.onKot(parseKot(kot), kot), null, 'KOT prints are ignored while the API is the source');

    const a = await post(bill({ token_no: '81' }));
    assert.equal(a.status, 200); assert.ok(a.body.id);
    const again = await post(bill({ token_no: '81' }));
    assert.equal(again.body.duplicate, true, 'the same bill pushed twice is one order');
    assert.equal(api.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);
    assert.equal((await post(bill({ orderID: 200, restID: 'other' }))).body.id > 0, true, 'same bill number at another outlet is a different order');

    const events = []; api.app.clients.add({ write: s => events.push(s), role: 'screen' });
    assert.equal((await post(bill({ token_no: '81', status: 'Cancelled' }))).body.cancelled, true);
    assert.equal(api.db.prepare(`SELECT status FROM orders WHERE id = ?`).get(a.body.id).status, 'cancelled');
    assert.ok(events.some(e => e.includes('event: done')));

    await api.call('PUT', '/api/order-source', { rest_ids: ['cp81ghin'] }, api.admin);
    assert.equal((await post(bill({ orderID: 300, restID: 'zzz' }))).body.ignored, 'outlet');
    await api.call('PUT', '/api/order-source', { token: 's3cret' }, api.admin);
    assert.equal((await post(bill({ orderID: 301 }))).status, 401, 'wrong token is refused');
    assert.equal((await post({ ...bill({ orderID: 301 }), token: 's3cret' })).status, 200);
    assert.equal((await post({ token: 's3cret', event: 'other' })).body.ignored, 'event');
    assert.equal((await post({ token: 's3cret', event: 'orderdetails', properties: {} })).status, 400);

    await api.call('PUT', '/api/order-source', { source: 'kot' }, api.admin);
    assert.ok(api.app.onKot(parseKot(kot), kot), 'switching back: KOT works again');
  } finally { await api.close(); }
});

test('a drawn KOT has the same lines as the real Petpooja KOT, and prints once in API mode', async () => {
  const { render } = require('../src/kotslip');
  const txt = render({ kotNo: '8', type: 'Dine In', table: '1', receivedAt: new Date(2026, 9, 31, 11, 46).getTime(), items: [{ qty: 1, name: 'Butter Masala Dosa (Classic)', note: '' }] }).toString('latin1').replace(/[\x00-\x1f]/g, c => c === '\n' ? '\n' : '');
  for (const want of ['Running Table', '31/10/26 11:46', 'KOT - 8', 'Dine In', 'Table No: 1', 'Item', 'Special', 'Qty.', 'Butter Masala Dosa', '(Classic)']) assert.ok(txt.includes(want), want);
  assert.ok(render({ kotNo: '8', type: 'Dine In', table: '1', items: [{ qty: 1, name: 'Butter Masala Dosa (Classic)', note: '' }] }).toString('latin1')
    .replace(/\x1b@|\x1bE[\x00\x01]/g, '').split('\n').every(l => l.length <= 48), 'no line is wider than the 80 mm paper');
  const sent = [];
  const api = await startApi({ kotPrinter: async (cfg, raw) => { sent.push(raw); } });
  try {
    await api.call('PUT', '/api/order-source', { source: 'webhook' }, api.admin);
    await api.call('PUT', '/api/kot-print', { enabled: true }, api.admin);
    await api.call('POST', '/api/petpooja/webhook', bill({ token_no: '9' }));
    await api.call('POST', '/api/petpooja/webhook', bill({ token_no: '9' }));
    await new Promise(r => setTimeout(r, 40));
    assert.equal(sent.length, 1, 'printed once, the repeat is ignored'); assert.ok(sent[0].toString('latin1').includes('Butter Masala Dosa'));
  } finally { await api.close(); }
});
