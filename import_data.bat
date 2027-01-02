@echo off
rem Brings in a settings file saved by Export settings (in the dock) or export_data.bat: the same as the dock's
rem Settings -> General -> Import settings. You can drag the file onto this.
cd /d "%~dp0"
title Import Score Overlays settings
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\import-data.ps1" -File "%~1"
echo.
pause
