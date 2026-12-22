// Sends the exact bytes Petpooja printed to a physical printer on this PC.
// Modes: 'receipt' = raw bytes to a Windows printer (thermal / Epson, byte for byte),
//        'office'  = the text through the normal Windows driver (laser / inkjet),
//        'network' = raw bytes to a network printer (host:9100).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const net = {};   // test hook: rawprint.net.send replaces the TCP sender
const printers = require('./printers');
const { toText } = require('./kot');

const IS_WIN = process.platform === 'win32';
const CUT = Buffer.from([0x1d, 0x56, 0x42, 0x00]);       // GS V 66 0: feed to cutter and partial cut

// Raw spooler job via winspool.drv (datatype RAW): the driver does not touch the bytes.
const PS_RAW = `param([string]$Printer,[string]$File)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class RawPrn {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool StartDocPrinter(IntPtr h, int l, [In] DOCINFO d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static string Send(string printer, byte[] data) {
    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "Cannot open printer '" + printer + "' (error " + Marshal.GetLastWin32Error() + ")";
    try {
      var di = new DOCINFO { pDocName = "KDS KOT", pDataType = "RAW" };
      if (!StartDocPrinter(h, 1, di)) return "StartDoc failed (error " + Marshal.GetLastWin32Error() + ")";
      StartPagePrinter(h); int w; bool ok = WritePrinter(h, data, data.Length, out w); EndPagePrinter(h); EndDocPrinter(h);
      return ok && w == data.Length ? "OK" : "Write failed (error " + Marshal.GetLastWin32Error() + ")";
    } finally { ClosePrinter(h); }
  }
}
'@
$r = [RawPrn]::Send($Printer, [System.IO.File]::ReadAllBytes($File)); if ($r -ne 'OK') { [Console]::Error.WriteLine($r); exit 1 }`;

const run = (cmd, args, ms = 15000) => new Promise((resolve, reject) =>
  execFile(cmd, args, { timeout: ms, windowsHide: true }, (e, out, err) => e ? reject(new Error((err || e.message).toString().trim().split('\n')[0])) : resolve(String(out))));

// the printer Windows uses when nothing else is chosen (Settings > Printers & scanners > Set as default)
async function defaultPrinter() {
  try {
    if (IS_WIN) { const out = await run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Printer | Where-Object { $_.Default }).Name']); return out.trim(); }
    const m = (await run('lpstat', ['-d'])).match(/:\s*(.+)$/m); return m ? m[1].trim() : '';
  } catch (e) { return ''; }
}

async function listPrinters() {
  try {
    if (IS_WIN) {
      const out = await run('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Printer | Select-Object Name,Default | ConvertTo-Json -Compress']);
      const j = JSON.parse(out || '[]'); return (Array.isArray(j) ? j : [j]).map(p => ({ name: p.Name, default: !!p.Default }));
    }
    const out = await run('lpstat', ['-e']); return out.split('\n').map(s => s.trim()).filter(Boolean).map(name => ({ name, default: false }));
  } catch (e) { return []; }
}

// the bytes that go to the printer: exactly the captured job, plus feed and cut when asked and not already present
function prepare(raw, cfg) {
  let b = Buffer.from(raw);
  if (cfg.mode === 'receipt' && cfg.cut !== false && !b.includes(Buffer.from([0x1d, 0x56])) && !b.includes(Buffer.from([0x1b, 0x6d])) && !b.includes(Buffer.from([0x1b, 0x69])))
    b = Buffer.concat([b, Buffer.from('\n\n\n\n'), CUT]);
  return b;
}

async function sendRaw(cfg, raw, { kotPort = 9100, spooler } = {}) {
  if (!raw || !raw.length) throw new Error('Nothing to print');
  if (cfg.mode === 'network') {
    const host = String(cfg.host || '').trim(), port = Number(cfg.port) || 9100;
    if (!host) throw new Error('Enter the printer address first');
    if (printers.isSelf(host, port, kotPort)) throw new Error('That address is this PC\'s own KOT listener. It would come back as a new order.');
    const r = await (net.send || printers.sendTcp)(`${host}:${port}`, prepare(raw, { ...cfg, mode: 'receipt' }), { timeoutMs: 4000, retries: 1 });
    if (!r.ok) throw new Error(r.error || 'Printer did not accept the job');
    return { ok: true };
  }
  const name = String(cfg.printer || '').trim() || (spooler ? 'default' : await defaultPrinter());
  if (!name) throw new Error('No default printer on this PC. In Windows: Settings > Printers & scanners > choose the KOT printer > Set as default.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kds-'));
  try {
    if (cfg.mode === 'office') {
      const f = path.join(dir, 'kot.txt'); fs.writeFileSync(f, toText(raw).replace(/\n{3,}/g, '\n\n').replace(/\n/g, '\r\n'), 'utf8');
      if (spooler) { await spooler('office', name, f); return { ok: true }; }
      if (IS_WIN) await run('powershell.exe', ['-NoProfile', '-Command', 'Get-Content -LiteralPath $args[0] -Raw | Out-Printer -Name $args[1]', f, name]);   // args via execFile: no shell quoting issues
      else await run('lp', ['-d', name, f]);
      return { ok: true };
    }
    const f = path.join(dir, 'kot.bin'); fs.writeFileSync(f, prepare(raw, cfg));
    if (spooler) { await spooler('receipt', name, f); return { ok: true }; }
    if (IS_WIN) {
      const ps = path.join(dir, 'raw.ps1'); fs.writeFileSync(ps, PS_RAW);
      await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps, '-Printer', name, '-File', f]);
    } else await run('lp', ['-d', name, '-o', 'raw', f]);
    return { ok: true };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { net, defaultPrinter, listPrinters, sendRaw, prepare, PS_RAW };
