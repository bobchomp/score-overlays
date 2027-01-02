# scripts/export-data.ps1 (export_data.bat) on Windows PowerShell 5.1, run by GitHub Actions on Windows: the file
# it saves opens with the password (as Import settings does), and a too-short password saves nothing.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tmp = $env:RUNNER_TEMP; if (-not $tmp) { $tmp = $env:TEMP }
$out = Join-Path $tmp 'export-test'
if (Test-Path $out) { Remove-Item -Recurse -Force $out }

function Check([bool]$cond, [string]$msg) {
  if (-not $cond) { throw "FAIL: $msg" }
  Write-Host "ok - $msg" -ForegroundColor Green
}

& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\scripts\export-data.ps1" -Folder $out -Password 'match-day-1' | Out-Host
Check ($LASTEXITCODE -eq 0) 'export exits 0'
$files = @(Get-ChildItem $out -Filter 'Score Overlays settings *.json')
Check ($files.Count -eq 1) "one settings file saved ($($files.Name))"
$env:SO_TEST_FILE = $files[0].FullName
Push-Location $repo
& node --input-type=module -e "import fs from 'node:fs'; import { unlockBackup, checkBackup } from './server/backup.js'; const b = unlockBackup(JSON.parse(fs.readFileSync(process.env.SO_TEST_FILE, 'utf8')), 'match-day-1'); checkBackup(b); console.log('unlocked');" | Out-Host
$code = $LASTEXITCODE
Pop-Location
Check ($code -eq 0) 'the file opens with the password, like Import settings'

Remove-Item -Recurse -Force $out
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\scripts\export-data.ps1" -Folder $out -Password 'short' | Out-Host
Check ($LASTEXITCODE -eq 1) 'a too-short password exits 1'
Check (@(Get-ChildItem $out -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) 'and saves nothing'
Write-Host 'Export settings test passed.' -ForegroundColor Green
exit 0
