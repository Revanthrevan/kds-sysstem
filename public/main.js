/* Routing between the board and the settings pages, and the login button. */
let current = location.hash || '#/';
let navigating = false;

function show() {
  const hash = location.hash || '#/';
  let m = hash.match(/^#\/settings\/(\w+)/);
  if (m && !SB.canDo('admin')) { location.hash = '#/'; return; }      // Settings are reached only through the admin corner
  if (!m) SB.endAdmin();                                               // leaving Settings returns to the employee
  const onSettings = !!m;
  $('boardView').hidden = onSettings; $('settingsView').hidden = !onSettings;
  if (onSettings) { $('navBoard').removeAttribute('aria-current'); $('navSettings').setAttribute('aria-current', 'page'); }
  else { $('navSettings').removeAttribute('aria-current'); $('navBoard').setAttribute('aria-current', 'page'); }
  document.title = onSettings ? 'Settings · Smash Board' : 'Smash Board';
  document.body.classList.toggle('on-board', !onSettings);
  if (onSettings) SB.renderSettings(m[1]);
  current = hash;
}

addEventListener('hashchange', async () => {
  if (navigating) { navigating = false; return; }
  const target = location.hash || '#/';
  if (dirtyGuard.dirty) {
    navigating = true; location.hash = current;                 // stay put until the person decides
    if (await SB.confirm({ title: 'Leave without saving?', message: 'Your changes to the template have not been saved.', ok: 'Leave', danger: true })) {
      dirtyGuard.dirty = false; navigating = true; location.hash = target; show();
    } else navigating = false;
    return;
  }
  show();
});

function paintWho() {
  $('navSettings').hidden = !SB.canDo('admin');
  $('toolsBtn').hidden = SB.canDo('admin');
  bumpAdminIdle();
}
SB.refreshState = async () => { try { const st = await SB.api('GET', '/api/state'); SB.perms = st.perms; paintWho(); } catch (e) {} };
SB.onAuth(() => { paintWho(); if (!$('settingsView').hidden && SB.canDo('admin')) SB.renderSettings((location.hash.match(/^#\/settings\/(\w+)/) || [])[1]); });

// admin access: tap the top-right corner 7 times or more in a row (each tap within 1.5 s of the last), then the admin PIN.
// More taps never close the PIN box; it stays until Cancel or a correct PIN.
let taps = 0, lastTap = 0, idleTimer = 0;
function bumpAdminIdle() { clearTimeout(idleTimer); if (SB.canDo('admin')) idleTimer = setTimeout(() => { location.hash = '#/'; SB.endAdmin(); SB.toast('Admin access ended'); }, 5 * 60 * 1000); }
addEventListener('pointerdown', () => { if (SB.canDo('admin')) bumpAdminIdle(); }, true);
$('corner').addEventListener('click', async () => {
  if (SB.isPinOpen()) return;
  const now = Date.now(); taps = now - lastTap < 1500 ? taps + 1 : 1; lastTap = now;
  if (taps < 7) return;
  taps = 0;
  try { await SB.login('admin'); location.hash = '#/settings/menu'; } catch (e) { /* cancelled */ }
});

// orders that were served but never finished on the board: first how old, then a question
const AGES = { 180: 'older than 3 hours', 60: 'older than 1 hour', 30: 'older than 30 minutes', 0: 'all open orders' };
function clearOrders(ages) {
  const box = SB.modal({ title: 'Which orders should be cleared?', build: body => {
    for (const { minutes, count } of ages) {
      const b = h('button', 'btn', `${AGES[minutes][0].toUpperCase()}${AGES[minutes].slice(1)}: ${count}`); b.type = 'button'; b.disabled = !count; b.style.cssText = 'display:block;width:100%;margin-bottom:12px';
      b.addEventListener('click', async () => {
        box.close();
        if (!await SB.confirm({ title: `Clear ${count} order${count === 1 ? '' : 's'}?`, message: minutes ? `Every order ${AGES[minutes]} leaves the board and the TV. Newer orders stay. This cannot be undone.` : 'Every order leaves the board and the TV, also the ones being made now. This cannot be undone.', ok: 'Clear', danger: true })) return;
        try { const n = (await SB.api('POST', '/clear-old', { minutes })).cleared; SB.toast(`${n} order${n === 1 ? '' : 's'} cleared`); } catch (e) { SB.toast(e.message); }
      }); body.append(b);
    }
  }, actions: [{ label: 'Cancel', close: true }] });
}

// employee tools: printing a slip, and what the admin switched on
$('toolsBtn').addEventListener('click', () => {
  const E2 = (t, c, ...k) => { const e = h(t, c); k.flat().forEach(x => x != null && e.append(x.nodeType ? x : document.createTextNode(x))); return e; };
  const tools = SB.modal({ title: 'Tools', build: async body => {
    const pr = h('button', 'btn', 'Print a production slip'); pr.type = 'button'; pr.style.cssText = 'display:block;width:100%;margin-bottom:12px'; pr.addEventListener('click', () => { tools.close(); SB.printSlipDialog().catch(e => SB.toast(e.message)); }); body.append(pr);
    const root = document.documentElement;
    if (document.fullscreenEnabled) {                  // on a tablet this gives the browser's own bars to the board
      const fs = h('button', 'btn', document.fullscreenElement ? 'Leave full screen' : 'Full screen'); fs.type = 'button'; fs.style.cssText = pr.style.cssText;
      fs.addEventListener('click', () => { tools.close(); (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(() => SB.toast('This browser does not allow full screen')); }); body.append(fs);
    }
    const st = await SB.api('GET', '/api/state'); SB.perms = st.perms;
    const open = st.open_by_age.at(-1).count;
    if (open) {
      const b = h('button', 'btn', `Clear orders (${open} open)`); b.type = 'button'; b.style.cssText = pr.style.cssText;
      b.addEventListener('click', () => { tools.close(); clearOrders(st.open_by_age); }); body.prepend(b);
    }
    if (st.perms.menu) { const b = h('button', 'btn', 'Add a dosa to the menu'); b.type = 'button'; b.style.cssText = 'display:block;width:100%;margin-bottom:12px'; b.addEventListener('click', () => SB.addMenuItemDialog('', () => {})); body.append(b); }
    if (st.perms.tawas) {
      const tawas = await SB.api('GET', '/api/tawas'); body.append(h('strong', null, 'Tawas'));
      for (const t of tawas) { const r = h('div', 'row'); r.style.margin = '6px 0'; const c = h('input'); c.type = 'checkbox'; c.checked = t.active; c.style.cssText = 'width:24px;height:24px';
        c.addEventListener('change', async () => { try { await SB.api('PUT', `/api/tawas/${t.id}`, { name: t.name, capacity: t.capacity, max_capacity: t.max_capacity, sort: t.sort, active: c.checked }); SB.toast(`${t.name} ${c.checked ? 'on' : 'off'}`); } catch (e) { c.checked = !c.checked; SB.toast(e.message); } });
        r.append(c, h('span', null, t.name)); body.append(r); }
    }
    if (st.perms.tv) {
      const d = await SB.api('GET', '/api/display'), ta = h('textarea', 'in'); ta.rows = 4; ta.value = d.messages.join('\n');
      const save = h('button', 'btn sm', 'Save TV messages'); save.type = 'button'; save.style.marginTop = '8px';
      save.addEventListener('click', async () => { try { await SB.api('PUT', '/api/display', { messages: ta.value.split('\n').map(x => x.trim()).filter(Boolean) }); SB.toast('TV messages saved'); } catch (e) { SB.toast(e.message); } });
      const lab = h('div'); lab.style.marginTop = '14px'; lab.append(h('strong', null, 'Messages on the TV (one per line)'), ta, save); body.append(lab);
    }
  }, actions: [{ label: 'Close', close: true }] });
});

async function start() {
  try { const st = await SB.api('GET', '/api/state'); SB.perms = st.perms; } catch (e) {}
  paintWho(); show();
}
start();

// said on every screen only while it matters: a second POS still prints to this PC's old address. Gone as soon as a KOT from there arrives.
async function checkIpAlert() {
  try { const st = await SB.api('GET', '/api/state'), el = $('ipAlert'); SB.perms = st.perms; paintWho();
    if (st.build !== SB.BUILD) { el.textContent = 'The program on the kitchen PC is older than this page. Close its black window and double-click start.bat again. Until then some buttons will not work.'; el.hidden = false; }
    else if (st.ip_alert) { el.textContent = `Orders from the second POS may be missing: the main PC's address changed to ${st.ip_alert.to}. Install the newest Smash Board on the second POS.`; el.hidden = false; } else el.hidden = true; } catch (e) {}
}
checkIpAlert(); setInterval(checkIpAlert, 60000);
