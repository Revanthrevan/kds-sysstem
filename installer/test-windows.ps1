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
Check 'a KOT printed in Windows becomes an order' (Until 40 { (Invoke-RestMethod "$base/api/screens" -Headers $auth).kots_today -ge 1 })
$item = (Invoke-RestMethod "$base/api/production").unmapped
Check 'the item and quantity are right' ($item.raw_name -eq 'Butter Masala Dosa (Classic)' -and $item.qty -eq 2)

# the connection check: a KOT that arrives, one that goes to another printer, one printed by another PC, and a blocked port
$env:SB_NOPAUSE = '1'
function RunCheck($seconds, [scriptblock]$bill) {
  $env:SB_BILL_SECONDS = $seconds
  $job = if ($bill) { Start-Job { param($code) Start-Sleep 22; & ([scriptblock]::Create($code)) } -ArgumentList $bill.ToString() }
  $text = (& cmd /c "`"$app\check-connection.bat`" 2>&1") -join "`n"; if ($job) { Remove-Job $job -Force }
  Write-Host $text; return $text
}
Check 'connection check: KOT arrives' ((RunCheck 45 { "KOT - 6`r`nDine In`r`nItem`r`nSpecial`r`nNote`r`nQty.`r`nPlain Dosa`r`n--`r`n1" | Out-Printer -Name 'Dosa KDS' }) -match 'RESULT: The KOT arrives')
Add-PrinterPort -Name 'C:\Windows\Temp\paper.txt'; Add-Printer -Name 'Paper' -DriverName 'Generic / Text Only' -PortName 'C:\Windows\Temp\paper.txt'
Check 'connection check: names the printer that was used instead' ((RunCheck 35 { 'KOT - 7' | Out-Printer -Name 'Paper' }) -match 'did not use Dosa KDS for this bill. It printed to: Paper')
Check 'connection check: nothing printed on this PC' ((RunCheck 5) -match 'Nothing was printed by this PC')
Get-CimInstance Win32_Printer -Filter "Name='Dosa KDS'" | Invoke-CimMethod -MethodName Pause | Out-Null
Check 'connection check: Windows holds the print' ((RunCheck 5) -match 'Windows does not deliver')
Get-PrintJob -PrinterName 'Dosa KDS' | Remove-PrintJob; Get-CimInstance Win32_Printer -Filter "Name='Dosa KDS'" | Invoke-CimMethod -MethodName Resume | Out-Null

$old = (Get-Process node | Where-Object Path -eq "$app\node.exe").Id
Stop-Process -Id $old -Force
Check 'restarts by itself after a crash' (Until 30 { (Up) -and (Get-Process node | Where-Object Path -eq "$app\node.exe").Id -ne $old })
Check 'installs again as an update' ((Install '/S') -eq 0)
if (-not (Until 15 { Up })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'the update keeps orders and the PIN' (Until 30 { $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token; (Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $t" }).kots_today -ge 1 })
Check 'the update keeps the printer name' ([bool](Get-Printer -Name 'Dosa KDS' -ErrorAction SilentlyContinue) -and -not (Get-Printer -Name 'SmashKDS' -ErrorAction SilentlyContinue))

# updating by itself: this machine plays the download page, with a newer version, then one that cannot start, then a damaged download
$site = New-Item -ItemType Directory -Force "$env:TEMP\updates"
function Publish($version, $file, $sha) { Copy-Item $file "$site\SmashBoard-Setup.exe" -Force; if (-not $sha) { $sha = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower() }; [IO.File]::WriteAllText("$site\latest.json", "{`"version`":`"$version`",`"sha256`":`"$sha`"}") }
$web = Start-Process python -ArgumentList '-m', 'http.server', '8099', '--bind', '127.0.0.1', '--directory', "`"$site`"" -PassThru -WindowStyle Hidden
Set-ItemProperty 'HKLM:\Software\SmashBoard' UpdateFrom 'http://127.0.0.1:8099'
function Result { Get-Content "$app\update.json" -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json }
function Update { $before = (Result).at; $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token
  Invoke-RestMethod "$base/api/updates/install" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ Authorization = "Bearer $t" } | Out-Null
  $done = Until 300 { $r = Result; $r.at -ne $before -and $r.state -ne 'installing' -and (Get-ScheduledTask 'Smash Board Update').State -ne 'Running' }; Write-Host "info  update: $(Get-Content "$app\update.json" -Raw)"; $done }
function Version { (Invoke-RestMethod "$base/ping" -TimeoutSec 3).version }
$task = New-Object -ComObject Schedule.Service; $task.Connect()
Check 'a normal Windows user may start the update, not change it' ($task.GetFolder('\').GetTask('Smash Board Update').GetSecurityDescriptor(4) -match '\(A;;0x1200a9;;;BU\)|\(A;;GRGX;;;BU\)|\(A;;FRFX;;;BU\)')
$here = Version
Publish '99.0.0' (Resolve-Path "$PSScriptRoot\..\dist\next\SmashBoard-Setup.exe").Path ('0' * 64)
Check 'a damaged download changes nothing' ((Update) -and (Result).state -eq 'failed' -and (Version) -eq $here)
Publish '99.0.0' (Resolve-Path "$PSScriptRoot\..\dist\next\SmashBoard-Setup.exe").Path
Check 'updates by itself to the new version' ((Update) -and (Result).state -eq 'done' -and (Until 20 { (Version) -eq '99.0.0' }))
$node = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object ExecutablePath -eq "$app\node.exe"
Check 'after the update it runs as the normal user, not as the system' ((Invoke-CimMethod -InputObject $node -MethodName GetOwner).User -ne 'SYSTEM')
Check 'the update kept the orders, the PIN and the printer' ((Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $((Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token)" }).kots_today -ge 1 -and [bool](Get-Printer -Name 'Dosa KDS'))
Publish '99.0.1' (Resolve-Path "$PSScriptRoot\..\dist\broken\SmashBoard-Setup.exe").Path
Check 'a new version that cannot start is taken back' ((Update) -and (Result).state -eq 'failed' -and -not (Result).retry -and (Until 60 { (Version) -eq '99.0.0' }))
Check 'nothing is left over from updating' (-not (Test-Path "$app\update") -and -not (Test-Path "$app\previous"))
Stop-Process -Id $web.Id -Force

Start-Process "$app\Uninstall.exe" -ArgumentList '/S' -Wait
Check 'uninstall removes the update tasks' (Until 40 { -not (Get-ScheduledTask 'Smash Board *' -ErrorAction SilentlyContinue) })
Check 'uninstall removes the program and the printer' (Until 40 { -not (Test-Path "$app\node.exe") -and -not (Get-Printer -Name 'Dosa KDS' -ErrorAction SilentlyContinue) })
Check 'uninstall keeps the orders' (Test-Path "$data\smash.db")

# moving over from the start.bat version
New-Item -ItemType Directory "$env:TEMP\old smash\data" -Force | Out-Null
Copy-Item "$data\smash.db*" "$env:TEMP\old smash\data"; Remove-Item $data -Recurse -Force
Check 'brings over an old folder' ((Install "/S /OLD=$env:TEMP\old smash") -eq 0)
if (-not (Until 15 { Up })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'the old orders and PIN work' (Until 30 { $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token; (Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $t" }).kots_today -ge 1 })

# second POS: the main PC is played by a copy of the program on 127.0.0.2 (this machine has no second PC)
Check 'a second POS is refused when no Smash Board answers there' ((Install '/S /MAIN=192.0.2.1') -eq 7)
Check 'a second POS is refused when the address is this same PC' ((Install "/S /MAIN=$env:COMPUTERNAME") -eq 7)
Check 'a bad address is refused' ((Install '/S /MAIN=1.2.3.4;calc') -eq 3)
Check 'a refused change leaves the board running' (Up)
Copy-Item $app "$env:TEMP\main pc" -Recurse
Stop-Process -Name SmashBoard -Force; Start-Sleep 2
$env:DATA_DIR = "$env:TEMP\main data"; $env:HTTP_PORT = '3100'; $env:NEW_PIN = '975310'
& "$env:TEMP\main pc\node.exe" --no-warnings "$env:TEMP\main pc\installer\first-run.js" | Out-Host
function StartMain($address) { $env:DATA_DIR = "$env:TEMP\main data"; $env:HTTP_PORT = '3100'; $env:BIND_ADDRESS = $address
  Start-Process "$env:TEMP\main pc\node.exe" -ArgumentList '--no-warnings', 'server.js' -WorkingDirectory "$env:TEMP\main pc" -PassThru -WindowStyle Hidden
  $env:DATA_DIR = $env:HTTP_PORT = $env:NEW_PIN = $env:BIND_ADDRESS = $null }
$mainPc = StartMain '127.0.0.2'
Check 'the main PC runs' (Until 20 { (Invoke-RestMethod 'http://127.0.0.2:3100/ping' -TimeoutSec 2).kds })
$code = Install '/S /MAIN=127.0.0.2 /PRINTER=SmashKDS'; Write-Host "info  exit code $code"
Check 'installs as a second POS' ($code -eq 0)
if (-not (Until 15 { (Invoke-RestMethod "$base/ping" -TimeoutSec 2).relay })) { Start-Process "$app\SmashBoard.exe" '/startup' }
$main2 = 'http://127.0.0.2:3100'
Check 'the second POS has no board of its own and finds the main PC' (Until 40 { $p = Invoke-RestMethod "$base/ping" -TimeoutSec 2; $p.relay -and $p.main -eq '127.0.0.2' })
Check 'it starts with Windows, and nobody else can connect to it' ((Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run').SmashBoard -like '*SmashBoard.exe*' -and -not (Get-NetFirewallRule -DisplayName 'Smash Board' -ErrorAction SilentlyContinue) -and @(Get-NetTCPConnection -State Listen -LocalPort 3100, 9100 | Where-Object { $_.LocalAddress -notin '127.0.0.1', '127.0.0.2' }).Count -eq 0)
Check 'its icon opens the board of the main PC' ((Invoke-WebRequest "$base/?app=1" -UseBasicParsing).Content -match 'Smash Board' -and (Invoke-RestMethod "$base/api/state").outlet_name -eq (Invoke-RestMethod "$main2/api/state").outlet_name)
Check 'its old orders are kept' (Test-Path "$data\smash.db")
$port = Get-PrinterPort -Name (Get-Printer -Name 'SmashKDS').PortName
Check 'its printer sends to this same PC, an address that never changes' ($port.PrinterHostAddress -eq '127.0.0.1' -and $port.PortNumber -eq 9100 -and -not $port.SNMPEnabled)
$check = RunCheck 45 { "Counter No.1`r`nKOT - 88`r`nDine In`r`nItem`r`nSpecial`r`nNote`r`nQty.`r`nRava Dosa`r`n[Note] Less spicy`r`n3" | Out-Printer -Name 'SmashKDS' }
Check 'connection check: the KOT of a second POS arrives on the main PC' ($check -match 'RESULT: The KOT arrives on the main PC')
$item = (Invoke-RestMethod "$main2/api/production").unmapped
Check 'the main board shows the KOT of the second POS' ($item.raw_name -eq 'Rava Dosa' -and $item.qty -eq 3)
$setupLog = (& powershell -NoProfile -ExecutionPolicy Bypass -File "$app\setup-printer.ps1") -join "`n"
Check 'Set up KOT printer works on a second POS too' ((Get-Printer -Name 'SmashKDS').PortName -eq 'SmashBoard_127.0.0.1_9100' -and $setupLog -match 'A test print was sent')

# the main PC is off, a KOT is printed, and the main PC comes back with a different address
Stop-Process -Id $mainPc.Id -Force; Start-Sleep 2
Check 'connection check: says that the main PC is not there' ((RunCheck 5) -match 'RESULT: The main PC was not found')
"Counter No.1`r`nKOT - 89`r`nDine In`r`nItem`r`nSpecial`r`nNote`r`nQty.`r`nSet Dosa`r`n--`r`n4" | Out-Printer -Name 'SmashKDS'
Check 'a KOT printed meanwhile is kept' (Until 40 { (Invoke-RestMethod "$base/ping" -TimeoutSec 2).waiting -eq 1 })
Check 'an update of the second POS works while the main PC is off' ((Install '/S') -eq 0)
if (-not (Until 15 { (Invoke-RestMethod "$base/ping" -TimeoutSec 2).relay })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'and it stays a second POS with its KOT' (Until 40 { $p = Invoke-RestMethod "$base/ping" -TimeoutSec 2; $p.relay -and $p.waiting -eq 1 })
$lan = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -match '^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)').IPAddress | Select-Object -First 1
& powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\check-main.ps1" -Address auto -OwnToo; Check 'the installer finds no main PC when there is none' ($LASTEXITCODE -eq 1)
$mainPc = StartMain $lan
Check "the main PC has a new address ($lan)" (Until 20 { (Invoke-RestMethod "http://${lan}:3100/ping" -TimeoutSec 2).kds })
Check 'the second POS finds it there by itself and hands over the KOT' (Until 120 { @((Invoke-RestMethod "http://${lan}:3100/api/production").unmapped | Where-Object { $_.raw_name -eq 'Set Dosa' -and $_.qty -eq 4 }).Count -eq 1 -and (Invoke-RestMethod "$base/ping").waiting -eq 0 })
& powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\check-main.ps1" -Address auto -OwnToo; Check 'the installer finds the main PC without an address' ($LASTEXITCODE -eq 0)
Stop-Process -Id $mainPc.Id -Force; Start-Sleep 2
Check 'becomes the main PC again' ((Install '/S /MAIN=') -eq 0)
if (-not (Until 15 { Up })) { Start-Process "$app\SmashBoard.exe" '/startup' }
Check 'its own orders and PIN are back' (Until 30 { $t = (Invoke-RestMethod "$base/api/login" -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"246810"}').token; (Invoke-RestMethod "$base/api/screens" -Headers @{ Authorization = "Bearer $t" }).kots_today -ge 1 })
Check 'its printer sends to this PC again' ((Get-PrinterPort -Name (Get-Printer -Name 'SmashKDS').PortName).PrinterHostAddress -eq '127.0.0.1')
Start-Process "$app\Uninstall.exe" -ArgumentList '/S' -Wait
function Left { @(Get-Printer | Where-Object PortName -like 'SmashBoard_*') + @(Get-PrinterPort | Where-Object Name -like 'SmashBoard_*') }
$clean = Until 40 { -not (Left) }
if (-not $clean) { Left | Format-List Name, PortName, JobCount | Out-Host; Get-PrinterPort | Where-Object Name -like 'SmashBoard_*' | ForEach-Object { try { Remove-PrinterPort -Name $_.Name } catch { Write-Host "RESULT: $($_.Exception.Message)" } } }
Check 'uninstall leaves no printer or port behind' $clean
Write-Host 'All installer checks passed.'
