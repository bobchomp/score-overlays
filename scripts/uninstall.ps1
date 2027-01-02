# Score Overlays uninstaller - uninstall.bat runs it. Lists everything the app and start.bat put on this PC, with
# whether it's here and its size, and removes only what you pick. Nothing is picked unless you type it, and nothing
# is removed until you type UNINSTALL. Order: close the app (and OBS if needed), offer an Export settings file,
# then the app's things in OBS, your data, the Replay OBS, shortcuts, Windows settings, the programs, and the app
# folder last (by a separate window, after this one has closed).
# Written for Windows PowerShell 5.1. ASCII only on purpose.
# For the automated test: -Pick "1 2" -Confirm UNINSTALL -NoExport, and -HomeDir/-DesktopDir/-AppDataDir/-Root to
# use stand-in folders; -NoPrograms skips anything that uninstalls a program or needs admin rights.
param(
  [string]$Pick = $null, [string]$Confirm = $null, [switch]$NoExport, [switch]$NoPrograms, [switch]$NoPause,
  [string]$Root = '', [string]$HomeDir = '', [string]$DesktopDir = '', [string]$AppDataDir = ''
)
$ErrorActionPreference = 'Continue'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$Root = (Resolve-Path $Root).Path
if (-not $HomeDir) { $HomeDir = $env:USERPROFILE }
if (-not $DesktopDir) { $DesktopDir = [Environment]::GetFolderPath('Desktop') }
if (-not $AppDataDir) { $AppDataDir = $env:APPDATA }
# Work from outside the app folder, so it can be removed. Not TEMP: with a space in the user name it can be a short
# 8.3 path (C:\Users\USER1~1\...) that doesn't work on every PC. The Windows folder is always there.
$safeDir = $env:SystemRoot
if (-not $safeDir -or -not (Test-Path -LiteralPath $safeDir)) { $safeDir = 'C:\Windows' }
Set-Location -LiteralPath $safeDir

function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Ask([string]$q) { if ($script:Scripted) { return '' } ; return (Read-Host $q) }
$script:Scripted = [bool]$Pick

# ---- where things are ------------------------------------------------------
$envFile = Join-Path $Root '.env'
function EnvValue([string]$key) {
  if (-not (Test-Path $envFile)) { return '' }
  foreach ($line in Get-Content $envFile) { if ($line -match "^\s*$key\s*=\s*(.*)$") { return $Matches[1].Trim() } }
  return ''
}
$replayDir = EnvValue 'REPLAY_OBS_DIR'
if (-not $replayDir) { $replayDir = Join-Path $HomeDir 'OBS-Replay' }
$obsSettings = Join-Path $AppDataDir 'obs-studio'
$obsProgram = Join-Path $env:ProgramFiles 'obs-studio'
$recordings = Join-Path $Root 'Recordings'
$dataDir = Join-Path $Root 'data'
$shortcuts = @((Join-Path $DesktopDir 'Score Overlays.lnk'), (Join-Path $DesktopDir 'Replay OBS.lnk'))
$tunnelToken = EnvValue 'CLOUDFLARE_TUNNEL_TOKEN'
$uKey = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'

