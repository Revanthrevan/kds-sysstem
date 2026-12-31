# Is there a Smash Board at this address, on another PC? Exit code 0 = yes, 1 = no answer, 2 = that is this same PC.
param([string]$Address)
$own = @('localhost', '127.0.0.1', '::1', $env:COMPUTERNAME) + @((Get-NetIPAddress -ErrorAction SilentlyContinue).IPAddress)
if ($own -contains $Address) { exit 2 }
try { if (-not (Invoke-RestMethod "http://${Address}:3100/ping" -TimeoutSec 5).kds) { exit 1 } } catch { exit 1 }
$client = New-Object System.Net.Sockets.TcpClient
try { if (-not $client.ConnectAsync($Address, 9100).Wait(5000)) { exit 1 } } catch { exit 1 } finally { $client.Close() }
exit 0
