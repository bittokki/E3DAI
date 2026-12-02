[CmdletBinding(DefaultParameterSetName = 'Portable')]
param(
  [Parameter(ParameterSetName = 'SaveToken')]
  [switch]$SaveTunnelToken,

  [Parameter(ParameterSetName = 'Service')]
  [switch]$UseTunnelService
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $repoRoot 'local'
$tokenFile = Join-Path $localDir 'cloudflared-token.dpapi'
$pidFile = Join-Path $localDir 'cloudflared.pid'
$logDir = Join-Path $repoRoot 'logs'
$outLog = Join-Path $logDir 'cloudflared-stdout.log'
$errLog = Join-Path $logDir 'cloudflared-stderr.log'

function Read-TunnelToken {
  $entry = Read-Host 'Paste the E3DAI Cloudflare Tunnel token or Windows install command' -AsSecureString
  try {
    $value = [System.Net.NetworkCredential]::new('', $entry).Password.Trim()
    $match = [regex]::Match($value, '^(?:cloudflared(?:\.exe)?\s+service\s+install\s+)?([A-Za-z0-9+/_=-]{60,})$', 'IgnoreCase')
    if (-not $match.Success) { throw 'Invalid Cloudflare Tunnel token.' }
    $token = $match.Groups[1].Value
    try {
      $base64 = $token.Replace('-', '+').Replace('_', '/')
      $base64 = $base64.PadRight([int]([Math]::Ceiling($base64.Length / 4.0) * 4), '=')
      $decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($base64)) | ConvertFrom-Json
      $tunnelId = [guid]::Empty
      if (-not ($decoded.a -and $decoded.s -and [guid]::TryParse($decoded.t, [ref]$tunnelId))) {
        throw 'Invalid token fields.'
      }
    } catch {
      throw 'Paste the Cloudflare Tunnel token from the existing E3DAI Tunnel in the dashboard.'
    }
    return ConvertTo-SecureString -String $token -AsPlainText -Force
  } finally {
    $entry.Dispose()
  }
}

function Save-TunnelToken([Security.SecureString]$Token) {
  [IO.File]::WriteAllText($tokenFile, (ConvertFrom-SecureString -SecureString $Token))
  Write-Host '[OK] Tunnel token stored for this Windows user.'
}

function Wait-TunnelReady([Diagnostics.Process]$Process) {
  $metricsUrl = $null
  $deadline = (Get-Date).AddSeconds(30)
  do {
    if ($Process.HasExited) { throw 'cloudflared exited. Check logs/cloudflared-stderr.log.' }

    if (-not $metricsUrl) {
      $metrics = Select-String -LiteralPath $errLog -Pattern 'Starting metrics server on (127\.0\.0\.1:\d+)/metrics' -ErrorAction SilentlyContinue |
        Select-Object -Last 1
      if ($metrics) { $metricsUrl = 'http://' + $metrics.Matches[0].Groups[1].Value + '/ready' }
    }
    if ($metricsUrl) {
      try {
        $status = Invoke-WebRequest -Uri $metricsUrl -UseBasicParsing -TimeoutSec 2
        if ($status.StatusCode -eq 200) { return }
      } catch {}
    }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)

  throw 'Cloudflare Tunnel is not ready. Check logs/cloudflared-stderr.log and run this batch again.'
}

New-Item -ItemType Directory -Force -Path $localDir | Out-Null
try {
  $lock = [IO.File]::Open((Join-Path $localDir 'start-server.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
  throw 'Could not obtain the startup lock. Check whether another startup is in progress.'
}

try {
  if ($SaveTunnelToken) {
    $credential = Read-TunnelToken
    try { Save-TunnelToken $credential } finally { $credential.Dispose() }
    exit 0
  }

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'E3DAI server failed to start. Check logs/server-stderr.log.' }

  if ($UseTunnelService) {
    $service = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
    if (-not $service) { throw 'Install the Windows service for the E3DAI Tunnel first.' }
    if ($service.Status -ne 'Running') { Start-Service -InputObject $service }
    $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
    Write-Host '[OK] E3DAI server and cloudflared Windows service are running.'
    exit 0
  }

  $portableExe = Join-Path $localDir 'bin\cloudflared.exe'
  if (-not (Test-Path -LiteralPath $portableExe -PathType Leaf)) {
    throw 'Place cloudflared.exe in local\bin, or use -UseTunnelService for the E3DAI Windows service.'
  }
  $existingId = 0
  if ((Test-Path -LiteralPath $pidFile -PathType Leaf) -and
      [int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$existingId)) {
    $existing = Get-Process -Id $existingId -ErrorAction SilentlyContinue
    if ($existing -and $existing.Path -eq $portableExe) {
      Wait-TunnelReady $existing
      Write-Host '[OK] E3DAI server and Cloudflare Tunnel are already running.'
      if (-not (Test-Path -LiteralPath $tokenFile -PathType Leaf)) {
        Write-Host '[INFO] Run start-server.bat -SaveTunnelToken once to prepare for the next reboot.'
      }
      exit 0
    }
  }

  if (-not (Test-Path -LiteralPath $tokenFile -PathType Leaf)) {
    throw 'The Cloudflare Tunnel token has not been saved. Run start-server.bat -SaveTunnelToken once in this Windows account, then run start-server.bat again.'
  }
  try {
    $credential = ConvertTo-SecureString ([IO.File]::ReadAllText($tokenFile))
  } catch {
    throw 'This Windows account could not read the saved Cloudflare Tunnel token. Run start-server.bat -SaveTunnelToken in this account, then run start-server.bat again.'
  }

  $previousToken = [Environment]::GetEnvironmentVariable('TUNNEL_TOKEN', 'Process')
  try {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    [Environment]::SetEnvironmentVariable('TUNNEL_TOKEN', [System.Net.NetworkCredential]::new('', $credential).Password, 'Process')
    $proc = Start-Process -FilePath $portableExe -ArgumentList @('tunnel', '--loglevel', 'info', 'run') `
      -WorkingDirectory $repoRoot -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  } finally {
    [Environment]::SetEnvironmentVariable('TUNNEL_TOKEN', $previousToken, 'Process')
    $credential.Dispose()
  }

  [IO.File]::WriteAllText($pidFile, [string]$proc.Id)
  Wait-TunnelReady $proc
  Write-Host '[OK] E3DAI server and Cloudflare Tunnel started.'
} finally {
  $lock.Dispose()
}