function SizeOf([string[]]$paths) {
  $bytes = 0
  foreach ($p in $paths) {
    if (Test-Path -LiteralPath $p) {
      $m = Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum
      if ($m.Sum) { $bytes += $m.Sum }
    }
  }
  if ($bytes -ge 1GB) { return ('{0:N1} GB' -f ($bytes / 1GB)) }
  if ($bytes -ge 1MB) { return ('{0:N0} MB' -f ($bytes / 1MB)) }
  return ('{0:N0} KB' -f [math]::Max(1, $bytes / 1KB))
}
function Has([string]$cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function ActiveHoursOurs {
  try {
    $k = Get-ItemProperty $uKey -ErrorAction Stop
    return ($k.ActiveHoursStart -eq 8 -and $k.ActiveHoursEnd -eq 23 -and $k.SmartActiveHoursState -eq 0)
  } catch { return $false }
}
function ObsInstalled { return (Test-Path (Join-Path $obsProgram 'bin\64bit\obs64.exe')) }

# ---- the list --------------------------------------------------------------
$items = @(
  @{ N = 1; Label = 'Replay clips and full-match recordings'; Where = $recordings; Here = { Test-Path $recordings }; Size = { SizeOf @($recordings) }; Data = $true },
  @{ N = 2; Label = 'Teams, badges, theme, adverts, backups and match data'; Where = "$dataDir, config\teams, uploaded badges"; Here = { Test-Path $dataDir }; Size = { SizeOf @($dataDir, (Join-Path $Root 'config\teams'), (Join-Path $Root 'public\assets\logos')) }; Data = $true },
  @{ N = 3; Label = "This PC's settings: the PIN and the remote-access key"; Where = $envFile; Here = { Test-Path $envFile }; Data = $true },
  @{ N = 4; Label = "The app's scenes and sources in your main OBS"; Where = 'REPLAY, Clean feed, Adverts, Always-on sound, Camera keys, Match Graphics, Test video, Advert Player (your own scenes and cameras stay)'; Here = { Test-Path $obsSettings } },
  @{ N = 5; Label = 'The Replay OBS (the second copy of OBS, with its settings)'; Where = $replayDir; Here = { Test-Path $replayDir }; Size = { SizeOf @($replayDir) } },
  @{ N = 6; Label = 'The Desktop shortcuts: Score Overlays and Replay OBS'; Where = $DesktopDir; Here = { ($shortcuts | Where-Object { Test-Path $_ }).Count -gt 0 } },
  @{ N = 7; Label = 'Windows Update active hours (8am-11pm): back to Windows choosing them'; Where = 'Windows Update settings'; Here = { ActiveHoursOurs } },
  @{ N = 8; Label = 'cloudflared (remote access)'; Where = 'program'; Here = { Has 'cloudflared' } },
  @{ N = 9; Label = 'OBS Studio'; Where = $obsProgram; Here = { ObsInstalled }; Note = 'other things may use it' },
  @{ N = 10; Label = "OBS's settings and scenes (profiles, scene collections, plugins' settings)"; Where = $obsSettings; Here = { Test-Path $obsSettings }; Size = { SizeOf @($obsSettings) } },
  @{ N = 11; Label = 'Node.js'; Where = 'program'; Here = { Has 'node' }; Note = 'other programs may need it' },
  @{ N = 12; Label = 'Git'; Where = 'program'; Here = { Has 'git' }; Note = 'other programs may need it' },
  @{ N = 13; Label = 'The Score Overlays app folder (includes 1, 2 and 3)'; Where = $Root; Here = { Test-Path $Root }; Size = { SizeOf @($Root) } }
)

Say ''
Say '=== Uninstall Score Overlays ===' 'Cyan'
Say 'Pick what to remove. Nothing is removed until you type UNINSTALL.'
Say ''
foreach ($it in $items) {
  $here = & $it.Here
  $it.Present = $here
  $tag = 'not on this PC'
  if ($here) { $tag = 'here'; if ($it.Size) { $tag = "here, $(& $it.Size)" } }
  $color = 'Gray'; if ($here) { $color = 'White' }
  $note = ''; if ($it.Note) { $note = "  ($($it.Note))" }
  Say ("  {0,2}. {1}  [{2}]{3}" -f $it.N, $it.Label, $tag, $note) $color
  Say "      $($it.Where)" 'DarkGray'
}
Say ''

# ---- choosing --------------------------------------------------------------
function ParsePick([string]$a) {
  $a = ("$a").Trim().ToLower()
  # (the leading comma stops PowerShell turning an empty or one-item list into nothing or a plain number)
  if (-not $a -or $a -eq 'n' -or $a -eq 'none') { return ,@() }
  if ($a -eq 'all') { return ,@($items | Where-Object { $_.Present } | ForEach-Object { $_.N }) }
  $out = @()
  foreach ($p in ($a -split '[\s,]+' | Where-Object { $_ })) {
    $n = 0
    if (-not [int]::TryParse($p, [ref]$n) -or $n -lt 1 -or $n -gt $items.Count) { return $null }
    if ($out -notcontains $n) { $out += $n }
  }
  return ,@($out | Sort-Object)
}
$chosen = $null
while ($null -eq $chosen) {
  $answer = $Pick
  if (-not $script:Scripted) { $answer = Read-Host 'Remove which? Type the numbers (e.g. 1 5 6), or all. Enter cancels' }
  $chosen = ParsePick $answer
  if ($null -eq $chosen) { Say "   Type numbers from 1 to $($items.Count), separated by spaces." 'Yellow'; if ($script:Scripted) { exit 2 } }
}
$chosen = @($chosen | Where-Object { $n = $_; ($items | Where-Object { $_.N -eq $n }).Present })
if ($chosen.Count -eq 0) { Say 'Nothing removed.' 'Green'; if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }; exit 0 }
function Picked([int]$n) { return ($chosen -contains $n) }
# the app folder holds 1-3; OBS's settings hold 4
if (Picked 13) { foreach ($n in 1, 2, 3) { if ((Test-Path $Root) -and ($chosen -notcontains $n)) { $chosen += $n } } }
$chosen = @($chosen | Sort-Object)

