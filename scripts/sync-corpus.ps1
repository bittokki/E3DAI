[CmdletBinding()]
param([string]$SourceDir)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $repoRoot 'local'
$destination = Join-Path $localDir 'corpus'
$envPath = Join-Path $repoRoot '.env'

if ([string]::IsNullOrWhiteSpace($SourceDir)) {
  if (Test-Path -LiteralPath $envPath -PathType Leaf) {
    $entry = Get-Content -LiteralPath $envPath -Encoding UTF8 |
      Select-String '^[ \t]*E3DAI_SOURCE_CORPUS_DIR[ \t]*=(.*)$' |
      Select-Object -First 1
    if ($entry) {
      $value = $entry.Matches[0].Groups[1].Value.Trim()
      if ($value -match '^(["''])(.*)\1$') { $value = $Matches[2].Trim() }
      if ($value) {
        $SourceDir = if ([IO.Path]::IsPathRooted($value)) { $value } else { Join-Path $repoRoot $value }
      }
    }
  }
  if (-not $SourceDir) { $SourceDir = Join-Path $repoRoot '..\DRDCI\corpus' }
}

if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
  throw "Source corpus directory not found: $SourceDir"
}
$source = (Resolve-Path -LiteralPath $SourceDir).ProviderPath
$sourcePrefix = $source.TrimEnd('\') + '\'
$destinationPrefix = $destination.TrimEnd('\') + '\'
if ($sourcePrefix.StartsWith($destinationPrefix, [StringComparison]::OrdinalIgnoreCase) -or
    $destinationPrefix.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'The source and destination directories must not overlap.'
}

function Assert-NoReparsePoint($Item) {
  if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "Mirroring requires ordinary files and directories: $($Item.FullName)"
  }
}

foreach ($directory in @($source, $repoRoot, $localDir)) {
  for ($current = $directory; $current; $current = Split-Path -Parent $current) {
    $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
    if ($item) { Assert-NoReparsePoint $item }
  }
}

$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
New-Item -ItemType Directory -Force -Path $localDir | Out-Null
$lockPath = Join-Path $localDir 'sync-corpus.lock'
$lockItem = Get-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
if ($lockItem) { Assert-NoReparsePoint $lockItem }
try {
  $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
  throw "Could not lock the local corpus for sync: $($_.Exception.Message)"
}

try {
  # Walk each tree without descending through junctions or symbolic links.
  $pending = New-Object 'System.Collections.Generic.Stack[System.IO.FileSystemInfo]'
  $pending.Push((Get-Item -LiteralPath $source -Force))
  $existingDestination = Get-Item -LiteralPath $destination -Force -ErrorAction SilentlyContinue
  if ($existingDestination) { $pending.Push($existingDestination) }
  while ($pending.Count -gt 0) {
    $item = $pending.Pop()
    Assert-NoReparsePoint $item
    if ($item.PSIsContainer) {
      foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $pending.Push($child) }
    }
  }

  Write-Host '[INFO] Mirroring the source corpus into local\corpus...'
  & robocopy.exe $source $destination /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS /XJ
  if ($LASTEXITCODE -ge 8) { throw "Robocopy failed with exit code $LASTEXITCODE." }

  Write-Host '[INFO] Building the SQLite index...'
  $cli = Join-Path $repoRoot 'src\cli.mjs'
  & $node --no-warnings=ExperimentalWarning $cli build-index --corpus $destination
  if ($LASTEXITCODE -ne 0) { throw "Index build failed with exit code $LASTEXITCODE." }
  Write-Host '[OK] Corpus sync and index build completed.'
} finally {
  $lock.Dispose()
}
