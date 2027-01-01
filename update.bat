@echo off
rem Just updates the app: downloads the latest version from GitHub (and anything new it needs), nothing else.
rem Stops the server first if it's running. Start the app again with start.bat.
cd /d "%~dp0"
title Update Score Overlays
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1" -AppOnly
echo.
pause
