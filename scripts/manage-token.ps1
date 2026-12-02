[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("issue", "list", "revoke")]
  [string]$Action,

  [string]$Device = "",
  [string]$Label = "",
  [switch]$Unlimited
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if ($Unlimited -and $Action -ne "issue") {
  throw "-Unlimited can only be used with -Action issue."
}

if ($Action -eq "list") {
  node --no-warnings=ExperimentalWarning src/cli.mjs token list
  exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($Device)) {
  throw "-Device <device-id> is required for action '$Action'."
}

if ($Action -eq "issue") {
  $tokenArgs = @("token", "issue", "--device", $Device)
  if (-not [string]::IsNullOrWhiteSpace($Label)) {
    $tokenArgs += @("--label", $Label)
  }
  if ($Unlimited) { $tokenArgs += "--unlimited" }
  node --no-warnings=ExperimentalWarning src/cli.mjs @tokenArgs
  exit $LASTEXITCODE
}

if ($Action -eq "revoke") {
  node --no-warnings=ExperimentalWarning src/cli.mjs token revoke --device $Device
  exit $LASTEXITCODE
}
