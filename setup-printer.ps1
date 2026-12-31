# Adds the KOT printer that Petpooja prints to. Safe to run again. Other printers are not changed.
# It sends to Smash Board on this PC, or on the main PC when this is a second POS (-Address). Without -Name / -Address it uses what the installer saved.
# -NoTest: only add it (the installer starts the program afterwards). -Remove: take it away again (uninstall).
param([string]$Name, [string]$Address, [switch]$NoTest, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$saved = Get-ItemProperty 'HKLM:\Software\SmashBoard' -ErrorAction SilentlyContinue
if (-not $Name) { $Name = if ($saved.Printer) { $saved.Printer } else { 'SmashKDS' } }
if (-not $Address) { $Address = if ($saved.Main) { $saved.Main } else { '127.0.0.1' } }
$printer = $Name; $driver = 'Generic / Text Only'; $kotPort = 9100; $second = $Address -ne '127.0.0.1'
$portName = "SmashBoard_${address}_$kotPort"

if ($Remove) {
  # only a printer that points at Smash Board, never someone else's printer with the same name
  Get-Printer -Name $printer -ErrorAction SilentlyContinue | Where-Object PortName -like 'SmashBoard_*' | Remove-Printer
  # Through WMI: Remove-PrinterPort often fails with "the printer name is invalid". Windows can also hold a port for a moment after its printer is gone.
  for ($i = 0; $i -lt 15; $i++) {
    $ports = @(Get-CimInstance Win32_TCPIPPrinterPort -ErrorAction SilentlyContinue | Where-Object Name -like 'SmashBoard_*')
    if (-not $ports) { break }
    foreach ($p in $ports) { try { Remove-CimInstance $p } catch { $why = "$($p.Name): $($_.Exception.Message)" } }
    Start-Sleep -Seconds 1
  }
  if ($ports) { Write-Host "Windows kept an unused printer port. $why" }
  exit 0
}

try {
  # No SNMP: Smash Board does not answer printer status questions, and Windows would show the printer as offline and hold every KOT.
  if (-not (Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue)) {
    Add-PrinterPort -Name $portName -PrinterHostAddress $address -PortNumber $kotPort
  }
  if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $driver }
  $existing = Get-Printer -Name $printer -ErrorAction SilentlyContinue
  if ($existing -and $existing.DriverName -ne $driver) { throw "A different printer is already called $printer. Choose another name." }
  if ($existing) { Set-Printer -Name $printer -PortName $portName }
  else { Add-Printer -Name $printer -DriverName $driver -PortName $portName }
} catch {
  Write-Host "The printer could not be added: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
Write-Host "Printer $printer is ready." -ForegroundColor Green
if ($NoTest) { exit 0 }

$client = New-Object System.Net.Sockets.TcpClient
try { $client.Connect($address, $kotPort); $running = $true } catch { $running = $false } finally { $client.Close() }
if (-not $running) {
  if ($second) { Write-Host "The main PC ($Address) does not answer. Check that it is on, that Smash Board runs there, and that both PCs are on the same network." -ForegroundColor Yellow }
  else { Write-Host 'Smash Board is not running. Start it, then run this again to test the printer.' -ForegroundColor Yellow }
  exit 1
}

'SMASH BOARD PRINTER TEST' | Out-Printer -Name $printer
Write-Host ''
Write-Host 'A test print was sent. Within a few seconds Smash Board > Settings > Screens & Connection > Last print received should say:'
Write-Host '  The connection works, but this print was not a KOT'
Write-Host ''
Write-Host "Then, in Petpooja: close and open it again, and choose $printer for KOT (not Bill). Keep the paper printer as well."
