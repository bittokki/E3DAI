@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\sync-corpus.ps1" %*
exit /b %ERRORLEVEL%
