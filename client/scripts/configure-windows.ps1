[CmdletBinding()]
param(
  [string]$ServerUrl = 'https://e3dai.bittokki.com/mcp'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$tokenEnvVar = 'E3DAI_MCP_TOKEN'
$toolName = 'get_e3d_context'
$utf8 = [Text.UTF8Encoding]::new($false)
$serverUri = [uri]$ServerUrl
if (-not $serverUri.IsAbsoluteUri -or $serverUri.UserInfo -or
    ($serverUri.Scheme -ne 'https' -and -not ($serverUri.Scheme -eq 'http' -and $serverUri.IsLoopback))) {
  throw 'Use an HTTPS MCP endpoint or an HTTP loopback URL for local testing.'
}

function Read-E3DAIToken {
  $secureToken = Read-Host 'Enter the E3DAI token' -AsSecureString
  try {
    $value = [Net.NetworkCredential]::new('', $secureToken).Password.Trim()
    if ([string]::IsNullOrWhiteSpace($value) -or $value -match '\s') {
      throw 'Enter the token value without the Bearer prefix.'
    }
    return $value
  } finally {
    $secureToken.Dispose()
  }
}

function Set-JsonMcpServer {
  param([string]$Path, [hashtable]$Server)

  $existing = [IO.File]::Exists($Path)
  $config = [pscustomobject]@{}
  if ($existing) {
    $raw = [IO.File]::ReadAllText($Path)
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
      try {
        $config = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
      } catch {
        throw "Could not parse the JSON in $Path. Check the file and rerun setup."
      }
      if ($raw.TrimStart()[0] -ne '{' -or $config -isnot [pscustomobject]) {
        throw "Expected a JSON object in $Path."
      }
    }
  }

  $servers = $config.PSObject.Properties['mcpServers']
  if ($null -eq $servers) {
    $config | Add-Member -NotePropertyName 'mcpServers' -NotePropertyValue ([pscustomobject]@{})
  } elseif ($servers.Value -isnot [pscustomobject]) {
    throw "Expected mcpServers to be a JSON object in $Path."
  }
  $config.mcpServers | Add-Member -NotePropertyName 'e3dai' -NotePropertyValue $Server -Force

  $parent = Split-Path -Parent $Path
  [IO.Directory]::CreateDirectory($parent) | Out-Null
  $tempFile = Join-Path $parent ('.e3dai-' + [guid]::NewGuid().ToString('N') + '.tmp')
  try {
    $updated = (ConvertTo-Json -InputObject $config -Depth 100) + [Environment]::NewLine
    [IO.File]::WriteAllText($tempFile, $updated, $utf8)
    if ($existing) {
      if ([IO.File]::ReadAllText($Path) -cne $raw) {
        throw "$Path changed during setup. Close the app and rerun setup."
      }
      [IO.File]::Replace($tempFile, $Path, [NullString]::Value)
    } else {
      [IO.File]::Move($tempFile, $Path)
    }
  } finally {
    if ([IO.File]::Exists($tempFile)) { [IO.File]::Delete($tempFile) }
  }
}

Write-Host 'E3DAI Windows setup'
$savedToken = [Environment]::GetEnvironmentVariable($tokenEnvVar, 'User')
$token = $savedToken
if ([string]::IsNullOrWhiteSpace($token)) { $token = Read-E3DAIToken }

$verify = Join-Path $PSScriptRoot 'verify.ps1'
[Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'Process')
& $verify -RemoteUrl $ServerUrl
if ($LASTEXITCODE -eq 2 -and $token -ceq $savedToken) {
  Write-Host 'The saved token was rejected. Enter a newly issued token.'
  $token = Read-E3DAIToken
  [Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'Process')
  & $verify -RemoteUrl $ServerUrl
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($token -cne $savedToken) {
  [Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'User')
}
$antigravityHeaders = @{ Authorization = "Bearer $token" }
Remove-Variable token, savedToken

$profileRoot = $HOME
$agentsHome = Join-Path $profileRoot '.agents'
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $profileRoot '.codex' }
$copilotHome = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $profileRoot '.copilot' }
$geminiRoot = if ($env:GEMINI_CLI_HOME) { $env:GEMINI_CLI_HOME } else { $profileRoot }
$claudeHome = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $profileRoot '.claude' }
$claudeConfig = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $claudeHome '.claude.json' } else { Join-Path $profileRoot '.claude.json' }
$headers = @{ Authorization = 'Bearer ${E3DAI_MCP_TOKEN}' }

$skillSource = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'skills\e3dai\SKILL.md'
$failures = 0
try {
  & (Join-Path $PSScriptRoot 'install.ps1') -ServerUrl $ServerUrl -CodexHome $codexHome -AgentsHome $agentsHome -Force -Quiet
  Write-Host '[OK] Codex'
} catch {
  $failures++
  Write-Host "[FAIL] Codex - $($_.Exception.Message)"
  try {
    $sharedSkillDir = Join-Path $agentsHome 'skills\e3dai'
    [IO.Directory]::CreateDirectory($sharedSkillDir) | Out-Null
    Copy-Item -LiteralPath $skillSource -Destination (Join-Path $sharedSkillDir 'SKILL.md') -Force
  } catch {
    Write-Host "[FAIL] Shared Skill - $($_.Exception.Message)"
  }
}

$clients = @(
  @{
    Name = 'Claude Code'
    Path = $claudeConfig
    SkillDir = Join-Path $claudeHome 'skills\e3dai'
    Server = @{ type = 'http'; url = $ServerUrl; headers = $headers }
  },
  @{
    Name = 'GitHub Copilot (VS Code Agent and CLI)'
    Path = Join-Path $copilotHome 'mcp-config.json'
    Server = @{ type = 'http'; url = $ServerUrl; headers = $headers; tools = @($toolName) }
  },
  @{
    Name = 'Google Antigravity (App, IDE and CLI)'
    Path = Join-Path $profileRoot '.gemini\config\mcp_config.json'
    SkillDir = Join-Path $profileRoot '.gemini\config\skills\e3dai'
    Server = @{ serverUrl = $ServerUrl; headers = $antigravityHeaders }
  },
  @{
    Name = 'Gemini CLI'
    Path = Join-Path $geminiRoot '.gemini\settings.json'
    Server = @{ httpUrl = $ServerUrl; headers = $headers; includeTools = @($toolName) }
  }
)

foreach ($client in $clients) {
  try {
    Set-JsonMcpServer -Path $client.Path -Server $client.Server
    if ($client.SkillDir) {
      [IO.Directory]::CreateDirectory($client.SkillDir) | Out-Null
      Copy-Item -LiteralPath $skillSource -Destination (Join-Path $client.SkillDir 'SKILL.md') -Force
    }
    Write-Host "[OK] $($client.Name)"
  } catch {
    $failures++
    Write-Host "[FAIL] $($client.Name) - $($_.Exception.Message)"
  }
}

if ($failures -gt 0) {
  Write-Host 'Some clients could not be configured. Resolve the errors above and rerun setup.'
  exit 1
}

Write-Host 'E3DAI is configured. Open or restart your AI client to try it.'
exit 0
