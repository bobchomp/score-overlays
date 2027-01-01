# Dry run of scripts/uninstall.ps1 on Windows PowerShell 5.1 (run by GitHub Actions on Windows), against stand-in
# folders: a copy of the app with data, recordings and settings, a home with a Replay OBS, a Desktop with the
# shortcuts, and OBS settings with the app's scenes. Programs and admin-only steps are skipped (-NoPrograms).
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tmp = $env:RUNNER_TEMP; if (-not $tmp) { $tmp = $env:TEMP }
$work = Join-Path $tmp 'uninstall-test'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory $work | Out-Null

function Check([bool]$cond, [string]$msg) {
  if (-not $cond) { throw "FAIL: $msg" }
  Write-Host "ok - $msg" -ForegroundColor Green
}

function Build {
  if (Test-Path $work) { Remove-Item -Recurse -Force $work }
  New-Item -ItemType Directory $work | Out-Null
  & git clone --quiet $repo "$work\app" 2>&1 | Out-Null
  $script:app = "$work\app"
  New-Item -ItemType Junction -Path "$app\node_modules" -Target "$repo\node_modules" | Out-Null
  New-Item -ItemType Directory "$app\data\backups", "$app\Recordings\Full matches" -Force | Out-Null
  Set-Content "$app\data\state.json" '{"state":{"rev":3}}'
  Set-Content "$app\Recordings\Full matches\match.mkv" 'video'
  Set-Content "$app\.env" "CONTROL_PIN=1234`nCLOUDFLARE_TUNNEL_TOKEN=abc"
  Set-Content "$app\config\teams\my-own-team.json" '{"name":"Mine"}'
  (Get-Content -Raw "$app\config\theme.json") -replace '"clubName":\s*"[^"]*"', '"clubName": "Edited"' | Set-Content -NoNewline "$app\config\theme.json"
  New-Item -ItemType Directory "$work\home\OBS-Replay\bin", "$work\desk", "$work\appdata\obs-studio\basic\scenes" -Force | Out-Null
  Set-Content "$work\home\OBS-Replay\bin\obs64.exe" 'x'
  Set-Content "$work\desk\Score Overlays.lnk" 'x'
  Set-Content "$work\desk\Replay OBS.lnk" 'x'
  Set-Content "$work\desk\My own file.txt" 'x'
  Set-Content "$work\appdata\obs-studio\user.ini" "[Basic]`nSceneCollectionFile=Untitled"
  Set-Content "$work\appdata\obs-studio\basic\scenes\Untitled.json" '{"scene_order":[{"name":"Main"},{"name":"REPLAY"}],"sources":[{"id":"scene","name":"Main","settings":{"items":[{"name":"Camera","id":1},{"name":"Match Graphics","id":2}]}},{"id":"scene","name":"REPLAY","settings":{"items":[]}},{"id":"dshow_input","name":"Camera"},{"id":"browser_source","name":"Match Graphics"}]}'
}
function Run([string]$pick, [string]$confirm) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\scripts\uninstall.ps1" -Root $app -HomeDir "$work\home" `
    -DesktopDir "$work\desk" -AppDataDir "$work\appdata" -Pick $pick -Confirm $confirm -NoExport -NoPrograms -NoPause | Out-Host
  return $LASTEXITCODE
}

# Not typing UNINSTALL: nothing changes.
Build
Check ((Run '1 2 3 5 6' 'yes') -eq 0) 'cancelled: exits cleanly'
Check ((Test-Path "$app\Recordings\Full matches\match.mkv") -and (Test-Path "$app\.env") -and (Test-Path "$work\home\OBS-Replay")) 'cancelled: nothing removed'

# A mistyped pick stops (in a script; at the keyboard it asks again).
Check ((Run '1 99' 'UNINSTALL') -eq 2) 'a number not in the list is refused'

# Some, not all.
Check ((Run '1 2 3 4 5 6' 'UNINSTALL') -eq 0) 'picked items: exits cleanly'
Check (-not (Test-Path "$app\Recordings")) 'recordings removed'
Check (-not (Test-Path "$app\data\state.json") -and -not (Test-Path "$app\data\backups")) 'data removed'
Check (Test-Path "$app\data\.gitkeep") 'the app''s own data\.gitkeep stays'
Check (-not (Test-Path "$app\config\teams\my-own-team.json")) 'own team removed'
Check (Test-Path "$app\config\teams\riverside.json") 'example team put back'
Check (-not ((Get-Content -Raw "$app\config\theme.json") -match 'Edited')) 'theme edits undone'
Check (-not (Test-Path "$app\.env")) '.env removed'
Check (-not (Test-Path "$work\home\OBS-Replay")) 'Replay OBS removed'
Check (-not (Test-Path "$work\desk\Score Overlays.lnk") -and -not (Test-Path "$work\desk\Replay OBS.lnk")) 'shortcuts removed'
Check (Test-Path "$work\desk\My own file.txt") 'other Desktop files left alone'
$col = Get-Content -Raw "$work\appdata\obs-studio\basic\scenes\Untitled.json" | ConvertFrom-Json
Check (($col.sources | ForEach-Object { $_.name }) -join ',' -eq 'Main,Camera') 'OBS: the app''s scenes and sources removed, yours kept'
Check (Test-Path "$work\appdata\obs-studio\user.ini") 'OBS settings otherwise left alone'
Check (Test-Path "$app\start.bat") 'the app itself left (not picked)'

# The app folder, last, once the uninstaller has finished.
Build
Check ((Run '13' 'UNINSTALL') -eq 0) 'app folder: exits cleanly'
$t = 0; while ((Test-Path $app) -and $t -lt 20) { Start-Sleep -Seconds 1; $t++ }
Check (-not (Test-Path $app)) 'app folder removed after the uninstaller closed'
Check (Test-Path "$work\home\OBS-Replay") 'app folder only: the Replay OBS (not picked) stays'
Check (Test-Path "$repo\node_modules") 'the real node_modules (a junction in the copy) is untouched'

Write-Host 'Uninstaller dry run passed.' -ForegroundColor Green
exit 0
