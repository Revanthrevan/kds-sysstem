# Clicks through the installer the way a person does and saves a picture of each screen in dist\screens.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
$out = New-Item -ItemType Directory -Force "$PSScriptRoot\..\dist\screens"
$A = [System.Windows.Automation.AutomationElement]; $T = [System.Windows.Automation.TreeScope]; $C = [System.Windows.Automation.ControlType]
$C1 = [System.Windows.Automation.Condition]::TrueCondition
function Cond($p, $v) { New-Object System.Windows.Automation.PropertyCondition($p, $v) }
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
function Win { $A::RootElement.FindFirst($T::Children, (Cond $A::NameProperty 'Smash Board Setup')) }
function Button($name) { foreach ($b in (Win).FindAll($T::Descendants, (Cond $A::ControlTypeProperty $C::Button))) { if ($b.Current.Name -replace '&' -like $name) { return $b } } }
function Press($name) { (Button $name).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { try { if (& $test) { return } } catch {}; Start-Sleep -Milliseconds 400 }; Shot 'stuck'
  foreach ($w in $A::RootElement.FindAll($T::Children, $C1)) { Write-Host "window: '$($w.Current.Name)'" }
  if (Win) { foreach ($e in (Win).FindAll($T::Descendants, $C1)) { Write-Host "  $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)'" } }
  throw "Timed out: $test" }

Remove-Item "$env:ProgramData\SmashBoard" -Recurse -Force -ErrorAction SilentlyContinue
Start-Process (Resolve-Path "$PSScriptRoot\..\dist\SmashBoard-Setup.exe").Path
Until 30 { Button 'Install' }
$edits = (Win).FindAll($T::Descendants, (Cond $A::ControlTypeProperty $C::Edit))
if ($edits.Count -ne 3) { Shot 'stuck'; throw "Expected 3 boxes, found $($edits.Count)" }
$value = [System.Windows.Automation.ValuePattern]::Pattern
if ($edits[0].GetCurrentPattern($value).Current.Value -ne 'SmashKDS') { throw 'The printer name is not filled in' }
$edits[1].GetCurrentPattern($value).SetValue('135790')
Shot '1-settings'
Press 'Install'
Until 90 { Button 'Finish' }
Shot '2-finish'
Press 'Finish'
Until 30 { (Invoke-RestMethod http://127.0.0.1:3100/ping -TimeoutSec 2).kds }
$token = (Invoke-RestMethod http://127.0.0.1:3100/api/login -Method Post -ContentType 'application/json' -Body '{"name":"Admin","pin":"135790"}').token
if (-not $token -or -not (Get-Printer -Name 'SmashKDS')) { throw 'The PIN or the printer is missing' }
Start-Sleep 5; Shot '3-running'
Write-Host 'Installer screens passed.'
