# Two Windows tasks for the main PC, made by the installer (as administrator):
#   Smash Board Update  runs installer\update.ps1 with the rights to install. The program may start it, but cannot change what it does.
#   Smash Board Start   starts the program on the desktop of the person who is logged in, not as administrator.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$app = Split-Path $PSScriptRoot
if ($Remove) { Get-ScheduledTask -TaskName 'Smash Board Update', 'Smash Board Start' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false; exit 0 }

function Settings($limit) { $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit $limit; $s.Priority = 5; $s }   # 5: normal speed, tasks are slow by default
$ps = "$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe"
Register-ScheduledTask -TaskName 'Smash Board Update' -Force -Description 'Installs a new version of Smash Board' `
  -Action (New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$app\installer\update.ps1`"") `
  -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Settings (Settings (New-TimeSpan -Minutes 40)) | Out-Null
Register-ScheduledTask -TaskName 'Smash Board Start' -Force -Description 'Starts Smash Board after an update' `
  -Action (New-ScheduledTaskAction -Execute "$app\SmashBoard.exe" -Argument '/startup' -WorkingDirectory $app) `
  -Principal (New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited) -Settings (Settings ([TimeSpan]::Zero)) | Out-Null

# the normal Windows user may start the update, and only that
$service = New-Object -ComObject Schedule.Service; $service.Connect()
$service.GetFolder('\').GetTask('Smash Board Update').SetSecurityDescriptor('D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;BU)', 0)
