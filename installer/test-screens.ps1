# Clicks through the installer the way a person does and saves a picture of each screen in dist\screens.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
$out = New-Item -ItemType Directory -Force "$PSScriptRoot\..\dist\screens"
$A = [System.Windows.Automation.AutomationElement]; $T = [System.Windows.Automation.TreeScope]
$C1 = [System.Windows.Automation.Condition]::TrueCondition
Add-Type -Namespace Win -Name Api -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessage(System.IntPtr w, int m, System.IntPtr a, string b);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr w, int m, System.IntPtr a, System.IntPtr b);
'@
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $bmp.Save("$out\$name.png")
  if ($env:PICTURES_IN_LOG) {   # for places that cannot download the artifact
    $w = Win; $r = if ($w) { $q = $w.Current.BoundingRectangle; New-Object System.Drawing.Rectangle([int]$q.X, [int]$q.Y, [int]$q.Width, [int]$q.Height) } else { $b }
    $r.Intersect($b); $crop = $bmp.Clone($r, $bmp.PixelFormat); $ms = New-Object System.IO.MemoryStream; $crop.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $t64 = [Convert]::ToBase64String($ms.ToArray()); for ($i = 0; $i -lt $t64.Length; $i += 4000) { Write-Host "PIC $name $($t64.Substring($i, [Math]::Min(4000, $t64.Length - $i)))" }
  }
  $g.Dispose(); $bmp.Dispose()
}
function Win { $A::RootElement.FindAll($T::Children, $C1) | Where-Object { $_.Current.Name.Trim() -eq 'Smash Board Setup' } | Select-Object -First 1 }
function Controls { (Win).FindAll($T::Descendants, $C1) }
function Button($name) { Controls | Where-Object { ($_.Current.Name -replace '&') -eq $name -and $_.Current.ClassName -eq 'Button' -and $_.Current.IsEnabled } | Select-Object -First 1 }
function Press($name) { [void][Win.Api]::PostMessage((Button $name).Current.NativeWindowHandle, 0xF5, 0, 0) }          # BM_CLICK
function Type-Into($box, $text) { [void][Win.Api]::SendMessage($box.Current.NativeWindowHandle, 0x0C, 0, $text) }   # WM_SETTEXT
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { try { if (& $test) { return } } catch {}; Start-Sleep -Milliseconds 400 }; Shot 'stuck'
  foreach ($w in $A::RootElement.FindAll($T::Children, $C1)) { Write-Host "window: '$($w.Current.Name)' $((Get-Process -Id $w.Current.ProcessId).Path)" }
  if (Win) { foreach ($e in (Win).FindAll($T::Descendants, $C1)) { Write-Host "  $($e.Current.ClassName) '$($e.Current.Name)'" } }
  throw "Timed out: $test" }

Remove-Item "$env:ProgramData\SmashBoard" -Recurse -Force -ErrorAction SilentlyContinue
Start-Process (Resolve-Path "$PSScriptRoot\..\dist\SmashBoard-Setup.exe").Path
Until 30 { Button 'Install' }
function Edits { @(Controls | Where-Object { $_.Current.ClassName -eq 'Edit' -and -not $_.Current.IsOffscreen }) }
Press 'Second POS: send KOTs to the main PC'; Until 10 { (Edits).Count -eq 2 }
if ((Edits)[1].Current.Name -ne 'auto') { throw "The main PC box says '$((Edits)[1].Current.Name)' instead of auto" }; Shot '0-second-pos'
Press 'Main PC: runs the kitchen board (only one PC)'; Until 10 { (Edits).Count -eq 3 }
$edits = Edits
if ($edits.Count -ne 3) { Shot 'stuck'; throw "Expected 3 boxes, found $($edits.Count)" }
if ($edits[0].Current.Name -ne 'SmashKDS') { throw 'The printer name is not filled in' }
Type-Into $edits[1] '135790'
Shot '1-settings'
Press 'Install'
Until 90 { Button 'Finish' }
Shot '2-finish'
foreach ($w in $A::RootElement.FindAll($T::Children, $C1)) { Write-Host "window: '$($w.Current.Name)' $((Get-Process -Id $w.Current.ProcessId).Path)" }
Press 'Finish'
Until 30 { (Invoke-RestMethod http://127.0.0.1:3100/ping -TimeoutSec 2).kds }
$token = (Invoke-RestMethod http://127.0.0.1:3100/api/login -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"135790"}').token
if (-not $token -or -not (Get-Printer -Name 'SmashKDS')) { throw 'The PIN or the printer is missing' }
function Windows($title) { @($A::RootElement.FindAll($T::Children, $C1) | Where-Object { $_.Current.ClassName -like 'Chrome_WidgetWin*' -and $_.Current.Name -eq $title }) }
$env:PICTURES_IN_LOG = '1'
Until 60 { (Windows 'Smash Board').Count -eq 1 }; Start-Sleep 4; Shot '3-running'
$exe = "$env:ProgramFiles\Smash Board\SmashBoard.exe"
Start-Process $exe; Start-Sleep 6
if ((Windows 'Smash Board').Count -ne 1) { throw 'The icon opened a second board window instead of showing the first' }
Start-Process $exe '/tv'; Until 60 { (Windows 'Order Status').Count -eq 1 }; Start-Sleep 5; Shot '4-tv'
$tv = (Windows 'Order Status')[0].Current.BoundingRectangle; $all = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Host "TV window $tv screen $all"; if ($tv.Width -lt $all.Width -or $tv.Height -lt $all.Height) { throw 'The TV window does not fill the screen' }
Write-Host 'Installer screens passed.'
