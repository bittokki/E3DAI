[CmdletBinding()]
param(
  [string]$ServerUrl,

  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }),

  [string]$AgentsHome = $(Join-Path $HOME ".agents"),

  [ValidateSet("Both", "Agents", "Codex")]
  [string]$SkillScope = "Agents",

  [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]*$')]
  [string]$TokenEnvVar = "E3DAI_MCP_TOKEN",

  [switch]$Force,
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$defaultServerUrl = 'https://e3dai.bittokki.com/mcp'
if (-not $ServerUrl) { $ServerUrl = $defaultServerUrl }

if ($ServerUrl -match 'example\.com' -or $ServerUrl -match '<YOUR_') {
  throw 'The default Tunnel URL is a placeholder. Pass -ServerUrl with your HTTPS MCP endpoint.'
}
$serverUri = $null
if ($ServerUrl -match '[\s"\\]' -or
    -not [Uri]::TryCreate($ServerUrl, [UriKind]::Absolute, [ref]$serverUri) -or
    $serverUri.UserInfo -or
    ($serverUri.Scheme -ne 'https' -and -not ($serverUri.Scheme -eq 'http' -and $serverUri.IsLoopback))) {
  throw 'Use an HTTPS MCP endpoint or an HTTP loopback URL for local testing.'
}

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$skillSrc = Join-Path $repoRoot "skills\e3dai\SKILL.md"
if (-not (Test-Path $skillSrc)) {
  throw "Skill source file not found at: $skillSrc"
}

$configPath = Join-Path $CodexHome "config.toml"
$hasConfig = Test-Path -LiteralPath $configPath
$raw = if ($hasConfig) { [string](Get-Content -LiteralPath $configPath -Raw -Encoding UTF8) } else { '' }
$pattern = '(?ms)^[ \t]*\[mcp_servers\.e3dai\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|\z).*?(?=^[ \t]*\[|\z)'
$hasSection = [regex]::IsMatch($raw, $pattern)
if ($hasSection -and (-not $Force)) {
  throw "[mcp_servers.e3dai] already exists in '$configPath'. Re-run with -Force to update it."
}

$agentsSkillDir = Join-Path $AgentsHome "skills\e3dai"
$codexSkillDir = Join-Path $CodexHome "skills\e3dai"
$allSkillDirs = @($agentsSkillDir, $codexSkillDir) | Select-Object -Unique
$targetSkillDirs = switch ($SkillScope) {
  "Both" { $allSkillDirs }
  "Codex" { $codexSkillDir }
  "Agents" { $agentsSkillDir }
}

foreach ($destDir in $allSkillDirs) {
  $destFile = Join-Path $destDir "SKILL.md"
  if ((Test-Path -LiteralPath $destFile -PathType Leaf) -and (-not $Force)) {
    throw "Existing skill found at '$destFile'. Re-run with -Force to replace it."
  }
}

foreach ($destDir in $targetSkillDirs) {
  New-Item -ItemType Directory -Force -Path $destDir | Out-Null
  $destFile = Join-Path $destDir "SKILL.md"
  Copy-Item -Path $skillSrc -Destination $destFile -Force
  Write-Host "[OK] Installed Skill -> $destFile"
}

New-Item -ItemType Directory -Force -Path $CodexHome | Out-Null

$newBlockLines = @(
  "[mcp_servers.e3dai]",
  "url = `"$ServerUrl`"",
  "bearer_token_env_var = `"$TokenEnvVar`"",
  "enabled_tools = [`"get_e3d_context`"]",
  "startup_timeout_sec = 15",
  "tool_timeout_sec = 45"
)
$newBlock = ($newBlockLines -join "`r`n")

if ($hasSection) {
  $updated = [regex]::Replace($raw, $pattern, { $newBlock + "`r`n`r`n" })
} elseif ($raw.Length -gt 0) {
  $updated = $raw + "`r`n`r`n" + $newBlock + "`r`n"
} else {
  $updated = $newBlock + "`r`n"
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($configPath, $updated, $utf8NoBom)
Write-Host "[OK] Saved [mcp_servers.e3dai] in $configPath"

foreach ($oldDir in ($allSkillDirs | Where-Object { $_ -notin $targetSkillDirs })) {
  $oldSkill = Join-Path $oldDir "SKILL.md"
  if (Test-Path -LiteralPath $oldSkill -PathType Leaf) {
    Remove-Item -LiteralPath $oldSkill -Force
    Write-Host "[OK] Removed duplicate Skill -> $oldSkill"
  }
}

if (-not $Quiet) {
  Write-Host ""
  Write-Host "Set '$TokenEnvVar' for your Windows user, then run:"
  Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\verify.ps1`""
}
