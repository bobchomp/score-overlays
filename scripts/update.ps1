# Score Overlays updater - start.bat runs it first, every time.
# Safely pulls the latest version from GitHub:
#   1. checks Git and Node.js are installed (a folder downloaded as a ZIP is made a Git copy first)
#   2. stops the running score server (and its remote-access tunnel)
#   3. backs up and resets any edited files that would block the update
#      (your theme is kept: config/theme.json edits are copied to data/theme.json)
#   4. backs up the settings (data\backups) if there's an update, pulls it and shows what changed
#   5. runs "npm install" only if the dependencies changed
#   6. installs or updates cloudflared if a remote-access tunnel token is set in .env
# Written for Windows PowerShell 5.1 (built into Windows 10/11). ASCII only on purpose.
# -Folder <path> updates a different copy (used by the automated Windows test).
param([string]$Folder = '')

$ErrorActionPreference = 'Continue'   # we check every git/npm exit code ourselves
$bar = Join-Path $PSScriptRoot 'progress.ps1'
if (Test-Path $bar) { . $bar } else { function Set-Bar { } }
if ($Folder) { $root = (Resolve-Path $Folder).Path } else { $root = Split-Path -Parent $PSScriptRoot }
Set-Location $root

# In the Score Overlays window (scripts/launcher.js) each line is tagged with its colour, e.g. "@@Green@@Updated.",
# so the window can show the same colours. In a normal terminal it prints in colour as before.
function Say([string]$msg, [string]$color = 'Gray') {
  if ($env:SCORE_LAUNCHER -eq '1') {
    foreach ($line in ($msg -split "`r?`n")) { [Console]::Out.WriteLine("@@$color@@$line") }
  } else { Write-Host $msg -ForegroundColor $color }
}
function Fail([string]$msg) {
  Say ''
  Say "UPDATE STOPPED: $msg" 'Red'
  Say 'Nothing else was changed. Send a screenshot of this window if you need help.' 'Red'
  exit 1
}
function Run-Git([string[]]$GitArgs) {
  $out = & git @GitArgs 2>&1 | ForEach-Object { "$_" }
  return [pscustomobject]@{ Code = $LASTEXITCODE; Out = ($out -join "`n") }
}

Say ''
Say '=== Score Overlays update ===' 'Cyan'
Say "Folder: $root"

# ---- 1. tools --------------------------------------------------------------
Set-Bar 11 'Updating Score Overlays'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Fail 'Git is not installed (or not on PATH). Install it from https://git-scm.com/download/win and run start.bat again.'
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail 'Node.js is not installed (or not on PATH). Install the LTS version from https://nodejs.org and run start.bat again.'
}
if (-not (Test-Path (Join-Path $root '.git'))) {
  # Downloaded as a ZIP (no Git needed for that): make the folder a Git copy of the latest version, so it can update
  # itself from now on. .env, data and Recordings aren't part of the app's files, so they're kept.
  Say ''
  Say 'This folder was downloaded as a ZIP. Setting it up so it can update itself...' 'Cyan'
  $gitDir = Join-Path $root '.git'
  $origin = 'https://github.com/bobchomp/score-overlays.git'
  if ($env:SCORE_REPO_URL) { $origin = $env:SCORE_REPO_URL }   # the automated test's stand-in for GitHub
  $steps = @(
    @('init', '-q'),
    @('remote', 'add', 'origin', $origin),
    @('fetch', '-q', 'origin', 'main'),
    @('checkout', '-q', '-f', '-B', 'main', 'FETCH_HEAD'),
    @('branch', '-q', '--set-upstream-to=origin/main', 'main')
  )
  foreach ($s in $steps) {
    $r = Run-Git $s
    if ($r.Code -ne 0) {
      Remove-Item -LiteralPath $gitDir -Recurse -Force -ErrorAction SilentlyContinue
      Fail "Couldn't set up the download (is the internet on?):`n$($r.Out)"
    }
  }
  # files from a downloaded ZIP are marked as from the internet, so Windows would warn about each one
  Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
  Say 'Done: it now updates itself each time start.bat runs.' 'Green'
}

