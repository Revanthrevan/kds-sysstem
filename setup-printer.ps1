# Adds the "SmashKDS" printer on the PC that runs BOTH Petpooja and Smash Board. Safe to run again. Other printers are not changed.
$ErrorActionPreference = 'Stop'
$printer = 'SmashKDS'; $driver = 'Generic / Text Only'; $address = '127.0.0.1'; $kotPort = 9100
$portName = "SmashBoard_${address}_$kotPort"

try {
  # No SNMP: Smash Board does not answer printer status questions, and Windows would show the printer as offline and hold every KOT.
  if (-not (Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue)) {
    Add-PrinterPort -Name $portName -PrinterHostAddress $address -PortNumber $kotPort
  }
  if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $driver }
  if (Get-Printer -Name $printer -ErrorAction SilentlyContinue) { Set-Printer -Name $printer -PortName $portName -DriverName $driver }
  else { Add-Printer -Name $printer -DriverName $driver -PortName $portName }
} catch {
  Write-Host "The printer could not be added: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
Write-Host "Printer $printer is ready." -ForegroundColor Green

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
Write-Host 'Then, in Petpooja: close and open it again, and choose SmashKDS for KOT (not Bill). Keep the paper printer as well.'
