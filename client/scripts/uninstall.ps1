[CmdletBinding()]
param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }),
  [string]$AgentsHome = $(Join-Path $HOME ".agents"),
  [string]$TokenEnvVar = "E3DAI_MCP_TOKEN",
  [switch]$RemoveTokenEnv
)

$ErrorActionPreference = "Stop"

foreach ($skillDir in @(
  (Join-Path $AgentsHome "skills\e3dai"),
  (Join-Path $CodexHome "skills\e3dai")
)) {
  if (Test-Path $skillDir) {
    Remove-Item -Path $skillDir -Recurse -Force
    Write-Host "[OK] Removed skill directory -> $skillDir"
  }
}

$configPath = Join-Path $CodexHome "config.toml"
if (Test-Path $configPath) {
  $raw = Get-Content -Path $configPath -Raw -Encoding UTF8
  $pattern = '(?ms)^\[mcp_servers\.e3dai\]\s*\r?\n.*?(?=^\[|\z)'
  if ($raw -and [regex]::IsMatch($raw, $pattern)) {
    $updated = [regex]::Replace($raw, $pattern, "")
    $updated = ($updated -replace "(\r?\n){3,}", "`r`n`r`n").Trim()
    if ($updated.Length -gt 0) { $updated += "`r`n" }

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, $updated, $utf8NoBom)
    Write-Host "[OK] Removed [mcp_servers.e3dai] from $configPath (other settings preserved)"
  } else {
    Write-Host "[INFO] No [mcp_servers.e3dai] block found in $configPath"
  }
}

if ($RemoveTokenEnv) {
  [Environment]::SetEnvironmentVariable($TokenEnvVar, $null, "User")
  Remove-Item "Env:\$TokenEnvVar" -ErrorAction SilentlyContinue
  Write-Host "[OK] Cleared user/process environment variable '$TokenEnvVar'"
}
