// Petpooja "Global API": the POS pushes one JSON document (event "orderdetails") to our webhook each time a bill is printed.
// This file turns that document into the same shape the KOT reader produces, so the board, batches and TV treat both sources alike.
const crypto = require('crypto');

const str = v => (v == null ? '' : String(v)).trim();

// -> { externalId, cancelled, parsed, restId } or throws Error(message) for a payload that is not an order
function fromPayload(body) {
  const p = body && body.properties;
  if (!p || !p.Order) throw new Error('Not a Petpooja order payload');
  const o = p.Order, restId = str(p.Restaurant && p.Restaurant.restID);
  const orderId = str(o.orderID);
  if (!orderId) throw new Error('Order has no orderID');
  const items = (Array.isArray(p.OrderItem) ? p.OrderItem : []).map(it => {
    const add = (Array.isArray(it.addon) ? it.addon : []).map(a => `${str(a.name)}${Number(a.quantity) > 1 ? ' x' + Number(a.quantity) : ''}`).filter(Boolean);
    return { name: str(it.name), qty: Math.max(1, Math.round(Number(it.quantity)) || 1), note: [str(it.specialnotes), ...add].filter(Boolean).join('\n') };
  }).filter(i => i.name);
  const lines = [`Petpooja bill ${str(o.customer_invoice_id) || orderId}`, `${str(o.order_type)}${o.table_no ? ' Table ' + str(o.table_no) : ''}`,
    ...items.map(i => `${i.qty} x ${i.name}${i.note ? ' (' + i.note.replace(/\n/g, ', ') + ')' : ''}`), ...(str(o.comment) ? ['Note: ' + str(o.comment)] : [])];
  return {
    restId, externalId: `${restId}:${orderId}`,
    cancelled: /^cancel/i.test(str(o.status)),
    parsed: { kotNo: str(o.customer_invoice_id) || orderId, token: str(o.token_no) || orderId, customer: str(p.Customer && p.Customer.name), table: str(o.table_no),
      type: str(o.order_type), items, lines, unreadable: false },
  };
}

// optional shared secret: Petpooja sends it in the body as "token" (or "Token"); an empty configured secret accepts everything
function tokenOk(body, secret) {
  if (!secret) return true;
  const got = Buffer.from(str(body && (body.token || body.Token))), want = Buffer.from(secret);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

module.exports = { fromPayload, tokenOk };
