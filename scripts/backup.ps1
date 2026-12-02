[CmdletBinding()]
param(
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if ([string]::IsNullOrWhiteSpace($OutDir)) {
  node --no-warnings=ExperimentalWarning src/cli.mjs backup
} else {
  node --no-warnings=ExperimentalWarning src/cli.mjs backup --out $OutDir
}
if ($LASTEXITCODE -ne 0) {
  throw "Backup failed."
}
