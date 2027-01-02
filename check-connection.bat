@echo off
title Smash Board - connection check
rem Finds where a KOT gets lost between Petpooja on this PC and Smash Board (on this PC, or on the main PC). Changes no settings.
set "SB_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:SB_SELF); & ([scriptblock]::Create($t.Substring($t.IndexOf('#POWER' + 'SHELL#'))))"
if not defined SB_NOPAUSE pause
exit /b
#POWERSHELL#
$ErrorActionPreference = 'Continue'
$data = "$env:ProgramData\SmashBoard"; $captures = "$data\captures"; $kotPort = 9100
$billSeconds = if ($env:SB_BILL_SECONDS) { [int]$env:SB_BILL_SECONDS } else { 120 }
$saved = Get-ItemProperty 'HKLM:\Software\SmashBoard' -ErrorAction SilentlyContinue; $printer = $saved.Printer
$second = [bool]$saved.Main; $relay = $null      # a second POS: the program on this PC hands its KOTs to the main PC
$main = ''; function FindMain { try { $script:relay = Invoke-RestMethod 'http://127.0.0.1:3100/ping' -TimeoutSec 5; $script:main = $relay.main } catch { $script:relay = $null } }
if ($second) { $end = (Get-Date).AddSeconds(30); do { FindMain; if (-not $main) { Start-Sleep 1 } } while (-not $main -and (Get-Date) -lt $end) }
$where = if ($second) { "the main PC ($(if ($main) { $main } else { 'not found' }))" } else { 'this PC' }
if (-not $printer) { $printer = 'SmashKDS' }
$lines = New-Object System.Collections.ArrayList
function Say($text, $color = 'Gray') { Write-Host $text -ForegroundColor $color; [void]$lines.Add($text) }
function Arrived { if ($second) { try { return [int](Invoke-RestMethod "http://${main}:3100/ping" -TimeoutSec 5).prints } catch { return 0 } }
  @(Get-ChildItem $captures -Filter *.bin -ErrorAction SilentlyContinue).Count }      # Smash Board keeps a copy of every print it receives
function WaitArrival($before, $seconds) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if ((Arrived) -gt $before) { return $true }; Start-Sleep -Milliseconds 300 }; return $false }
function Counts { $h = @{}; Get-CimInstance Win32_PerfRawData_Spooler_PrintQueue -ErrorAction SilentlyContinue | Where-Object Name -ne '_Total' | ForEach-Object { $h[$_.Name] = [int]$_.TotalJobsPrinted }; $h }
function Finish($verdict) {
  Say ''; Say "RESULT: $verdict" 'Yellow'
  $file = Join-Path ([Environment]::GetFolderPath('Desktop')) 'SmashBoard-check.txt'
  try { $lines | Set-Content $file -Encoding UTF8; Write-Host "Saved on the desktop: SmashBoard-check.txt" } catch {}
}

Say "Smash Board connection check  $(Get-Date -Format 'dd/MM/yyyy HH:mm')" 'White'
Say "PC: $env:COMPUTERNAME   IP: $((Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object IPAddress -notmatch '^(127|169\.254)\.').IPAddress -join ', ')"

$up = $false; if (-not $second -or $main) { try { $up = [bool](Invoke-RestMethod "http://$(if ($second) { $main } else { '127.0.0.1' }):3100/ping" -TimeoutSec 5).kds } catch {} }
Say "1. Smash Board running on ${where}: $(if ($up) { 'YES' } else { 'NO' })"
foreach ($c in @(Get-NetTCPConnection -State Listen -LocalPort $kotPort -ErrorAction SilentlyContinue)) {
  $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
  Say "   port $kotPort is held by $($p.ProcessName) at $($c.LocalAddress)  $($p.Path)"
}
if ($relay) { Say "   KOTs kept on this PC until the main PC answers: $($relay.waiting)" }
if ($second -and -not $relay) { Finish 'Smash Board is not running on this PC. Start it from the Start menu, then run this check again.'; return }
if (-not $up -and $second) { Finish 'The main PC was not found. Check that it is on, that Smash Board runs there, and that both PCs are on the same network. KOTs are kept until it answers.'; return }
if (-not $up) { Finish 'Smash Board is not running on this PC. Start it from the Start menu, then run this check again.'; return }

