const { all, run } = require('./db');

function audit(db, actor, action, entity, entityId, details) {
  run(db, 'INSERT INTO audit_log(at, actor, action, entity, entity_id, details) VALUES(?,?,?,?,?,?)',
    Date.now(), actor || 'system', action, entity || null, entityId == null ? null : String(entityId), details ? JSON.stringify(details) : null);
}

function listAudit(db, { limit = 200, entity } = {}) {
  const rows = entity
    ? all(db, 'SELECT * FROM audit_log WHERE entity = ? ORDER BY id DESC LIMIT ?', entity, limit)
    : all(db, 'SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit);
  return rows.map(r => ({ ...r, details: r.details ? JSON.parse(r.details) : null }));
}

module.exports = { audit, listAudit };
