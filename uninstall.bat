@echo off
rem Removes Score Overlays and what start.bat put on this PC: you pick which parts (scripts\uninstall.ps1).
rem It runs from outside this folder, so the folder itself can be removed too.
set "SO_UNINSTALL=%~dp0scripts\uninstall.ps1"
rem not TEMP: with a space in the user name it can be a short path that doesn't work
cd /d "%SystemRoot%"
title Uninstall Score Overlays
powershell -NoProfile -ExecutionPolicy Bypass -File "%SO_UNINSTALL%"
exit /b %errorlevel%
