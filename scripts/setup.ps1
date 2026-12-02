[CmdletBinding()]
param(
  [string]$CorpusDir = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "Node.js (>= 22.13.0) is required on the server PC."
}

$nodeVer = (node -v).TrimStart('v')
if ([version]($nodeVer -replace '-.*$', '') -lt [version]'22.13.0') {
  throw "Node.js (>= 22.13.0) is required. Found v$nodeVer."
}
Write-Host "[INFO] Detected Node.js v$nodeVer"

if (-not (Test-Path (Join-Path $repoRoot "node_modules\@modelcontextprotocol\sdk"))) {
  Write-Host "[INFO] Installing locked npm dependencies (npm ci)..."
  npm.cmd ci
  if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
}

$envPath = Join-Path $repoRoot ".env"
$envExample = Join-Path $repoRoot ".env.example"
if (-not (Test-Path $envPath)) {
  Copy-Item -Path $envExample -Destination $envPath
  Write-Host "[OK] Created .env from .env.example"
} else {
  Write-Host "[INFO] Existing .env preserved"
}

if (-not [string]::IsNullOrWhiteSpace($CorpusDir)) {
  $resolvedCorpus = (Resolve-Path -LiteralPath $CorpusDir).ProviderPath
  $rawEnv = Get-Content -Path $envPath -Raw -Encoding UTF8
  if ($rawEnv -match '(?m)^[ \t]*E3DAI_CORPUS_DIR[ \t]*=') {
    $rawEnv = [regex]::Replace($rawEnv, '(?m)^[ \t]*E3DAI_CORPUS_DIR[ \t]*=[^\r\n]*', { "E3DAI_CORPUS_DIR=$resolvedCorpus" })
  } else {
    $rawEnv = ([string]$rawEnv).TrimEnd() + "`r`nE3DAI_CORPUS_DIR=$resolvedCorpus`r`n"
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($envPath, $rawEnv, $utf8NoBom)
  Write-Host "[OK] Updated E3DAI_CORPUS_DIR in .env"
}

Write-Host "[INFO] Building SQLite FTS5 search index..."
node --no-warnings=ExperimentalWarning src/cli.mjs build-index
if ($LASTEXITCODE -ne 0) {
  throw "Index build failed."
}
Write-Host "[OK] E3DAI server setup completed."
