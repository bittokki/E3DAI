[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("issue", "list", "revoke")]
  [string]$Action,

  [string]$Device = "",
  [string]$Label = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if ($Action -eq "list") {
  node --no-warnings=ExperimentalWarning src/cli.mjs token list
  exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($Device)) {
  throw "-Device <device-id> is required for action '$Action'."
}

if ($Action -eq "issue") {
  if ([string]::IsNullOrWhiteSpace($Label)) {
    node --no-warnings=ExperimentalWarning src/cli.mjs token issue --device $Device
  } else {
    node --no-warnings=ExperimentalWarning src/cli.mjs token issue --device $Device --label $Label
  }
  exit $LASTEXITCODE
}

if ($Action -eq "revoke") {
  node --no-warnings=ExperimentalWarning src/cli.mjs token revoke --device $Device
  exit $LASTEXITCODE
}