$n = Arrived
try {
  $client = New-Object System.Net.Sockets.TcpClient; $client.Connect('127.0.0.1', $kotPort)
  $bytes = [Text.Encoding]::ASCII.GetBytes("SMASH BOARD DIRECT TEST`r`n"); $client.GetStream().Write($bytes, 0, $bytes.Length); $client.Close()
} catch { Say "   $($_.Exception.Message)" }
$direct = WaitArrival $n $(if ($second) { 20 } else { 6 })
Say "2. Direct test reached Smash Board: $(if ($direct) { 'YES' } else { 'NO' })"
if (-not $direct) { Finish "Port $kotPort on this PC does not lead to Smash Board (another program or a security program is in the way)."; return }

$q = Get-Printer -Name $printer -ErrorAction SilentlyContinue
if (-not $q) { Finish "The Windows printer $printer does not exist. Open 'Set up KOT printer' in the Start menu."; return }
$port = Get-PrinterPort -Name $q.PortName -ErrorAction SilentlyContinue
Say "   printer $printer  driver: $($q.DriverName)  status: $($q.PrinterStatus)  waiting jobs: $($q.JobCount)"
Say "   sends to: $($port.PrinterHostAddress):$($port.PortNumber)  SNMP: $($port.SNMPEnabled)"
$n = Arrived
'SMASH BOARD PRINTER TEST' | Out-Printer -Name $printer
$windows = WaitArrival $n 25
Say "3. Windows print through $printer reached Smash Board: $(if ($windows) { 'YES' } else { 'NO' })"
if (-not $windows) {
  Get-PrintJob -PrinterName $printer -ErrorAction SilentlyContinue | ForEach-Object { Say "   stuck: $($_.DocumentName)  $($_.JobStatus)" }
  Finish "Windows does not deliver what is printed to $printer."; return
}

Start-Sleep -Seconds 2                       # let the end of the test print go by
$n = Arrived; $before = Counts
Write-Host ''
Write-Host "NOW: make ONE new Masala Dosa bill in Petpooja on THIS PC, as usual. Waiting up to $billSeconds seconds..." -ForegroundColor Cyan
$kot = WaitArrival $n $billSeconds
Start-Sleep -Seconds 4
$after = Counts; if ($second -and -not ($after[$printer] -gt [int]$before[$printer])) { $kot = $false }   # the other POS printed, not this one
Say "4. Petpooja's KOT reached Smash Board: $(if ($kot) { 'YES' } else { 'NO' })"
$used = @($after.Keys | Where-Object { $after[$_] -gt [int]$before[$_] } | Sort-Object)
Say "   Windows printers used on this PC during the bill: $(if ($used) { $used -join ', ' } else { 'none' })"
if ($kot) {
  if (-not $second) { Get-Content "$data\smashboard.log" -Tail 3 -ErrorAction SilentlyContinue | ForEach-Object { Say "   log: $_" } }
  if ($second) { Finish 'The KOT arrives on the main PC. If it is not on the board, look there at Settings > Screens & Connection > Last print received.' }
  else { Finish 'The KOT arrives. If the line above says Ignored, it also says why.' }
} elseif ($used -contains $printer) { Finish "Petpooja printed to $printer, but the print did not reach Smash Board."
} elseif ($used) { Finish "Petpooja did not use $printer for this bill. It printed to: $($used -join ', ')."
} else { Finish 'Nothing was printed by this PC. The KOT is printed by another PC, so the SmashKDS printer has to be set up there.' }
