@echo off
cd /d "%~dp0"
rem Updates Score Overlays and starts it, in the Score Overlays window (no terminal).
rem "update.bat terminal" does the same in this terminal instead (the old way, for troubleshooting).
if /i "%~1"=="terminal" goto terminal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run update.bat again.
  pause
  exit /b 1
)
start "" wscript.exe //nologo "%~dp0scripts\hidden.vbs" "%~dp0." node "scripts\launcher.js" --update
exit /b 0

:terminal
title Score Overlays - update
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1"
if errorlevel 1 (
  echo.
  echo The update did not finish, so the server was not started. See the messages above.
  pause
  exit /b 1
)
echo.
echo Starting the score server...
call "%~dp0start.bat" terminal
