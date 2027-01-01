@echo off
cd /d "%~dp0"
title Score Overlays
rem The one thing to double-click: makes sure Node.js and Git are up to date, updates Score Overlays, checks this PC and OBS (and sets up anything missing,
rem e.g. on a new laptop), opens both OBS, then opens the Score Overlays window.
rem   start.bat            the normal way
rem   start.bat setup      ask every question again (cameras, frame rate, settings you said no to)
rem   start.bat terminal   run the server in this window instead (for troubleshooting)
rem First: Node.js (latest LTS) and Git (latest), installed or updated with winget if needed
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\tools.ps1"
rem pick up a fresh install or update without reopening this window
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%p"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org, then run start.bat again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1"
if errorlevel 1 (
  echo.
  choice /c YN /m "The update didn't finish. Start the version you already have"
  if errorlevel 2 exit /b 1
)
if not exist node_modules (
  echo Installing what the app needs...
  call npm install
)
if not exist .env copy .env.example .env >nul
node scripts\start.js %*
if errorlevel 1 pause
