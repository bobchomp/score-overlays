@echo off
cd /d "%~dp0"
rem Starts Score Overlays (without updating) in the Score Overlays window (no terminal).
rem "start.bat terminal" runs the server in this terminal instead (the old way, for troubleshooting).
if /i "%~1"=="terminal" goto terminal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run start.bat again.
  pause
  exit /b 1
)
if not exist node_modules goto terminal
start "" wscript.exe //nologo "%~dp0scripts\hidden.vbs" "%~dp0." node "scripts\launcher.js"
exit /b 0

:terminal
title Score Overlays
if not exist node_modules (
  echo Installing dependencies...
  call npm install
)
if not exist .env (
  copy .env.example .env >nul
  echo Created .env - edit it to set CONTROL_PIN and your OBS password.
)
call npm start
pause
