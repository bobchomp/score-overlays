# Score Overlays tools check - start.bat runs it first, every time.
# Makes sure Node.js (the latest LTS, "long-term support", version) and Git (the latest Git for Windows) are
# installed and up to date, installing or updating them with winget. Without internet it says so and carries on
# with what's there. Node.js isn't updated while Score Overlays is open (it's running on it).
# Written for Windows PowerShell 5.1 (built into Windows 10/11). ASCII only on purpose.
# -DryRun: check and say what would be done, without installing anything (used by the automated Windows test).
param([switch]$DryRun)

$ErrorActionPreference = 'Continue'
$bar = Join-Path $PSScriptRoot 'progress.ps1'
if (Test-Path $bar) { . $bar } else { function Set-Bar { } }

function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }

# "v24.11.1" / "git version 2.51.0.windows.1" -> [version] 24.11.1 / 2.51.0.1
function To-Version([string]$s) {
  $nums = @([regex]::Matches([string]$s, '\d+') | Select-Object -First 4 | ForEach-Object { [int]$_.Value })
  while ($nums.Count -lt 2) { $nums += 0 }
  return [version]($nums -join '.')
}

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Installed-Version([string]$cmd, [string[]]$cmdArgs) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { return $null }
  try { return To-Version ((& $cmd @cmdArgs 2>$null) -join ' ') } catch { return $null }
}

function Get-Json([string]$url) {
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    return Invoke-RestMethod -Uri $url -TimeoutSec 10 -UseBasicParsing -Headers @{ 'User-Agent' = 'score-overlays' }
  } catch { return $null }
}

# The Score Overlays window or server is running on Node.js: updating it now would fail half way
function Ours-Running {
  try {
    $p = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -match 'launcher\.js|server[\\/]+index\.js' })
    return $p.Count -gt 0
  } catch { return $false }
}

function Winget-Install([string]$id, [string]$name) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Say "   winget isn't on this PC, so $name can't be installed from here." 'Yellow'
    return $false
  }
  Say "   Installing $name (say Yes if Windows asks for permission)..." 'Cyan'
  Set-Bar 0 "Installing $name"
  & winget install -e --id $id --silent --accept-source-agreements --accept-package-agreements --disable-interactivity | Out-Host
  $code = $LASTEXITCODE
  Refresh-Path
  # -1978335189: already installed and up to date
  return ($code -eq 0 -or $code -eq -1978335189)
}

$problems = 0

function Check-Tool($t) {
  $have = Installed-Version $t.Cmd $t.Args
  $latest = & $t.Latest
  if ($have -and -not $latest) { Say " - $($t.Name) $have (couldn't check for a newer one: no internet?)"; return }
  if ($have -and $have -ge $latest) { Say " + $($t.Name) $have is the latest" 'Green'; return }
  if ($have) { Say " ! $($t.Name) $latest is out (you have $have)" 'Yellow' }
  else { Say " ! $($t.Name) isn't installed" 'Yellow' }
  if ($DryRun) { Say "   (dry run: would install $($t.Id))"; return }
  if ($have -and $t.Cmd -eq 'node' -and (Ours-Running)) {
    Say '   Score Overlays is open, so Node.js is updated the next time start.bat runs with it closed.' 'Yellow'
    return
  }
  $ok = Winget-Install $t.Id $t.Name
  $now = Installed-Version $t.Cmd $t.Args
  if ($ok -and $now -and (-not $latest -or $now -ge $latest)) { Say " + $($t.Name) $now installed" 'Green' }
  elseif ($now) { Say " ! $($t.Name) is still $now. You can update it from $($t.Url)" 'Yellow' }
  else { Say " x $($t.Name) couldn't be installed. Install it from $($t.Url), then run start.bat again." 'Red'; $script:problems++ }
}

Say ''
Say '=== Node.js and Git ===' 'Cyan'
Set-Bar 1 'Checking Node.js'
Check-Tool @{
  Name = 'Node.js'; Cmd = 'node'; Args = @('-v'); Id = 'OpenJS.NodeJS.LTS'; Url = 'https://nodejs.org (the LTS version)'
  Latest = { $list = Get-Json 'https://nodejs.org/dist/index.json'; if ($list) { To-Version (@($list | Where-Object { $_.lts })[0].version) } }
}
Set-Bar 5 'Checking Git'
Check-Tool @{
  Name = 'Git'; Cmd = 'git'; Args = @('--version'); Id = 'Git.Git'; Url = 'https://git-scm.com/download/win'
  Latest = { $r = Get-Json 'https://api.github.com/repos/git-for-windows/git/releases/latest'; if ($r) { To-Version $r.tag_name } }
}
Set-Bar 10 'Node.js and Git checked'
if ($problems) { exit 1 }
exit 0
