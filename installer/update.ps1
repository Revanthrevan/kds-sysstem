# Installs the newest Smash Board. Started by the task "Smash Board Update", with administrator rights. Everything it downloads or keeps stays in the
# program folder, which only administrators can write. If the new version does not start, the old one is put back.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$app = Split-Path $PSScriptRoot; $work = "$app\update"; $keep = "$app\previous"; $target = ''
$from = (Get-ItemProperty 'HKLM:\Software\SmashBoard' -ErrorAction SilentlyContinue).UpdateFrom      # only for tests; needs an administrator to set
if (-not $from) { $from = 'https://github.com/Revanthrevan/kds-sysstem/releases/latest/download' }

# what Settings > Updates shows. retry: the program may try again by itself later
function Save($state, $note, $retry = $true) {
  $text = @{ state = $state; version = $target; note = $note; retry = $retry; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText("$app\update.json", $text)
}
function Installed { (Get-Content "$app\package.json" -Raw | ConvertFrom-Json).version }
function Running { try { (Invoke-RestMethod 'http://127.0.0.1:3100/ping' -TimeoutSec 3).version } catch { '' } }
function StopProgram { Get-Process SmashBoard, node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app\*" } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2 }
function StartAndWait($version) {
  Start-ScheduledTask -TaskName 'Smash Board Start'
  for ($i = 0; $i -lt 45; $i++) { if ((Running) -eq $version) { return $true }; Start-Sleep 2 }
  return $false
}

try {
  $old = Installed
  $new = Invoke-RestMethod "$from/latest.json" -TimeoutSec 30
  if ($new -is [string]) { $new = $new | ConvertFrom-Json }                      # GitHub sends files without saying they are JSON
  elseif ($new -is [byte[]]) { $new = [Text.Encoding]::UTF8.GetString($new) | ConvertFrom-Json }
  if ($new.version -notmatch '^\d+\.\d+\.\d+$' -or $new.sha256 -notmatch '^[0-9a-f]{64}$') { throw 'The update information could not be read.' }
  $target = $new.version
  if ([version]$target -le [version]$old) { Save 'current' ''; exit 0 }
  Save 'installing' ''
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory $work | Out-Null
  $setup = "$work\SmashBoard-Setup.exe"
  Invoke-WebRequest "$from/SmashBoard-Setup.exe" -OutFile $setup -UseBasicParsing -TimeoutSec 900
  if ((Get-FileHash $setup -Algorithm SHA256).Hash -ne $new.sha256) { throw 'The download was not complete. Nothing was changed.' }
} catch {
  Save 'failed' $_.Exception.Message
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue; exit 1
}

$ok = $false; $why = 'The new version did not start.'
try {
  StopProgram
  Remove-Item $keep -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory $keep | Out-Null
  Get-ChildItem $app -Exclude 'update', 'previous', 'update.json' | Copy-Item -Destination $keep -Recurse -Force
  $p = Start-Process $setup -ArgumentList '/S', '/NOSTART' -PassThru; $null = $p.Handle      # Handle: without it the exit code is lost
  if (-not $p.WaitForExit(600000)) { $p.Kill(); $why = 'The installer did not finish.' }
  elseif ($p.ExitCode -ne 0) { $why = "The installer stopped with code $($p.ExitCode)." }
  else { $ok = StartAndWait $target }
} catch { $why = $_.Exception.Message }

if ($ok) { Save 'done' '' }
else {
  try {
    StopProgram
    if (Test-Path "$keep\node.exe") {
      Remove-Item "$app\src", "$app\public" -Recurse -Force -ErrorAction SilentlyContinue
      Copy-Item "$keep\*" $app -Recurse -Force
      Set-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SmashBoard' DisplayVersion $old
    }
  } catch { $why += ' ' + $_.Exception.Message }
  Save 'failed' "$why Version $old is running again." $false
  [void](StartAndWait $old)
}
Remove-Item $work, $keep -Recurse -Force -ErrorAction SilentlyContinue
if (-not $ok) { exit 1 }
