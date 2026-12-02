[CmdletBinding()]
param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }),
  [string]$AgentsHome = $(Join-Path $HOME ".agents"),
  [switch]$SkipNetwork,
  [string]$RemoteUrl
)

$ErrorActionPreference = "Stop"
$failures = 0

function Report-Check {
  param([bool]$Pass, [string]$Label, [string]$Detail)
  if ($Pass) {
    Write-Host "[PASS] $Label - $Detail"
  } else {
    Write-Host "[FAIL] $Label - $Detail"
    $script:failures++
  }
}

$serverUrl = $RemoteUrl
$tokenEnvVar = "E3DAI_MCP_TOKEN"
if (-not $RemoteUrl) {
  $agentsSkill = Join-Path $AgentsHome "skills\e3dai\SKILL.md"
  $codexSkill = Join-Path $CodexHome "skills\e3dai\SKILL.md"
  $hasSkill = (Test-Path $agentsSkill) -or (Test-Path $codexSkill)
  Report-Check -Pass $hasSkill -Label "Skill File" -Detail $(if ($hasSkill) { "Found e3dai/SKILL.md" } else { "Missing e3dai/SKILL.md" })

  $configPath = Join-Path $CodexHome "config.toml"

  if (Test-Path $configPath) {
    $raw = Get-Content -Path $configPath -Raw -Encoding UTF8
    $secMatch = [regex]::Match($raw, '(?ms)^\[mcp_servers\.e3dai\]\s*\r?\n(?<body>.*?)(?=^\[|\z)')
    if ($secMatch.Success) {
      $body = $secMatch.Groups["body"].Value
      $urlMatch = [regex]::Match($body, '(?m)^\s*url\s*=\s*"([^"]+)"')
      $envMatch = [regex]::Match($body, '(?m)^\s*bearer_token_env_var\s*=\s*"([^"]+)"')
      if ($urlMatch.Success) { $serverUrl = $urlMatch.Groups[1].Value }
      if ($envMatch.Success) { $tokenEnvVar = $envMatch.Groups[1].Value }
      Report-Check -Pass ([bool]$serverUrl) -Label "MCP Config" -Detail "Registered url=$serverUrl, token_env=$tokenEnvVar"
    } else {
      Report-Check -Pass $false -Label "MCP Config" -Detail "[mcp_servers.e3dai] section missing in $configPath"
    }
  } else {
    Report-Check -Pass $false -Label "MCP Config" -Detail "Config file not found at $configPath"
  }
}

$procToken = [Environment]::GetEnvironmentVariable($tokenEnvVar, "Process")
$userToken = [Environment]::GetEnvironmentVariable($tokenEnvVar, "User")
$effectiveToken = if ($procToken) { $procToken } else { $userToken }
$hasToken = -not [string]::IsNullOrWhiteSpace($effectiveToken)
Report-Check -Pass $hasToken -Label "Bearer Token Env" -Detail $(if ($hasToken) { "Environment variable '$tokenEnvVar' is present" } else { "Environment variable '$tokenEnvVar' is NOT set" })

if (-not $SkipNetwork -and $serverUrl -and $hasToken) {
  try {
    $initPayload = @{
      jsonrpc = "2.0"
      id      = 1
      method  = "initialize"
      params  = @{
        protocolVersion = "2025-03-26"
        capabilities    = @{}
        clientInfo      = @{ name = "e3dai-verify"; version = "1.0.0" }
      }
    } | ConvertTo-Json -Depth 6 -Compress

    $headers = @{
      "Authorization" = "Bearer $effectiveToken"
      "Accept"        = "application/json, text/event-stream"
      "Content-Type"  = "application/json"
    }

    $resp = Invoke-WebRequest -Uri $serverUrl -Method POST -Headers $headers -Body $initPayload -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0
    $okStatus = ($resp.StatusCode -eq 200)
    $bodyText = [string]$resp.Content
    $hasServerInfo = $bodyText -match '"e3dai"'
    Report-Check -Pass ($okStatus -and $hasServerInfo) -Label "Live MCP Initialize" -Detail "HTTP $($resp.StatusCode) from $serverUrl"

    $listPayload = @{
      jsonrpc = "2.0"
      id      = 2
      method  = "tools/list"
      params  = @{}
    } | ConvertTo-Json -Depth 4 -Compress

    $listResp = Invoke-WebRequest -Uri $serverUrl -Method POST -Headers $headers -Body $listPayload -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0
    $listText = [string]$listResp.Content
    $hasTool = $listText -match 'get_e3d_context'
    Report-Check -Pass $hasTool -Label "MCP Tool Exposure" -Detail $(if ($hasTool) { "get_e3d_context confirmed" } else { "get_e3d_context not found in tools/list" })
  } catch {
    $statusMsg = if ($_.Exception.Response) { "HTTP " + [int]$_.Exception.Response.StatusCode } else { $_.Exception.Message }
    Report-Check -Pass $false -Label "Live MCP Connection" -Detail "Failed to connect to $serverUrl ($statusMsg)"
    if ($RemoteUrl -and $statusMsg -eq 'HTTP 401') { exit 2 }
  }
} elseif ($SkipNetwork) {
  Write-Host "[SKIP] Live network handshake skipped (-SkipNetwork specified)."
}

if ($failures -gt 0) {
  Write-Host ""
  Write-Host "Verification FAILED ($failures issue(s)). Do NOT mark installation complete until all checks pass."
  exit 1
}

Write-Host ""
Write-Host "All E3DAI client checks PASSED."
exit 0
