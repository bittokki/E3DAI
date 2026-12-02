[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

Write-Host "[INFO] Rebuilding SQLite FTS5 index from the configured corpus..."
node --no-warnings=ExperimentalWarning src/cli.mjs build-index
if ($LASTEXITCODE -ne 0) {
  throw "Atomic index update failed; previous index preserved."
}
Write-Host "[OK] Index updated. Running MCP server instances automatically pick up the new release."
