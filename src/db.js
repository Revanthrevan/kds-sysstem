// SQLite (built into Node 22.5+, no packages) with versioned migrations.
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  { id: 1, name: 'core', sql: `
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','master')), salt TEXT NOT NULL, pin_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE audit_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, entity TEXT, entity_id TEXT, details TEXT);
    CREATE INDEX audit_at ON audit_log(at);

    CREATE TABLE tawas(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
      capacity INTEGER NOT NULL CHECK(capacity > 0), active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE menu_items(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, production INTEGER NOT NULL DEFAULT 1,
      modifiers TEXT NOT NULL DEFAULT '[]', tawa_ids TEXT NOT NULL DEFAULT '[]', settings TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

    CREATE TABLE orders(id INTEGER PRIMARY KEY, kot_no TEXT, token TEXT, customer TEXT, table_no TEXT, order_type TEXT,
      received_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', image TEXT,
      unreadable INTEGER NOT NULL DEFAULT 0, source_lines TEXT NOT NULL DEFAULT '[]');
    CREATE INDEX orders_status ON orders(status);
    CREATE TABLE order_items(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
      raw_name TEXT NOT NULL, menu_item_id INTEGER REFERENCES menu_items(id),
      qty INTEGER NOT NULL CHECK(qty > 0), note TEXT NOT NULL DEFAULT '', ready INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX order_items_order ON order_items(order_id);

    CREATE TABLE batches(id INTEGER PRIMARY KEY, day TEXT NOT NULL, seq INTEGER NOT NULL, number TEXT NOT NULL,
      tawa_id INTEGER NOT NULL REFERENCES tawas(id), tawa_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PLANNED','CONFIRMED','STARTED','COMPLETED','CANCELLED')),
      created_at INTEGER NOT NULL, confirmed_at INTEGER, started_at INTEGER, completed_at INTEGER, created_by TEXT);
    CREATE TABLE batch_allocations(id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES batches(id),
      order_item_id INTEGER NOT NULL REFERENCES order_items(id), menu_item_id INTEGER,
      variety_name TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty > 0));
    CREATE INDEX alloc_batch ON batch_allocations(batch_id);
    CREATE INDEX alloc_item ON batch_allocations(order_item_id);
  ` },
  { id: 2, name: 'printing', sql: `
    CREATE TABLE printer_routes(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'custom' CHECK(purpose IN ('dosa_production','kitchen_summary','custom','preview')),
      printer_identifier TEXT NOT NULL DEFAULT '', printer_type TEXT NOT NULL CHECK(printer_type IN ('network','preview')),
      paper_width TEXT NOT NULL DEFAULT '80mm', is_enabled INTEGER NOT NULL DEFAULT 1,
      is_system INTEGER NOT NULL DEFAULT 0, configuration TEXT NOT NULL DEFAULT '{}');

    CREATE TABLE production_templates(id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      template_type TEXT NOT NULL DEFAULT 'dosa_production', system_key TEXT,
      field_configuration TEXT NOT NULL, layout_configuration TEXT NOT NULL,
      paper_size TEXT NOT NULL DEFAULT '80mm', printer_route_id INTEGER REFERENCES printer_routes(id),
      copies INTEGER NOT NULL DEFAULT 1, is_default INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1,
      version INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

    CREATE TABLE print_jobs(id INTEGER PRIMARY KEY,
      production_batch_id INTEGER NOT NULL REFERENCES batches(id),
      template_id INTEGER REFERENCES production_templates(id), template_version INTEGER,
      printer_route_id INTEGER REFERENCES printer_routes(id), print_snapshot TEXT NOT NULL,
      copies_requested INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK(status IN ('QUEUED','SENT','FAILED','UNCERTAIN','PREVIEWED')),
      attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, completed_at INTEGER, error_message TEXT,
      reprint_of INTEGER REFERENCES print_jobs(id), reprint_reason TEXT, requested_by TEXT,
      idempotency_key TEXT UNIQUE);
    CREATE INDEX print_jobs_batch ON print_jobs(production_batch_id);
  ` },
  { id: 3, name: 'orders_done_at', sql: `ALTER TABLE orders ADD COLUMN done_at INTEGER;` },
  { id: 4, name: 'orders_ready_at', sql: `ALTER TABLE orders ADD COLUMN ready_at INTEGER;` },
  { id: 5, name: 'tawa_max_capacity', sql: `ALTER TABLE tawas ADD COLUMN max_capacity INTEGER;` },
  // "customer asked to wait": the order stays open but is not put in a batch until the cook adds it again
  // the exact bytes Petpooja sent, so the KOT can be printed again in the original format
  // each order is sent to the KOT printer at most once
  // orders that come from the Petpooja webhook carry the POS bill identity, so a repeated push never creates a second order
  // the first KOT print setting stored a 58 mm (32 character) width; the shop's printer is 80 mm (48 characters), so the slip only used 60% of the paper
  { id: 11, name: 'kot_print_80mm', sql: `UPDATE settings SET value = json_set(value, '$.cols', 48) WHERE key = 'kot_print' AND json_extract(value, '$.cols') = 32;` },
  { id: 10, name: 'orders_external_id', sql: `ALTER TABLE orders ADD COLUMN external_id TEXT; CREATE UNIQUE INDEX idx_orders_external ON orders(external_id) WHERE external_id IS NOT NULL;` },
  { id: 9, name: 'orders_printed_at', sql: `ALTER TABLE orders ADD COLUMN printed_at INTEGER;` },
  { id: 8, name: 'orders_raw', sql: `ALTER TABLE orders ADD COLUMN raw BLOB;` },
  { id: 7, name: 'orders_held', sql: `ALTER TABLE orders ADD COLUMN held INTEGER NOT NULL DEFAULT 0;` },
  // the board's columns: a dosa is new (no tawa), on a tawa, or ready. What was cooking in the old batches moves to its tawa; those batches are closed.
  { id: 12, name: 'item_tawa', sql: `ALTER TABLE order_items ADD COLUMN tawa_id INTEGER REFERENCES tawas(id); ALTER TABLE order_items ADD COLUMN tawa_at INTEGER;
    UPDATE order_items SET (tawa_id, tawa_at) = (SELECT b.tawa_id, b.started_at FROM batch_allocations a JOIN batches b ON b.id = a.batch_id
      WHERE a.order_item_id = order_items.id AND b.status = 'STARTED' ORDER BY b.id DESC LIMIT 1) WHERE order_id IN (SELECT id FROM orders WHERE status = 'open');
    UPDATE batches SET status = 'COMPLETED', completed_at = COALESCE(started_at, confirmed_at, created_at) WHERE status IN ('CONFIRMED', 'STARTED');` },
  // batches are no longer tied to a tawa while they collect orders: the tawa is chosen when preparing starts
  { id: 6, name: 'batches_unbound', fkOff: true, sql: `
    CREATE TABLE batches_new(id INTEGER PRIMARY KEY, day TEXT NOT NULL, seq INTEGER NOT NULL, number TEXT NOT NULL,
      tawa_id INTEGER REFERENCES tawas(id), tawa_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('PLANNED','CONFIRMED','STARTED','COMPLETED','CANCELLED')),
      created_at INTEGER NOT NULL, confirmed_at INTEGER, started_at INTEGER, completed_at INTEGER, created_by TEXT);
    INSERT INTO batches_new(id, day, seq, number, tawa_id, tawa_name, status, created_at, confirmed_at, started_at, completed_at, created_by)
      SELECT id, day, seq, number, CASE WHEN status = 'PLANNED' THEN NULL ELSE tawa_id END, CASE WHEN status = 'PLANNED' THEN '' ELSE tawa_name END,
             status, created_at, confirmed_at, started_at, completed_at, created_by FROM batches;
    DROP TABLE batches;
    ALTER TABLE batches_new RENAME TO batches;
  ` },
  { id: 13, name: 'orders_arrived', sql: `ALTER TABLE orders ADD COLUMN arrived_at INTEGER;` },   // received_at: the time on the KOT; arrived_at: when it reached this PC
  { id: 14, name: 'item_sent', sql: `ALTER TABLE order_items ADD COLUMN sent_at INTEGER;` },   // handed out before the rest of its order
];

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT id FROM schema_migrations').all().map(r => r.id));
  for (const m of [...MIGRATIONS].sort((a, b) => a.id - b.id)) {
    if (done.has(m.id)) continue;
    if (m.fkOff) db.exec('PRAGMA foreign_keys = OFF');   // table rebuild: the documented SQLite way
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      if (m.fkOff) { const bad = db.prepare('PRAGMA foreign_key_check').all(); if (bad.length) throw new Error('foreign key check failed after migration ' + m.id); }
      db.prepare('INSERT INTO schema_migrations(id, name, applied_at) VALUES(?,?,?)').run(m.id, m.name, Date.now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); if (m.fkOff) db.exec('PRAGMA foreign_keys = ON'); throw e; }
    if (m.fkOff) db.exec('PRAGMA foreign_keys = ON');
  }
}

function open(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');   // another program (reset-pin.bat) may touch the file for a moment
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  return db;
}

const all = (db, sql, ...p) => db.prepare(sql).all(...p).map(r => ({ ...r }));
const get = (db, sql, ...p) => { const r = db.prepare(sql).get(...p); return r ? { ...r } : null; };
const run = (db, sql, ...p) => db.prepare(sql).run(...p);

// run fn inside a transaction; any throw rolls everything back
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

const getSetting = (db, key, dflt = null) => { const r = get(db, 'SELECT value FROM settings WHERE key = ?', key); return r ? JSON.parse(r.value) : dflt; };
const setSetting = (db, key, val) => run(db, 'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(val));

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const bad = (msg, extra) => new HttpError(400, msg, extra);

module.exports = { open, all, get, run, tx, getSetting, setSetting, HttpError, bad, MIGRATIONS };
