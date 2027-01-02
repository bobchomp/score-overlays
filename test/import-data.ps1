# scripts/import-data.ps1 (import_data.bat) on Windows PowerShell 5.1, run by GitHub Actions on Windows, in a copy of
# the app with the app closed: a file from export_data.bat brings back a deleted team and the match, and a wrong
# password imports nothing.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tmp = $env:RUNNER_TEMP; if (-not $tmp) { $tmp = $env:TEMP }
$work = Join-Path $tmp 'import-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory $work | Out-Null

function Check([bool]$cond, [string]$msg) {
  if (-not $cond) { throw "FAIL: $msg" }
  Write-Host "ok - $msg" -ForegroundColor Green
}

& git clone --quiet $repo "$work\app" 2>&1 | Out-Null
$app = "$work\app"
New-Item -ItemType Junction -Path "$app\node_modules" -Target "$repo\node_modules" | Out-Null
Set-Content "$app\.env" "PORT=3977`nCONTROL_PIN=123456"

& powershell -NoProfile -ExecutionPolicy Bypass -File "$app\scripts\export-data.ps1" -Folder "$work\out" -Password 'match-day-1' | Out-Host
$file = @(Get-ChildItem "$work\out" -Filter '*.json')[0].FullName
Check (Test-Path $file) 'exported a settings file to import'

$team = @(Get-ChildItem "$app\config\teams" -Filter '*.json')[0]
Remove-Item $team.FullName
Check (-not (Test-Path $team.FullName)) "team $($team.Name) deleted before the import"

& powershell -NoProfile -ExecutionPolicy Bypass -File "$app\scripts\import-data.ps1" -File $file -Password 'wrong-password' -Teams merge -Match y -Remote n | Out-Host
Check ($LASTEXITCODE -eq 1) 'a wrong password exits 1'
Check (-not (Test-Path $team.FullName)) 'and imports nothing'

& powershell -NoProfile -ExecutionPolicy Bypass -File "$app\scripts\import-data.ps1" -File $file -Password 'match-day-1' -Teams merge -Match y -Remote n | Out-Host
Check ($LASTEXITCODE -eq 0) 'import exits 0'
Check (Test-Path $team.FullName) "team $($team.Name) is back"
Check (Test-Path "$app\data\state.json") 'the match is saved in data\state.json'

Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
Write-Host 'Import settings test passed.' -ForegroundColor Green
exit 0
