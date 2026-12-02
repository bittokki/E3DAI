[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

$configScript = "import { getConfig } from './src/config.mjs'; const config = getConfig(); console.log(JSON.stringify({ pidFile: config.pidFilePath, port: config.port }));"
$configJson = & node --input-type=module -e $configScript
if ($LASTEXITCODE -ne 0) { throw 'Could not read the E3DAI server configuration.' }
$config = $configJson | ConvertFrom-Json
$pidFile = $config.pidFile

if (-not (Test-Path -LiteralPath $pidFile -PathType Leaf)) {
  Write-Host '[INFO] The E3DAI server has no PID file.'
  exit 0
}

$targetPid = 0
if (-not [int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$targetPid)) {
  throw 'Invalid E3DAI server PID file.'
}
$proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if ($proc) {
  $details = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $targetPid"
  $entry = [regex]::Escape((Join-Path $repoRoot 'src\server.mjs'))
  $owned = $proc.ProcessName -eq 'node' -and $details.CommandLine -match "(?:^|\s)`"?$entry`"?(?=\s|$)"
  if (-not $owned -and $proc.ProcessName -eq 'node' -and $details.CommandLine -match '(?:^|\s)"?src[\\/]server\.mjs"?(?=\s|$)') {
    # Earlier launchers recorded a relative script path. Check the configured listener as well.
    $owned = [bool](Get-NetTCPConnection -State Listen -LocalPort $config.port -OwningProcess $targetPid -ErrorAction SilentlyContinue)
  }
  if (-not $owned) { throw "PID $targetPid does not identify this E3DAI server." }

  Stop-Process -InputObject $proc -Force
  if (-not $proc.WaitForExit(10000)) { throw 'Timed out stopping the E3DAI MCP server.' }
  Write-Host "[OK] Stopped E3DAI server process (PID $targetPid)."
} else {
  Write-Host "[INFO] E3DAI server process $targetPid is already stopped."
}

if (Test-Path -LiteralPath $pidFile -PathType Leaf) { Remove-Item -LiteralPath $pidFile -Force }
