@echo off
cd /d "%~dp0"
rem Sets up OBS and the Replay OBS on this PC. Run it on a new laptop, or any time: it fixes only what is missing.
title Score Overlays - OBS setup
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org, run update.bat, then run setup-obs.bat again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing dependencies...
  call npm install
)
if not exist .env copy .env.example .env >nul
node scripts\setup-obs.js
echo.
pause
