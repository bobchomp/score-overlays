@echo off
rem Removes Score Overlays and what start.bat put on this PC: you pick which parts (scripts\uninstall.ps1).
rem It runs from outside this folder, so the folder itself can be removed too.
set "SO_UNINSTALL=%~dp0scripts\uninstall.ps1"
cd /d "%TEMP%"
title Uninstall Score Overlays
powershell -NoProfile -ExecutionPolicy Bypass -File "%SO_UNINSTALL%"
exit /b %errorlevel%
