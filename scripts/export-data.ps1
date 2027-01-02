# export_data.bat: saves the same file as the dock's Settings -> General -> Export settings (teams, squads, badges,
# theme, options, replay settings and shortcuts, Sound tab settings, the current match and remote access), locked
# with a password you choose. It's read from the app's saved files, so the app can be open or closed.
# For the automated test: -Folder <dir> -Password <password> (no questions asked).
param([string]$Folder = '', [string]$Password = $null)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }

Say 'Export settings' 'Cyan'
Say 'Saves your teams, squads, badges, theme, options, replay settings, Sound tab settings, the current match and'
Say 'remote access to one file, locked with a password. Import it in the dock: Settings -> General -> Import settings.'
Say 'Not included: the PIN and OBS connection settings (start.bat sets those up on each PC) and the adverts.'
Say ''

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Say 'Node.js isn''t installed, so nothing can be exported. Run start.bat first.' 'Red'; exit 1 }
if (-not (Test-Path (Join-Path $Root 'node_modules'))) { Say 'The app isn''t set up yet. Run start.bat first.' 'Red'; exit 1 }

if (-not $Folder) { $Folder = [Environment]::GetFolderPath('Desktop') }
if (-not (Test-Path $Folder)) { New-Item -ItemType Directory $Folder -Force | Out-Null }
$file = Join-Path $Folder ("Score Overlays settings {0}.json" -f (Get-Date -Format 'yyyy-MM-dd HH.mm'))

$tries = 3; if ($Password) { $tries = 1 }
for ($try = 0; $try -lt $tries; $try++) {
  if ($Password) { $p1 = $Password } else {
    $s1 = Read-Host 'Choose a password (at least 6 characters)' -AsSecureString
    $s2 = Read-Host 'Type it again' -AsSecureString
    $p1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s1))
    $p2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s2))
    if ($p1 -cne $p2) { Say '   They don''t match. Try again.' 'Yellow'; continue }
  }
  $env:SO_EXPORT_PASSWORD = $p1
  Push-Location $Root
  try { & node (Join-Path $Root 'scripts\uninstall-tools.js') export $file | Out-Null; $code = $LASTEXITCODE } finally { Pop-Location; $env:SO_EXPORT_PASSWORD = $null }
  if ($code -eq 0 -and (Test-Path $file)) {
    Say ''
    Say "Saved: $file" 'Green'
    Say 'Keep the password safe: the file can''t be opened without it.'
    exit 0
  }
}
Say ''
Say 'The settings weren''t saved.' 'Red'
exit 1