Say ''
Say 'This will remove:' 'Yellow'
foreach ($n in $chosen) { $it = $items | Where-Object { $_.N -eq $n }; Say "   $n. $($it.Label)" 'Yellow' }
if ((Picked 1) -or (Picked 2) -or (Picked 3)) { Say '   Recordings and data removed here can''t be got back.' 'Red' }
Say ''
$typed = $Confirm
if (-not $script:Scripted) { $typed = Read-Host 'Type UNINSTALL to go ahead (anything else cancels)' }
if ("$typed".Trim() -cne 'UNINSTALL') { Say 'Cancelled. Nothing was removed.' 'Green'; if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }; exit 0 }

# ---- 1. close the app, the tunnel, the Replay OBS (and OBS when it's needed closed) ----
Say ''
Say 'Closing Score Overlays...' 'Cyan'
try {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($Root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine -match 'server[\\/]+index\.js|scripts[\\/]+launcher\.js' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
} catch {}
$tunnelPid = Join-Path $dataDir 'cloudflared.pid'
if (Test-Path $tunnelPid) {
  $tp = 0; [int]::TryParse(((Get-Content -Raw $tunnelPid) -as [string]).Trim(), [ref]$tp) | Out-Null
  if ($tp -gt 0) { Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue }
}
function ObsProcs([string]$under) {
  return @(Get-Process obs64 -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($under, [StringComparison]::OrdinalIgnoreCase) })
}
foreach ($p in (ObsProcs $replayDir)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
if ((Picked 4) -or (Picked 9) -or (Picked 10)) {
  $open = ObsProcs $obsProgram
  if ($open.Count) {
    Say 'Closing OBS...' 'Cyan'
    foreach ($p in $open) { $p.CloseMainWindow() | Out-Null }
    $t = 0
    while ((ObsProcs $obsProgram).Count -and $t -lt 30) { Start-Sleep -Seconds 1; $t++ }
    while ((ObsProcs $obsProgram).Count) {
      if ($script:Scripted) { Say 'OBS is still open.' 'Red'; exit 1 }
      Read-Host 'OBS is still open. Close it (File > Exit), then press Enter' | Out-Null
    }
  }
}
Start-Sleep -Seconds 1

$done = @(); $failed = @()
function Result([string]$what, [bool]$ok, [string]$why = '') {
  if ($ok) { $script:done += $what; Say "  + $what" 'Green' } else { $script:failed += $what; Say "  x $what $why" 'Red' }
}
function RemovePath([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { return $true }
  Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue
  return -not (Test-Path -LiteralPath $p)
}
$nodeOk = Has 'node'
$gitOk = Has 'git'

# ---- 2. offer an Export settings file first ---------------------------------
if (((Picked 2) -or (Picked 3)) -and -not $NoExport -and -not $script:Scripted -and $nodeOk -and (Test-Path $dataDir)) {
  $a = Read-Host 'Save your settings to the Desktop first, locked with a password, so Import settings can bring them back? (Y/n)'
  if (-not $a.ToLower().StartsWith('n')) {
    $file = Join-Path $DesktopDir ("Score Overlays settings {0}.json" -f (Get-Date -Format 'yyyy-MM-dd'))
    for ($try = 0; $try -lt 3; $try++) {
      $s1 = Read-Host 'Choose a password (at least 6 characters)' -AsSecureString
      $s2 = Read-Host 'Type it again' -AsSecureString
      $p1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s1))
      $p2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s2))
      if ($p1 -cne $p2) { Say '   They don''t match. Try again.' 'Yellow'; continue }
      $env:SO_EXPORT_PASSWORD = $p1
      & node (Join-Path $Root 'scripts\uninstall-tools.js') export $file
      $code = $LASTEXITCODE
      $env:SO_EXPORT_PASSWORD = $null
      if ($code -eq 0) { break }
    }
    if (-not (Test-Path $file)) {
      $a = Read-Host 'The settings weren''t saved. Carry on removing anyway? (y/N)'
      if (-not $a.ToLower().StartsWith('y')) { Say 'Stopped. Nothing was removed.' 'Green'; Read-Host 'Press Enter to close' | Out-Null; exit 0 }
    }
  }
}

Say ''
Say 'Removing...' 'Cyan'

# ---- 3. the app's things in OBS (OBS closed) ---------------------------------
if ((Picked 4) -and -not (Picked 10)) {
  if ($nodeOk) {
    & node (Join-Path $Root 'scripts\uninstall-tools.js') scrub $obsSettings
    Result "The app's scenes and sources in OBS" ($LASTEXITCODE -eq 0)
  } else { Result "The app's scenes and sources in OBS" $false '(Node.js is needed for this and isn''t installed)' }
}

