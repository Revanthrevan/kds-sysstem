// Spoken announcements made on the kitchen PC, completely offline.
// Many TV browsers cannot speak by themselves, so the kitchen PC makes the sentence with the voices built into Windows
// and the TV only plays the finished sound file. Each sentence is made once and remembered.
// Several ways of asking Windows are tried (they fail in different situations); the first that works is used from then on.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LIB = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$g = [System.Speech.Synthesis.VoiceGender]$env:SB_GENDER
try { $s.SelectVoiceByHints($g, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, (New-Object System.Globalization.CultureInfo($env:SB_LANG))) } catch { try { $s.SelectVoiceByHints($g) } catch { } }
$s.Rate = [int]$env:SB_RATE
`;
// method 1: no files at all - the sound comes back as text on the screen of the helper and is decoded here
const PS_STREAM = LIB + `
$ms = New-Object System.IO.MemoryStream
$s.SetOutputToWaveStream($ms)
$s.Speak($env:SB_TEXT)
$s.SetOutputToNull()
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
$s.Dispose()
`;
// method 2: through a temporary file
const PS_FILE = LIB + `
$s.SetOutputToWaveFile($env:SB_OUT)
$s.Speak($env:SB_TEXT)
$s.Dispose()
`;
// method 3: the older Windows speech scripting (works when PowerShell is restricted)
const VBS = `
Dim sh, v, f, vs
Set sh = CreateObject("WScript.Shell")
Set v = CreateObject("SAPI.SpVoice")
Set f = CreateObject("SAPI.SpFileStream")
On Error Resume Next
Set vs = v.GetVoices("Gender=" & sh.ExpandEnvironmentStrings("%SB_GENDER%") & ";Language=4009")
If vs.Count = 0 Then Set vs = v.GetVoices("Gender=" & sh.ExpandEnvironmentStrings("%SB_GENDER%"))
If vs.Count > 0 Then Set v.Voice = vs.Item(0)
On Error GoTo 0
v.Rate = CInt(sh.ExpandEnvironmentStrings("%SB_RATE%"))
f.Open sh.ExpandEnvironmentStrings("%SB_OUT%"), 3
Set v.AudioOutputStream = f
v.Speak sh.ExpandEnvironmentStrings("%SB_TEXT%"), 0
f.Close
`;

const tmp = ext => path.join(os.tmpdir(), 'sb-speech-' + crypto.randomBytes(6).toString('hex') + ext);
const clixml = t => /#< CLIXML/.test(t) ? (t.match(/<S S="Error">([\s\S]*?)<\/S>/g) || []).map(x => x.replace(/<[^>]+>/g, '')).join(' ').replace(/_x000D__x000A_/g, ' ').trim() || t : t;

function run(cmd, args, env, ms = 25000) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], er = []; p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => er.push(d));
    const t = setTimeout(() => { p.kill(); reject(new Error('timed out after ' + ms / 1000 + ' s')); }, ms);
    p.on('error', e => { clearTimeout(t); reject(new Error(e.code === 'ENOENT' ? cmd + ' was not found' : e.message)); });
    p.on('close', code => { clearTimeout(t); resolve({ code, out: Buffer.concat(out), err: clixml(Buffer.concat(er).toString('utf8').trim()) }); });
  });
}
const psArgs = script => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
const isWav = b => b && b.length > 1000 && b.slice(0, 4).toString() === 'RIFF';
// speed: 1.0 = Windows normal (0); each 0.1 slower is one step slower (0.8 -> -2). Range -5..+2
const sapiRate = r => Math.max(-5, Math.min(2, Math.round((r - 1) * 10)));
const env = ({ text, gender, lang, rate }, out = '') => ({ SB_TEXT: text, SB_GENDER: gender === 'male' ? 'Male' : 'Female', SB_LANG: lang, SB_RATE: String(sapiRate(rate)), SB_OUT: out });
const why = r => `exit ${r.code}${r.err ? ': ' + r.err.slice(0, 160) : ''}`;

const METHODS = [
  { name: 'Windows voice (PowerShell, in memory)', run: async a => {
    const r = await run('powershell.exe', psArgs(PS_STREAM), env(a));
    const b = Buffer.from(r.out.toString('utf8').trim(), 'base64'); if (r.code === 0 && isWav(b)) return b; throw new Error(why(r) + (r.code === 0 ? ' (empty sound)' : '')); } },
  { name: 'Windows voice (PowerShell, file)', run: async a => {
    const o = tmp('.wav'); try { const r = await run('powershell.exe', psArgs(PS_FILE), env(a, o));
      let b = null; try { b = fs.readFileSync(o); } catch (e) {} if (r.code === 0 && isWav(b)) return b; throw new Error(why(r) + (b ? ` (sound file only ${b.length} bytes)` : ' (no sound file made)')); }
    finally { try { fs.unlinkSync(o); } catch (e) {} } } },
  { name: 'Windows voice (speech script)', run: async a => {
    const o = tmp('.wav'), v = tmp('.vbs'); fs.writeFileSync(v, VBS);
    try { const r = await run('cscript.exe', ['//nologo', v], env(a, o)); let b = null; try { b = fs.readFileSync(o); } catch (e) {}
      if (r.code === 0 && isWav(b)) return b; throw new Error(why(r) + (b ? ` (sound file only ${b.length} bytes)` : ' (no sound file made)')); }
    finally { for (const f of [o, v]) try { fs.unlinkSync(f); } catch (e) {} } } },
  { name: 'eSpeak NG (optional, in the tools folder)', run: async a => {
    const exe = [path.join(__dirname, '..', 'tools', 'espeak-ng', 'espeak-ng.exe'), 'espeak-ng', 'espeak'].find(x => !path.isAbsolute(x) || fs.existsSync(x));
    const r = await run(exe, ['-v', 'en-in', '-s', String(Math.round(175 * a.rate)), '--stdout', a.text], {}); if (r.code === 0 && isWav(r.out)) return r.out; throw new Error(why(r)); } },
];

// default engine: tries every method until one works. Returns { wav, method }.
async function windowsEngine(a, st) {
  const order = st.good ? [st.good, ...METHODS.filter(m => m !== st.good)] : METHODS, errors = [];
  for (const m of order) {
    try { const b = await m.run(a); st.good = m; st.last = { ok: true, method: m.name, at: Date.now() }; return b; }
    catch (e) { errors.push(`${m.name}: ${e.message}`); }
  }
  st.last = { ok: false, errors, at: Date.now() };
  throw new Error('No voice method worked on this PC. ' + errors.join(' | '));
}

function create(engine) {
  const st = { good: null, last: null };
  const eng = engine === undefined ? (process.platform === 'win32' ? a => windowsEngine(a, st) : null) : engine;
  const cache = new Map(), inflight = new Map();   // key -> Buffer / Promise
  const available = () => !!eng;

  function clean({ text, gender, lang, rate }) {
    text = String(text || '').trim().replace(/\s+/g, ' ');
    if (!text || text.length > 300 || /[\u0000-\u001f\u007f]/.test(text)) throw Object.assign(new Error('Bad text'), { status: 400 });
    gender = gender === 'male' ? 'male' : 'female';
    lang = /^[a-z]{2}-[A-Z]{2}$/.test(lang || '') ? lang : 'en-IN';
    rate = Number(rate); rate = Number.isFinite(rate) ? Math.min(1.2, Math.max(0.5, Math.round(rate * 20) / 20)) : 0.8;
    return { text, gender, lang, rate };
  }

  async function wav(args) {
    if (!eng) throw Object.assign(new Error('Voice is not available on this PC'), { status: 501 });
    const a = clean(args), key = crypto.createHash('sha1').update(JSON.stringify(a)).digest('hex');
    if (cache.has(key)) return cache.get(key);
    if (!inflight.has(key)) inflight.set(key, eng(a).then(b => {
      cache.set(key, b); if (cache.size > 300) cache.delete(cache.keys().next().value); inflight.delete(key); return b;
    }, e => { inflight.delete(key); throw e; }));
    return inflight.get(key);
  }

  // one real test sentence: used when the program starts and by test-voice.bat, so a problem is visible in the black window
  async function selfTest(args = {}) {
    const t0 = Date.now();
    try { const b = await wav({ text: args.text || 'Token number 1 2 is ready. Please collect your order at Counter 3.', gender: args.gender, lang: args.lang, rate: args.rate });
      return { ok: true, method: st.last && st.last.method, ms: Date.now() - t0, bytes: b.length, wav: b };
    } catch (e) { return { ok: false, error: e.message, ms: Date.now() - t0 }; }
  }
  return { available, wav, selfTest, diag: () => ({ available: available(), last: st.last }) };
}

// plays a sound file on the kitchen PC's own speakers (Windows), one after the other
function playOnPc(buf) {
  if (process.platform !== 'win32') return Promise.reject(new Error('only on Windows'));
  const f = tmp('.wav'); fs.writeFileSync(f, buf);
  return run('powershell.exe', psArgs(`(New-Object System.Media.SoundPlayer $env:SB_OUT).PlaySync()`), { SB_OUT: f }, 60000)
    .then(r => { if (r.code !== 0) throw new Error(why(r)); }).finally(() => { try { fs.unlinkSync(f); } catch (e) {} });
}

module.exports = { create, playOnPc };
