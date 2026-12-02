[CmdletBinding()]
param(
  [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $repoRoot 'local\distribution' }
$outputRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
[IO.Directory]::CreateDirectory($outputRoot) | Out-Null

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$skillFile = 'skills/e3dai/SKILL.md'
$installerFiles = @(
  'client/scripts/configure-windows.ps1',
  'client/scripts/install.ps1',
  'client/scripts/verify.ps1',
  $skillFile
)
$buffer = [IO.MemoryStream]::new()
try {
  $archive = [IO.Compression.ZipArchive]::new($buffer, [IO.Compression.ZipArchiveMode]::Create, $true)
  try {
    foreach ($file in $installerFiles) {
      [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $repoRoot $file), $file) | Out-Null
    }
  } finally {
    $archive.Dispose()
  }
  $payload = [Convert]::ToBase64String($buffer.ToArray(), [Base64FormattingOptions]::InsertLineBreaks)
} finally {
  $buffer.Dispose()
}

$launcher = @'
@echo off
setlocal
set "E3DAI_INSTALLER_FILE=%~f0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; $status = 1; $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()); $temp = Join-Path $tempRoot ('e3dai-setup-' + [guid]::NewGuid().ToString('N')); try { Add-Type -AssemblyName System.IO.Compression.FileSystem; $lines = [IO.File]::ReadAllLines($env:E3DAI_INSTALLER_FILE); $data = $lines[([Array]::IndexOf($lines,'rem E3DAI_PAYLOAD') + 1)..($lines.Length - 1)]; [IO.Directory]::CreateDirectory($temp) | Out-Null; $zip = Join-Path $temp 'installer.zip'; [IO.File]::WriteAllBytes($zip,[Convert]::FromBase64String(($data -join ''))); [IO.Compression.ZipFile]::ExtractToDirectory($zip, $temp); & (Join-Path $temp 'client\scripts\configure-windows.ps1'); $status = $LASTEXITCODE } catch { Write-Host ('[FAIL] ' + $_.Exception.Message) } finally { if ([IO.Directory]::GetParent($temp).FullName -eq $tempRoot.TrimEnd([char]'\') -and [IO.Directory]::Exists($temp)) { [IO.Directory]::Delete($temp,$true) } }; exit $status"
set "E3DAI_SETUP_RESULT=%ERRORLEVEL%"
pause
exit /b %E3DAI_SETUP_RESULT%
rem E3DAI_PAYLOAD
'@
$batch = Join-Path $outputRoot 'E3DAI-Setup.bat'
[IO.File]::WriteAllText($batch, ($launcher -replace '\r?\n', "`r`n") + "`r`n" + $payload + "`r`n", [Text.Encoding]::ASCII)

$skillZip = Join-Path $outputRoot 'E3DAI-Skill.zip'
$skillStream = [IO.File]::Create($skillZip)
try {
  $archive = [IO.Compression.ZipArchive]::new($skillStream, [IO.Compression.ZipArchiveMode]::Create, $true)
  try {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $repoRoot $skillFile), 'e3dai/SKILL.md') | Out-Null
  } finally {
    $archive.Dispose()
  }
} finally {
  $skillStream.Dispose()
}

Write-Host $batch
Write-Host $skillZip
