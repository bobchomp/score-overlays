# import_data.bat: brings in a settings file saved by Export settings (in the dock) or export_data.bat, as the dock's
# Settings -> General -> Import settings does. With the app open it goes through the app, so it shows straight away;
# with it closed, it's written into the app's saved files for next time.
# A file can be dragged onto import_data.bat. For the automated test: -File, -Password, -Teams merge|replace,
# -Match y|n and -Remote y|n (no questions asked).
param([string]$File = '', [string]$Password = $null, [string]$Teams = '', [string]$Match = '', [string]$Remote = '')
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$helper = Join-Path $Root 'scripts\import-data.js'
function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }
function Helper([string]$Cmd, [string]$Path) {
  Push-Location $Root
  try { $out = & node $helper $Cmd $Path; $script:code = $LASTEXITCODE } finally { Pop-Location }
  return $out
}

Say 'Import settings' 'Cyan'
Say 'Brings in a settings file saved by Export settings (in the dock) or export_data.bat.'
Say ''
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Say 'Node.js isn''t installed. Run start.bat first.' 'Red'; exit 1 }
if (-not (Test-Path (Join-Path $Root 'node_modules'))) { Say 'The app isn''t set up yet. Run start.bat first.' 'Red'; exit 1 }

# ---- which file: dragged onto the .bat, or one of the newest on the Desktop and in Downloads, or typed
if (-not $File) {
  $places = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:USERPROFILE 'Downloads')) | Where-Object { $_ -and (Test-Path $_) }
  $found = @($places | ForEach-Object { Get-ChildItem $_ -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(Score Overlays settings|score-overlays-settings).*\.json$' } } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 5)
  if ($found.Count) {
    Say 'Settings files found:'
    for ($i = 0; $i -lt $found.Count; $i++) { Say ("  {0}) {1}   ({2}, {3})" -f ($i + 1), $found[$i].Name, (Split-Path $found[$i].DirectoryName -Leaf), $found[$i].LastWriteTime.ToString('d MMM yyyy HH:mm')) }
    $a = (Read-Host 'Enter for 1, a number, or paste the path of another file').Trim().Trim('"')
    if (-not $a) { $File = $found[0].FullName }
    elseif ($a -match '^\d+$' -and [int]$a -ge 1 -and [int]$a -le $found.Count) { $File = $found[[int]$a - 1].FullName }
    else { $File = $a }
  } else {
    Say 'No settings file found on the Desktop or in Downloads.'
    $File = (Read-Host 'Paste the path of the file (or drag it into this window), then press Enter').Trim().Trim('"')
  }
}
$File = $File.Trim().Trim('"')
if (-not $File -or -not (Test-Path $File -PathType Leaf)) { Say "File not found: $File" 'Red'; exit 1 }
Say "File: $File"
Say ''

# ---- the password, then what's in the file
$tries = 3; if ($Password) { $tries = 1 }
$info = $null
for ($try = 0; $try -lt $tries -and -not $info; $try++) {
  if ($Password) { $p = $Password } else {
    $s = Read-Host 'Password it was exported with' -AsSecureString
    $p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  }
  $env:SO_IMPORT_PASSWORD = $p
  $out = Helper 'describe' $File
  if ($script:code -eq 0) { $info = ($out | Out-String) | ConvertFrom-Json } else { $env:SO_IMPORT_PASSWORD = $null }
}
if (-not $info) { Say ''; Say 'Nothing was imported.' 'Red'; exit 1 }

Say ''
Say ("In the file (saved {0}):" -f ([datetime]$info.exportedAt).ToLocalTime().ToString('d MMM yyyy HH:mm'))
if ($info.teams.Count) { Say ("  Teams: {0}" -f ($info.teams -join ', ')) }
$bits = @()
if ($info.logos) { $bits += "$($info.logos) badge image(s)" }
if ($info.hasTheme) { $bits += 'theme' }
if ($info.hasOptions) { $bits += 'options' }
if ($info.hasReplaySettings) { $bits += 'replay settings' }
if ($info.hasSound) { $bits += 'Sound tab settings' }
if ($bits.Count) { Say ("  Also: {0}" -f ($bits -join ', ')) }
if ($info.match) { Say "  Match: $($info.match)" }
if ($info.remote) { Say "  Remote access: $($info.remote)" }
Say ''

# ---- the same choices as the dock
if (-not $Teams) {
  $a = Read-Host 'Teams: Enter to add and update them (other teams here are kept), or r to replace all teams (any not in the file are deleted)'
  $Teams = 'merge'; if ($a.Trim().ToLower().StartsWith('r')) { $Teams = 'replace' }
}
if ($info.match -and -not $Match) { $Match = Read-Host "Load the match too ($($info.match))? It replaces the match here; Undo in the dock brings it back. (Y/n)" }
if ($info.remote -and -not $Remote) { $Remote = Read-Host "Set up remote access on this PC ($($info.remote))? (Y/n)" }
$env:SO_TEAMS = $Teams
$env:SO_MATCH = if ($info.match -and -not $Match.Trim().ToLower().StartsWith('n')) { '1' } else { '0' }
$env:SO_REMOTE = if ($info.remote -and -not $Remote.Trim().ToLower().StartsWith('n')) { '1' } else { '0' }

$out = Helper 'import' $File
$env:SO_IMPORT_PASSWORD = $null; $env:SO_TEAMS = $null; $env:SO_MATCH = $null; $env:SO_REMOTE = $null
if ($script:code -ne 0) { Say ''; Say 'Nothing more was imported.' 'Red'; exit 1 }
$r = ($out | Out-String) | ConvertFrom-Json
Say ''
Say ("Imported: {0}" -f ($r.imported -join ', ')) 'Green'
if ($r.via -eq 'app') { Say 'The app is open, so it''s in use straight away.' } else { Say 'The app is closed: it''s all there next time you start it.' }
exit 0
