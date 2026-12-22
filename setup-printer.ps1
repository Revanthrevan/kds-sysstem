# Adds the KOT printer (named "SmashKDS" unless -Name says otherwise) on the PC that runs BOTH Petpooja and Smash Board. Safe to run again. Other printers are not changed.
# -NoTest: only add it (the installer starts the program afterwards). -Remove: take it away again (uninstall).
param([string]$Name = 'SmashKDS', [switch]$NoTest, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$printer = $Name; $driver = 'Generic / Text Only'; $address = '127.0.0.1'; $kotPort = 9100
$portName = "SmashBoard_${address}_$kotPort"

if ($Remove) {
  # only a printer that points at Smash Board, never someone else's printer with the same name
  Get-Printer -Name $printer -ErrorAction SilentlyContinue | Where-Object PortName -eq $portName | Remove-Printer
  Start-Sleep -Seconds 1
  Remove-PrinterPort -Name $portName -ErrorAction SilentlyContinue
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
  Write-Host 'Smash Board is not running. Double-click start.bat, then run this again to test the printer.' -ForegroundColor Yellow
  exit 1
}

'SMASH BOARD PRINTER TEST' | Out-Printer -Name $printer
Write-Host ''
Write-Host 'A test print was sent. Within a few seconds the black Smash Board window should say:'
Write-Host '  Ignored a print ... The connection works, but this print was not a KOT'
Write-Host ''
Write-Host "Then, in Petpooja: close and open it again, and choose $printer for KOT (not Bill). Keep the paper printer as well."