# ---- 2. stop the server ----------------------------------------------------
Set-Bar 12 'Stopping the score server'
try {
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
    Where-Object { $_.CommandLine -match 'server[\\/]+index\.js' })
  foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  if ($procs.Count -gt 0) {
    Say "Stopped the running score server ($($procs.Count) process)." 'Yellow'
    Start-Sleep -Seconds 1
  } else {
    Say 'Score server was not running.'
  }
} catch {
  Say 'Could not check for a running server. If its window is still open, close it now.' 'Yellow'
}
# The remote-access tunnel the server started (if any) - the server starts it again afterwards.
$tunnelPid = Join-Path $root 'data\cloudflared.pid'
if (Test-Path $tunnelPid) {
  $tp = 0
  [int]::TryParse(((Get-Content -Raw $tunnelPid) -as [string]).Trim(), [ref]$tp) | Out-Null
  $tproc = $null
  if ($tp -gt 0) { $tproc = Get-Process -Id $tp -ErrorAction SilentlyContinue }
  if ($tproc -and $tproc.ProcessName -eq 'cloudflared') {
    Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue
    Say 'Stopped the remote-access tunnel.' 'Yellow'
  }
  Remove-Item $tunnelPid -Force -ErrorAction SilentlyContinue
}

# ---- 3. local edits that would block the pull ------------------------------
Set-Bar 13 'Checking for edited files'
$before = (Run-Git @('rev-parse', 'HEAD')).Out.Trim()
$status = Run-Git @('status', '--porcelain', '--untracked-files=no')
if ($status.Code -ne 0) { Fail "git status failed:`n$($status.Out)" }
$changed = @()
foreach ($line in ($status.Out -split "`n")) {
  if ($line.Length -gt 3) {
    $path = $line.Substring(3).Trim().Trim('"')
    if ($path -match ' -> ') { $path = ($path -split ' -> ')[-1] }
    if ($path) { $changed += $path }
  }
}
if ($changed.Count -gt 0) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backup = Join-Path $root "data\update-backup\$stamp"
  Say ''
  Say 'These files were edited on this PC and would block the update:' 'Yellow'
  foreach ($f in $changed) {
    $src = Join-Path $root $f
    if (Test-Path $src) {
      $dest = Join-Path $backup $f
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
      Copy-Item -LiteralPath $src -Destination $dest -Force
    }
    Say "  $f" 'Yellow'
    if ($f -eq 'config/theme.json') {
      $userTheme = Join-Path $root 'data\theme.json'
      if (-not (Test-Path $userTheme)) {
        Copy-Item -LiteralPath $src -Destination $userTheme -Force
        Say '    Your theme was moved to data\theme.json and stays in use.' 'Green'
      }
    }
  }
  Say "A copy of each was saved in: $backup" 'Yellow'
  $reset = Run-Git (@('reset', '-q', '--') + $changed)
  $co = Run-Git (@('checkout', '--') + $changed)
  if ($co.Code -ne 0) { Fail "Could not reset the edited files:`n$($co.Out)" }
}

