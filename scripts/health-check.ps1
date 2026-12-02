[CmdletBinding()]
param(
  [switch]$IncludeStats
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$port = 8765
$envFile = Join-Path $repoRoot ".env"
if (Test-Path $envFile) {
  $m = [regex]::Match((Get-Content $envFile -Raw), '(?m)^E3DAI_PORT=(\d+)')
  if ($m.Success) { $port = [int]$m.Groups[1].Value }
}

$healthUrl = "http://127.0.0.1:$port/healthz"
try {
  $resp = Invoke-RestMethod -Uri $healthUrl -Method GET -TimeoutSec 5
  Write-Host ("[PASS] /healthz -> status=" + $resp.status + ", ok=" + $resp.ok)
} catch {
  Write-Host ("[FAIL] /healthz unreachable on http://127.0.0.1:$port/healthz - " + $_.Exception.Message)
  exit 1
}

if ($IncludeStats) {
  node --no-warnings=ExperimentalWarning src/cli.mjs stats
}
