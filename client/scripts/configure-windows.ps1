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
  $config = [Collections.Generic.Dictionary[string,object]]::new()
  if ($existing) {
    $raw = [IO.File]::ReadAllText($Path)
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
      try {
        if ($PSVersionTable.PSEdition -eq 'Desktop') {
          # Windows PowerShell's ConvertFrom-Json rejects keys that differ only by case.
          Add-Type -AssemblyName System.Web.Extensions
          $parser = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
          $parser.MaxJsonLength = [int]::MaxValue
          $config = $parser.DeserializeObject($raw)
        } else {
          $config = ConvertFrom-Json -InputObject $raw -AsHashtable -ErrorAction Stop
        }
      } catch {
        throw "Could not parse the JSON in $Path. Check the file and rerun setup."
      }
      if ($raw.TrimStart()[0] -ne '{' -or $config -isnot [Collections.IDictionary]) {
        throw "Expected a JSON object in $Path."
      }
    }
  }

  if (-not $config.ContainsKey('mcpServers')) {
    $config['mcpServers'] = [Collections.Generic.Dictionary[string,object]]::new()
  } elseif ($config['mcpServers'] -isnot [Collections.IDictionary]) {
    throw "Expected mcpServers to be a JSON object in $Path."
  }
  $config['mcpServers']['e3dai'] = $Server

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

function Test-ClientCommand {
  param([string[]]$Name)
  return [bool](Get-Command -Name $Name -CommandType Application,ExternalScript -ErrorAction SilentlyContinue)
}

Write-Host 'E3DAI Windows setup'
$profileRoot = $HOME
$localApps = [Environment]::GetFolderPath('LocalApplicationData')
$agentsHome = Join-Path $profileRoot '.agents'
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $profileRoot '.codex' }
$copilotHome = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $profileRoot '.copilot' }
$geminiRoot = if ($env:GEMINI_CLI_HOME) { $env:GEMINI_CLI_HOME } else { $profileRoot }
$claudeHome = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $profileRoot '.claude' }
$claudeConfig = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $claudeHome '.claude.json' } else { Join-Path $profileRoot '.claude.json' }
$headers = @{ Authorization = 'Bearer ${E3DAI_MCP_TOKEN}' }

$startApps = @()
if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) {
  $startApps = @(Get-StartApps -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
}
$codeInstalled = (Test-ClientCommand @('code', 'code-insiders')) -or
  ($startApps -contains 'Visual Studio Code') -or ($startApps -contains 'Visual Studio Code - Insiders')
$copilotInstalled = Test-ClientCommand 'copilot'
if (-not $copilotInstalled -and $codeInstalled) {
  $extensionRoots = @((Join-Path $profileRoot '.vscode\extensions'), (Join-Path $profileRoot '.vscode-insiders\extensions'))
  $copilotInstalled = [bool](Get-ChildItem -LiteralPath $extensionRoots -Directory -Filter 'github.copilot-chat-*' -ErrorAction SilentlyContinue)
}

$clients = @(
  @{
    Name = 'Codex'
    Detected = (Test-ClientCommand 'codex') -or ($startApps -contains 'Codex')
  },
  @{
    Name = 'Claude Code'
    Detected = (Test-ClientCommand 'claude') -or [IO.File]::Exists((Join-Path $profileRoot '.local\bin\claude.exe'))
    Path = $claudeConfig
    SkillDir = Join-Path $claudeHome 'skills\e3dai'
    Server = @{ type = 'http'; url = $ServerUrl; headers = $headers }
  },
  @{
    Name = 'GitHub Copilot (VS Code Agent and CLI)'
    Detected = $copilotInstalled
    Path = Join-Path $copilotHome 'mcp-config.json'
    Server = @{ type = 'http'; url = $ServerUrl; headers = $headers; tools = @($toolName) }
  },
  @{
    Name = 'Google Antigravity (App, IDE and CLI)'
    Detected = (Test-ClientCommand @('antigravity', 'agy')) -or
      [IO.File]::Exists((Join-Path $localApps 'agy\bin\agy.exe')) -or
      [bool]($startApps -match '^(Google )?Antigravity( IDE)?$')
    Path = Join-Path $profileRoot '.gemini\config\mcp_config.json'
    SkillDir = Join-Path $profileRoot '.gemini\config\skills\e3dai'
    Server = @{ serverUrl = $ServerUrl }
    NeedsLiteralToken = $true
  },
  @{
    Name = 'Gemini CLI'
    Detected = Test-ClientCommand 'gemini'
    Path = Join-Path $geminiRoot '.gemini\settings.json'
    Server = @{ httpUrl = $ServerUrl; headers = $headers; includeTools = @($toolName) }
  }
)

$installedClients = @(foreach ($client in $clients) {
  if ($client.Detected) { $client }
  else { Write-Host "[SKIP] $($client.Name) - not detected" }
})
if ($installedClients.Count -eq 0) {
  Write-Host 'No supported AI clients detected. Run setup again after installing one.'
  exit 0
}

$savedToken = [Environment]::GetEnvironmentVariable($tokenEnvVar, 'User')
$useSavedToken = $false
if (-not [string]::IsNullOrWhiteSpace($savedToken)) {
  Write-Host '1. Use the saved E3DAI token'
  Write-Host '2. Enter a new E3DAI token'
  do { $choice = Read-Host 'Select 1 or 2' } until ($choice -in @('1', '2'))
  $useSavedToken = $choice -eq '1'
}
$token = if ($useSavedToken) { $savedToken } else { Read-E3DAIToken }

$verify = Join-Path $PSScriptRoot 'verify.ps1'
[Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'Process')
& $verify -RemoteUrl $ServerUrl
if ($LASTEXITCODE -eq 2 -and $useSavedToken) {
  Write-Host 'The saved token was rejected. Enter a newly issued token.'
  $token = Read-E3DAIToken
  [Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'Process')
  & $verify -RemoteUrl $ServerUrl
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($token -cne $savedToken) {
  [Environment]::SetEnvironmentVariable($tokenEnvVar, $token, 'User')
}
Remove-Variable savedToken

$skillSource = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'skills\e3dai\SKILL.md'
$failures = 0
foreach ($client in $installedClients) {
  try {
    if ($client.Name -eq 'Codex') {
      & (Join-Path $PSScriptRoot 'install.ps1') -ServerUrl $ServerUrl -CodexHome $codexHome -AgentsHome $agentsHome -Force -Quiet
    } else {
      if ($client.NeedsLiteralToken) { $client.Server.headers = @{ Authorization = "Bearer $token" } }
      Set-JsonMcpServer -Path $client.Path -Server $client.Server
      if ($client.SkillDir) {
        [IO.Directory]::CreateDirectory($client.SkillDir) | Out-Null
        Copy-Item -LiteralPath $skillSource -Destination (Join-Path $client.SkillDir 'SKILL.md') -Force
      }
    }
    Write-Host "[OK] $($client.Name)"
  } catch {
    $failures++
    Write-Host "[FAIL] $($client.Name) - $($_.Exception.Message)"
  }
}
Remove-Variable token

if ($failures -gt 0) {
  Write-Host 'Some clients could not be configured. Resolve the errors above and rerun setup.'
  exit 1
}

Write-Host 'E3DAI is configured. Open or restart your AI client to try it.'
exit 0
