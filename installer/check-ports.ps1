# Exit code 1 and the program names when something already listens on the ports Smash Board needs.
$busy = Get-NetTCPConnection -State Listen -LocalPort 3100, 9100 -ErrorAction SilentlyContinue
if (-not $busy) { exit 0 }
$names = $busy | ForEach-Object { "$((Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName) (port $($_.LocalPort))" } | Sort-Object -Unique
[Console]::Out.Write($names -join ', ')
exit 1
