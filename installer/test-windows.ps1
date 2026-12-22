# Installs SmashBoard-Setup.exe on a real Windows PC and follows one KOT from the Windows printer to the kitchen board.
$ErrorActionPreference = 'Stop'
$setup = (Resolve-Path "$PSScriptRoot\..\dist\SmashBoard-Setup.exe").Path
$app = "$env:ProgramFiles\Smash Board"; $data = "$env:ProgramData\SmashBoard"; $base = 'http://127.0.0.1:3100'
function Check($what, $ok) { if ($ok) { Write-Host "ok    $what" } else { Write-Host "FAIL  $what"; Get-Content "$data\smashboard.log" -ErrorAction SilentlyContinue; exit 1 } }
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { try { if (& $test) { return $true } } catch {}; Start-Sleep -Milliseconds 500 }; return $false }
function Install($arguments) { (Start-Process $setup -ArgumentList $arguments -Wait -PassThru).ExitCode }
function Up { (Invoke-RestMethod "$base/ping" -TimeoutSec 2).kds }

Check 'a missing PIN is refused' ((Install '/S') -eq 3)
Check 'installs' ((Install '/S /PIN=246810 /PRINTER=Dosa KDS') -eq 0)
$p = Get-Printer -Name 'Dosa KDS'; $port = Get-PrinterPort -Name $p.PortName
Check 'printer has the chosen name and the text driver' ($p.DriverName -eq 'Generic / Text Only')
Check 'printer sends to this PC, raw 9100, SNMP off' ($port.PrinterHostAddress -eq '127.0.0.1' -and $port.PortNumber -eq 9100 -and -not $port.SNMPEnabled)
Check 'starts with Windows' ((Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run').SmashBoard -like '*SmashBoard.exe*')
Check 'firewall rule for the local network only' ((Get-NetFirewallRule -DisplayName 'Smash Board' | Get-NetFirewallAddressFilter).RemoteAddress -eq 'LocalSubnet')
$self = Until 15 { Up }
Write-Host "info  started by the installer itself: $self"
if (-not $self) { Start-Process "$app\SmashBoard.exe" '/startup' }      # a build machine has no normal desktop
Check 'the board answers' (Until 30 { Up })
$token = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token
$auth = @{ Authorization = "Bearer $token" }
Check 'the chosen PIN opens Settings' ([bool]$token)
Check 'the PIN is not in the log' (-not (Select-String -Path "$data\smashboard.log" -Pattern '246810' -Quiet))

'SMASH BOARD PRINTER TEST' | Out-Printer -Name 'Dosa KDS'
Check 'a Windows test print arrives' (Until 40 { (Invoke-RestMethod "$base/api/screens" -Headers $auth).last_print.result -eq 'not_kot' })
"Running Table`r`n22/12/26 10:04`r`nKOT - 5`r`nDine In`r`nTable No: 1`r`nItem`r`nSpecial`r`nNote`r`nQty.`r`nButter Masala`r`nDosa (Classic)`r`n[Note] Dry`r`n2" | Out-Printer -Name 'Dosa KDS'
Check 'a KOT printed in Windows becomes an order' (Until 40 { (Invoke-RestMethod "$base/api/screens" -Headers $auth).kots_today -eq 1 })
$item = (Invoke-RestMethod "$base/api/production").unmapped
Check 'the item and quantity are right' ($item.raw_name -eq 'Butter Masala Dosa (Classic)' -and $item.qty -eq 2)

$old = (Get-Process node | Where-Object Path -eq "$app\node.exe").Id
Stop-Process -Id $old -Force
Check 'restarts by itself after a crash' (Until 30 { (Up) -and (Get-Process node | Where-Object Path -eq "$app\node.exe").Id -ne $old })
Check 'installs again as an update' ((Install '/S') -eq 0)
if (-not (Until 15 { Up })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'the update keeps orders and the PIN' (Until 30 { $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token; (Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $t" }).kots_today -eq 1 })
Check 'the update keeps the printer name' ([bool](Get-Printer -Name 'Dosa KDS' -ErrorAction SilentlyContinue) -and -not (Get-Printer -Name 'SmashKDS' -ErrorAction SilentlyContinue))

Start-Process "$app\Uninstall.exe" -ArgumentList '/S' -Wait
Check 'uninstall removes the program and the printer' (Until 40 { -not (Test-Path "$app\node.exe") -and -not (Get-Printer -Name 'Dosa KDS' -ErrorAction SilentlyContinue) })
Check 'uninstall keeps the orders' (Test-Path "$data\smash.db")

# moving over from the start.bat version
New-Item -ItemType Directory "$env:TEMP\old smash\data" -Force | Out-Null
Copy-Item "$data\smash.db*" "$env:TEMP\old smash\data"; Remove-Item $data -Recurse -Force
Check 'brings over an old folder' ((Install "/S /OLD=$env:TEMP\old smash") -eq 0)
if (-not (Until 15 { Up })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'the old orders and PIN work' (Until 30 { $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token; (Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $t" }).kots_today -eq 1 })
Write-Host 'All installer checks passed.'
