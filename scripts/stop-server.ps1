[CmdletBinding()]
param([switch]$UseTunnelService)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $repoRoot 'local'

New-Item -ItemType Directory -Force -Path $localDir | Out-Null
try {
  $lock = [IO.File]::Open((Join-Path $localDir 'start-server.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
  throw 'E3DAI startup or shutdown is already in progress.'
}

try {
  if ($UseTunnelService) {
    $service = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
    if (-not $service) { throw 'The E3DAI cloudflared Windows service was not found.' }
    if ($service.Status -ne 'Stopped') { Stop-Service -InputObject $service }
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(15))
    Write-Host '[OK] cloudflared Windows service is stopped.'
  } else {
    $pidFile = Join-Path $localDir 'cloudflared.pid'
    $connectorId = 0
    $connector = $null
    if ((Test-Path -LiteralPath $pidFile -PathType Leaf) -and
        [int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$connectorId)) {
      $connector = Get-Process -Id $connectorId -ErrorAction SilentlyContinue
    }
    $expectedExe = Join-Path $localDir 'bin\cloudflared.exe'
    if ($connector -and $connector.Path -eq $expectedExe) {
      Stop-Process -InputObject $connector -Force
      if (-not $connector.WaitForExit(10000)) { throw 'Timed out stopping the E3DAI Cloudflare connector.' }
      Write-Host '[OK] Stopped the E3DAI Cloudflare connector.'
    } else {
      Write-Host '[INFO] No running E3DAI portable Cloudflare connector was found.'
    }
    if (Test-Path -LiteralPath $pidFile -PathType Leaf) { Remove-Item -LiteralPath $pidFile -Force }
  }

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'stop.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'The E3DAI MCP server did not stop.' }
} finally {
  $lock.Dispose()
}
