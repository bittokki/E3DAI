[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$FromDir
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$pidFile = Join-Path $repoRoot "data\server.pid"
$wasRunning = Test-Path $pidFile
if ($wasRunning) {
  Write-Host "[INFO] Stopping running E3DAI server before restore..."
  & (Join-Path $PSScriptRoot "stop.ps1")
}

node --no-warnings=ExperimentalWarning src/cli.mjs restore --from $FromDir
if ($LASTEXITCODE -ne 0) {
  throw "Restore failed; verify backup manifest and integrity."
}

if ($wasRunning) {
  Write-Host "[INFO] Restarting E3DAI server..."
  & (Join-Path $PSScriptRoot "start.ps1")
}
Write-Host "[OK] Restore completed."
