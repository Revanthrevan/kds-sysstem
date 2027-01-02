# -Second: a second POS only listens to this PC itself (127.0.0.1), so a program at another address is not in its way.
# Exit code 1 and the program names when something already listens on the ports Smash Board needs.
param([switch]$Second)
$busy = Get-NetTCPConnection -State Listen -LocalPort 3100, 9100 -ErrorAction SilentlyContinue | Where-Object { -not $Second -or $_.LocalAddress -in '127.0.0.1', '0.0.0.0', '::' }
if (-not $busy) { exit 0 }
$names = $busy | ForEach-Object { "$((Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName) (port $($_.LocalPort))" } | Sort-Object -Unique
[Console]::Out.Write($names -join ', ')
exit 1
