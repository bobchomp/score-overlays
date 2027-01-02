@echo off
rem Saves your settings to one file on the Desktop, locked with a password: the same as the dock's
rem Settings -> General -> Export settings. Bring them back with Import settings in the dock.
cd /d "%~dp0"
title Export Score Overlays settings
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\export-data.ps1"
echo.
pause
