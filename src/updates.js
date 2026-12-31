// New versions. This file only looks for one and chooses a quiet moment; installing is done by the Windows task "Smash Board Update" (installer/update.ps1).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const FROM = 'https://github.com/Revanthrevan/kds-sysstem/releases/latest/download/latest.json';
const QUIET_MS = 30 * 60000, AGAIN_MS = 6 * 3600000, RUN_MS = 45 * 60000;
const VERSION = require('../package.json').version;

const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

function create(opts = {}) {
  const dir = opts.dir || path.join(__dirname, '..'), version = opts.version || VERSION, clock = opts.now || Date.now;
  const supported = opts.supported !== undefined ? opts.supported : process.platform === 'win32' && fs.existsSync(path.join(dir, 'installer', 'update.ps1')) && fs.existsSync(path.join(dir, 'SmashBoard.exe'));
  const load = opts.load || (async () => { const r = await fetch(FROM, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  const startTask = opts.startTask || (() => new Promise((ok, no) => execFile('schtasks', ['/run', '/tn', 'Smash Board Update'], { windowsHide: true }, e => (e ? no(new Error('Windows did not start the update. Install the new version by hand once.')) : ok()))));
  let latest = null, checkedAt = null, offline = false, triedAt = 0;

  const result = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8')); } catch (e) { return null; } };   // written by update.ps1
  const available = () => !!latest && newer(latest, version);
  const busy = () => { const r = result(); return !!triedAt && clock() - triedAt < RUN_MS && !(r && r.at >= triedAt && r.state !== 'installing'); };
  function view() {
    const r = result();
    return { version, supported, latest, available: available(), checked_at: checkedAt, offline, installing: busy(),
      failed: r && r.state === 'failed' && newer(r.version || '999.0.0', version) ? r.note : null, updated_at: r && r.state === 'done' && r.version === version ? r.at : null };
  }
  async function check() {
    try { const v = String((await load()).version); if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error('bad version'); latest = v; offline = false; checkedAt = clock(); }
    catch (e) { offline = true; }                   // no internet is normal in a shop: the board works without it, and it looks again later
    return view();
  }
  async function install() {
    if (busy()) return view();
    triedAt = clock();
    try { await startTask(); } catch (e) { triedAt = 0; throw e; }
    return view();
  }
  // by itself: only when no KOT and no tap came for half an hour. A version that did not start here is not tried again by itself.
  async function tick({ auto, lastActivity }) {
    if (!supported || !auto || !available() || busy() || clock() - lastActivity < QUIET_MS) return false;
    const r = result();
    if (r && r.state === 'failed' && ((r.version === latest && r.retry === false) || clock() - r.at < AGAIN_MS)) return false;
    try { await install(); return true; } catch (e) { console.error('update:', e.message); return false; }
  }
  return { view, check, install, tick, supported };
}

module.exports = { create, newer, VERSION, QUIET_MS };