# ---- 4. pull ---------------------------------------------------------------
Set-Bar 14 'Downloading the latest version'
Say ''
Say 'Downloading the latest version...' 'Cyan'
# Is there an update? If so, back up the settings first (data\backups, the last 5 kept; restore one in the dock:
# Settings -> General -> Exports & backup). A backup that fails doesn't stop the update.
$fetch = Run-Git @('fetch', '-q', 'origin', 'main')
if ($fetch.Code -eq 0 -and (Test-Path (Join-Path $root 'scripts\backup-now.js'))) {
  $incoming = (Run-Git @('rev-parse', 'FETCH_HEAD')).Out.Trim()
  if ($incoming -and $incoming -ne $before) {
    Set-Bar 15 'Backing up your settings'
    $bk = & node (Join-Path $root 'scripts\backup-now.js') 'before update' 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -eq 0) { Say ($bk -join "`n") 'Green' } else { Say ($bk -join "`n") 'Yellow' }
  }
}
$pull = Run-Git @('pull', '--ff-only', 'origin', 'main')
if ($pull.Code -ne 0 -and $pull.Out -match 'fast-forward|diverg|unrelated histories') {
  # The download worked, but GitHub's history was rewritten (e.g. old commits tidied up), so this copy can't
  # simply move forward. Nothing here is lost: this copy's commits are kept on a backup branch, files edited
  # on this PC were saved above, and data, .env and your own files aren't touched.
  $keep = "backup-before-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  Run-Git @('branch', '-f', $keep, 'HEAD') | Out-Null
  $reset = Run-Git @('reset', '-q', '--hard', 'FETCH_HEAD')
  if ($reset.Code -ne 0) { Fail "Could not switch to the new version:`n$($reset.Out)" }
  Say "The version on GitHub had its history tidied up, so this copy was switched over to it (the old one is kept as the branch $keep)." 'Yellow'
  $pull = $reset
}
if ($pull.Code -ne 0) {
  if ($pull.Out -match 'untracked working tree files would be overwritten') {
    Fail "A file you added has the same name as one in the update:`n$($pull.Out)`nRename or move that file, then run start.bat again."
  }
  Fail "git pull failed (check the internet connection):`n$($pull.Out)"
}
$after = (Run-Git @('rev-parse', 'HEAD')).Out.Trim()
if ($after -eq $before) {
  Say 'Already up to date.' 'Green'
} elseif ((Run-Git @('merge-base', '--is-ancestor', $before, $after)).Code -ne 0) {
  Say 'Updated.' 'Green'   # after a history tidy-up "what's new" can't be worked out
} else {
  Say 'Updated. What is new:' 'Green'
  $log = Run-Git @('log', '--oneline', '--no-decorate', "$before..$after")
  Say $log.Out
}

# ---- 5. dependencies -------------------------------------------------------
Set-Bar 17 'Checking what the app needs'
$needInstall = -not (Test-Path (Join-Path $root 'node_modules'))
if (-not $needInstall -and $after -ne $before) {
  $deps = Run-Git @('diff', '--name-only', $before, $after, '--', 'package.json', 'package-lock.json')
  if ($deps.Out.Trim()) { $needInstall = $true }
}
if ($needInstall) {
  Say ''
  Say 'Installing updated dependencies (npm install)...' 'Cyan'
  & npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Fail 'npm install failed. Check the internet connection and run start.bat again.' }
}

# ---- 6. remote access: install (or upgrade) cloudflared when a tunnel token is in .env -----
Set-Bar 18 'Checking cloudflared'
$envFile = Join-Path $root '.env'
$wantTunnel = (Test-Path $envFile) -and ((Get-Content $envFile) -match '^\s*CLOUDFLARE_TUNNEL_TOKEN\s*=\s*\S')
if ($wantTunnel) {
  $haveCf = (Get-Command cloudflared -ErrorAction SilentlyContinue) -or
    (Test-Path 'C:\Program Files (x86)\cloudflared\cloudflared.exe') -or (Test-Path 'C:\Program Files\cloudflared\cloudflared.exe')
  if (-not $haveCf) {
    Say ''
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      Say 'Installing cloudflared for remote access (one time)...' 'Cyan'
      & winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
      if ($LASTEXITCODE -ne 0) { Say 'Could not install cloudflared. Remote access stays off; the graphics are not affected.' 'Yellow' }
    } else {
      Say 'Remote access needs cloudflared: download it from https://github.com/cloudflare/cloudflared/releases (Windows .msi). The graphics work without it.' 'Yellow'
    }
  } elseif (Get-Command winget -ErrorAction SilentlyContinue) {
    # Keep it current (the tunnel was stopped above, so the file isn't in use). "No update" is not an error.
    Say ''
    Say 'Checking cloudflared for updates...' 'Cyan'
    $up = & winget upgrade --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
    if ($up -match 'No installed package') {
      # Installed some other way (e.g. the .msi from Cloudflare): let winget take it over and bring it up to date.
      $up = & winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
    }
    if ($LASTEXITCODE -eq 0 -and $up -match 'Successfully installed') { Say 'cloudflared updated.' 'Green' }
    elseif ($up -match 'No (available )?upgrade|No newer package|already installed') { Say 'cloudflared is up to date.' }
    elseif ($LASTEXITCODE -ne 0) { Say 'Could not update cloudflared (remote access keeps using the current version):' 'Yellow'; Say $up.Trim() }
  }
}

Say ''
Say 'Update complete. The overlay and dock reload themselves once the server is running.' 'Green'
Set-Bar 20 'Updated'
exit 0
