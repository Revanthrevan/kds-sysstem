// Screens & connection: this PC's network address, the links other screens need, and a warning when the address changes.
// A printer on another PC may point at this PC's address, so a changed address could silently stop its orders. We notice it.
const os = require('os');
const { get, getSetting, setSetting } = require('./db');
const { audit } = require('./audit');

// IPv4 addresses of this PC, the likely shop network first (192.168.x, then 10.x, then 172.16-31.x); self-assigned 169.254.x is ignored
function lanIps(nets = os.networkInterfaces()) {
  const rank = ip => /^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return Object.values(nets).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal && !/^169\.254\./.test(i.address))
    .map(i => i.address).filter((a, k, all) => all.indexOf(a) === k).sort((a, b) => rank(a) - rank(b));
}

// called when the program starts: compares with the address we saw last time
function checkIp(db, ips, now = Date.now()) {
  if (!ips.length) return null;
  let prev = getSetting(db, 'lan_ip', null);
  const alert = getSetting(db, 'ip_alert', null);
  if (alert && ips.includes(alert.from)) { setSetting(db, 'ip_alert', null); setSetting(db, 'lan_ip', alert.from); return null; }   // the old address is back: nothing to fix
  if (prev && !ips.includes(prev)) {
    const a = { from: alert ? alert.from : prev, to: ips[0], at: now };      // keep the address the printer and TV were set up with
    setSetting(db, 'ip_alert', a); setSetting(db, 'lan_ip', ips[0]);
    audit(db, 'system', 'ip_changed', 'settings', 'lan_ip', a);
    return a;
  }
  if (!prev) setSetting(db, 'lan_ip', ips[0]);
  return alert;
}

// Most things find this PC by themselves: the Android app and a second POS set up by the installer. Only a printer on another PC that was given this
// address by hand stops when it changes. Such a printer is noticed when it sends a KOT; only then is there anything to warn about.
const WEEK = 7 * 86400000;
function kotFrom(db, address, own, now = Date.now()) {
  const from = String(address || '').replace(/^::ffff:/, '');
  if (!from || from === '::1' || /^127\./.test(from) || own.includes(from)) return;
  if (now - (getSetting(db, 'direct_pos_at', 0) || 0) > 600000) setSetting(db, 'direct_pos_at', now);
  if (getSetting(db, 'ip_alert', null)) setSetting(db, 'ip_alert', null);          // it arrives, so the new address is known there
}
function kotFromRelay(db) { for (const k of ['direct_pos_at', 'ip_alert']) if (getSetting(db, k, null)) setSetting(db, k, null); }
const ipAlert = (db, now = Date.now()) => (now - (getSetting(db, 'direct_pos_at', 0) || 0) < WEEK ? getSetting(db, 'ip_alert', null) : null);

function info(db, { ips, httpPort, kotPort, tvs = 0, screens = 0, now = Date.now() }) {
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const last = get(db, 'SELECT MAX(received_at) AS t FROM orders');
  const today = get(db, 'SELECT COUNT(*) AS n FROM orders WHERE received_at >= ?', dayStart.getTime());
  return {
    ips, http_port: httpPort, kot_port: kotPort,
    last_kot_at: last && last.t ? last.t : null, kots_today: today ? today.n : 0,
    tv_connected: tvs, screens_connected: screens, now,
    ip_alert: ipAlert(db, now),
  };
}

function ackIpAlert(db, actor) {
  const a = getSetting(db, 'ip_alert', null);
  setSetting(db, 'ip_alert', null);
  if (a) audit(db, actor, 'ip_alert_ack', 'settings', 'lan_ip', a);
  return { ok: true };
}

module.exports = { lanIps, checkIp, info, ackIpAlert, ipAlert, kotFrom, kotFromRelay };
