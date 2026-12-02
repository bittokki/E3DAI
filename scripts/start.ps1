[CmdletBinding()]
param(
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$pidFile = Join-Path $repoRoot "data\server.pid"
$port = 8765
$envFile = Join-Path $repoRoot ".env"
if (Test-Path $envFile) {
  $m = [regex]::Match((Get-Content $envFile -Raw), '(?m)^E3DAI_PORT=(\d+)')
  if ($m.Success) { $port = [int]$m.Groups[1].Value }
}

$healthUrl = "http://127.0.0.1:$port/healthz"
try {
  $existing = Invoke-RestMethod -Uri $healthUrl -Method GET -TimeoutSec 2
  if ($existing.ok -eq $true) {
    Write-Host "[INFO] E3DAI server is already running and healthy on http://127.0.0.1:$port/mcp"
    exit 0
  }
} catch {}

if (-not (Test-Path (Join-Path $repoRoot "data\index.sqlite"))) {
  Write-Host "[INFO] Search index missing; building index first..."
  node --no-warnings=ExperimentalWarning src/cli.mjs build-index
  if ($LASTEXITCODE -ne 0) { throw "Index build failed." }
}

if ($Foreground) {
  node --no-warnings=ExperimentalWarning src/server.mjs
  exit $LASTEXITCODE
}

New-Item -ItemType Directory -Force -Path (Join-Path $repoRoot "logs") | Out-Null
$outLog = Join-Path $repoRoot "logs\server-stdout.log"
$errLog = Join-Path $repoRoot "logs\server-stderr.log"

$proc = Start-Process -FilePath "node" `
  -ArgumentList @("--no-warnings=ExperimentalWarning", "`"$(Join-Path $repoRoot 'src\server.mjs')`"") `
  -WorkingDirectory $repoRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $outLog `
  -RedirectStandardError $errLog `
  -PassThru

$ready = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 300
  try {
    $resp = Invoke-RestMethod -Uri $healthUrl -Method GET -TimeoutSec 2
    if ($resp.ok -eq $true) {
      $ready = $true
      break
    }
  } catch {}
}

if (-not $ready) {
  throw "Server process (PID $($proc.Id)) started, but /healthz did not become ready. Check logs/server-stderr.log."
}

Write-Host "[OK] E3DAI MCP server started (PID $($proc.Id)) at http://127.0.0.1:$port/mcp"
