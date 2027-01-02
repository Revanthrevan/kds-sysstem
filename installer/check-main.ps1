# Is there a Smash Board at this address, on another PC? "auto": anywhere on this network.
# Exit code 0 = yes, 1 = no answer, 2 = that is this same PC. -OwnToo: only for tests, where one PC plays both.
param([string]$Address, [switch]$OwnToo)
$ErrorActionPreference = 'SilentlyContinue'
$here = @((Get-NetIPAddress -AddressFamily IPv4).IPAddress); $own = @('localhost', '127.0.0.1', '::1', $env:COMPUTERNAME) + $here + @((Get-NetIPAddress -AddressFamily IPv6).IPAddress)
function Board($a) { try { $p = Invoke-RestMethod "http://${a}:3100/ping" -TimeoutSec 5; $p.kds -eq $true -and -not $p.relay } catch { $false } }
if ($Address -eq 'auto') {
  $nets = $here | Where-Object { $_ -match '^(192\.168|10\.\d+|172\.(1[6-9]|2\d|3[01]))\.' } | ForEach-Object { $_ -replace '\d+$' } | Select-Object -Unique
  foreach ($wait in 1500, 4000) {                          # busy Wi-Fi loses some questions: the second time with more patience
    $tries = foreach ($net in $nets) { foreach ($i in 1..254) { $a = "$net$i"; if ($OwnToo -or $own -notcontains $a) { $c = New-Object System.Net.Sockets.TcpClient; @{ address = $a; client = $c; task = $c.ConnectAsync($a, 3100) } } } }
    Start-Sleep -Milliseconds $wait
    $open = @($tries | Where-Object { $_.task.Status -eq 'RanToCompletion' } | ForEach-Object { $_.address }); $tries | ForEach-Object { $_.client.Close() }
    foreach ($a in $open) { if (Board $a) { exit 0 } }
  }
  exit 1
}
if (-not $OwnToo -and $own -contains $Address) { exit 2 }
if (Board $Address) { exit 0 }
exit 1