# ---- 4. your data ------------------------------------------------------------
if (Picked 1) { Result 'Recordings' (RemovePath $recordings) }
if (Picked 2) {
  $ok = $true
  foreach ($f in @(Get-ChildItem -LiteralPath $dataDir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne '.gitkeep' })) {
    if (-not (RemovePath $f.FullName)) { $ok = $false }
  }
  # teams and badges you added, and edits to the example ones (the app's own files are put back)
  if ($gitOk -and (Test-Path (Join-Path $Root '.git'))) {
    & git -C $Root checkout -q -- config public/assets/logos 2>$null
    & git -C $Root clean -fdq -- config public/assets/logos 2>$null
    if ($LASTEXITCODE -ne 0) { $ok = $false }
  }
  Result 'Teams, badges, theme, adverts, backups and match data' $ok
}
if (Picked 3) { Result "This PC's settings (.env)" (RemovePath $envFile) }

# ---- 5. the Replay OBS and the shortcuts ----------------------------------------
if (Picked 5) { Result 'The Replay OBS' (RemovePath $replayDir) }
if (Picked 6) {
  $ok = $true; foreach ($s in $shortcuts) { if (-not (RemovePath $s)) { $ok = $false } }
  Result 'The Desktop shortcuts' $ok
}

# ---- 6. Windows settings ---------------------------------------------------------
if ((Picked 7) -and -not $NoPrograms) {
  Say '   (say Yes if Windows asks for permission)' 'DarkGray'
  $inner = "Set-ItemProperty '$uKey' SmartActiveHoursState 1 -Type DWord"
  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))
  try { Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile', '-EncodedCommand', $b64 } catch {}
  Result 'Windows Update active hours back to automatic' (-not (ActiveHoursOurs))
}

# ---- 7. programs -----------------------------------------------------------------
function WingetRemove([string[]]$ids, [string]$name) {
  if (-not (Has 'winget')) { return $false }
  foreach ($id in $ids) {
    & winget uninstall -e --id $id --silent --accept-source-agreements --disable-interactivity | Out-Host
    if ($LASTEXITCODE -eq 0) { return $true }
  }
  return $false
}
if (-not $NoPrograms) {
  if (Picked 8) { Result 'cloudflared' (WingetRemove @('Cloudflare.cloudflared') 'cloudflared') }
  if (Picked 9) {
    $ok = WingetRemove @('OBSProject.OBSStudio') 'OBS Studio'
    if (-not $ok -and (Test-Path (Join-Path $obsProgram 'uninstall.exe'))) {
      Start-Process (Join-Path $obsProgram 'uninstall.exe') -ArgumentList '/S' -Wait
      $ok = -not (ObsInstalled)
    }
    Result 'OBS Studio' $ok
  }
}
if (Picked 10) { Result "OBS's settings and scenes" (RemovePath $obsSettings) }
if (-not $NoPrograms) {
  if (Picked 11) { Result 'Node.js' (WingetRemove @('OpenJS.NodeJS.LTS', 'OpenJS.NodeJS') 'Node.js') }
  if (Picked 12) { Result 'Git' (WingetRemove @('Git.Git') 'Git') }
}

# ---- 8. what's left to do elsewhere ---------------------------------------------------
Say ''
if ($failed.Count) { Say "Couldn't remove: $($failed -join ', '). Close anything that might be using them and run uninstall.bat again." 'Red' }
if ($tunnelToken -and ((Picked 3) -or (Picked 13))) {
  Say 'Remote access: the tunnel and its web address are still on your Cloudflare account. To remove them there:' 'Yellow'
  Say '   Zero Trust > Networks > Tunnels > score-overlays > Delete; Zero Trust > Access > Applications (if you added one);' 'Yellow'
  Say '   and Workers & Pages, if you added the offline page.' 'Yellow'
}

# ---- 9. the app folder, last: a separate window removes it once this one has closed ----
if (Picked 13) {
  Say 'The Score Overlays folder is removed when you close this window.' 'Cyan'
  if (-not $NoPause) { Read-Host 'Press Enter to finish' | Out-Null }
  $cmd = "timeout /t 3 /nobreak >nul & rmdir /s /q `"$Root`""
  Start-Process cmd.exe -ArgumentList '/c', $cmd -WorkingDirectory $safeDir -WindowStyle Hidden
  exit 0
}
Say 'Done.' 'Green'
if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
if ($failed.Count) { exit 1 }
exit 0
