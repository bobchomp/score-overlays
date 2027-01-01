# start.bat's progress bar for its PowerShell steps (tools.ps1, update.ps1). The same bar as scripts/progress.js:
# one line pinned to the bottom of the window, e.g.  Progress: [ 12%] [#####..........] Updating Score Overlays
# Windows 10 version 1809 or later (older consoles would print the codes as text), in Windows Terminal or the old
# console window: the console's handling of the codes is switched on here. Never in the Score Overlays window
# (SCORE_LAUNCHER) or when the output goes to a file. ASCII only on purpose.

$script:BarOn = $env:SCORE_LAUNCHER -ne '1' -and -not $env:NO_PROGRESS -and [Environment]::OSVersion.Version.Build -ge 17763
try { if ([Console]::IsOutputRedirected) { $script:BarOn = $false } } catch { $script:BarOn = $false }
if ($script:BarOn) {
  try {
    # ENABLE_VIRTUAL_TERMINAL_PROCESSING (4) on this window's output
    Add-Type -Namespace SOBar -Name Con -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
    $h = [SOBar.Con]::GetStdHandle(-11)
    $mode = [uint32]0
    if (-not [SOBar.Con]::GetConsoleMode($h, [ref]$mode) -or -not [SOBar.Con]::SetConsoleMode($h, ($mode -bor 4))) { $script:BarOn = $false }
  } catch { $script:BarOn = $false }
}
$script:BarReady = $false
$script:BarPct = 0
$script:BarRows = 0

function Set-Bar([int]$Pct, [string]$Label = '') {
  if (-not $script:BarOn) { return }
  try {
    $e = [char]27
    $n = [Console]::WindowHeight
    $cols = [Console]::WindowWidth
    if ($n -lt 6) { return }
    if ($Pct -gt $script:BarPct) { $script:BarPct = [Math]::Min(100, $Pct) }
    $p = $script:BarPct
    $region = $e + '7' + $e + '[1;' + ($n - 1) + 'r' + $e + '8'
    if (-not $script:BarReady) {
      [Console]::Write("`n" + $region + $e + '[1A')
      $script:BarReady = $true; $script:BarRows = $n
    } elseif ($n -ne $script:BarRows) { [Console]::Write($region); $script:BarRows = $n }
    $head = ' Progress: [' + $p.ToString().PadLeft(3) + '%] '
    $text = ''; if ($Label) { $text = ' ' + $Label }
    $width = [Math]::Max(10, [Math]::Min(50, $cols - $head.Length - $text.Length - 4))
    $filled = [int][Math]::Round($width * $p / 100)
    $plain = $head + '[' + ('#' * $filled) + ('.' * ($width - $filled)) + ']' + $text
    if ($plain.Length -gt $cols - 1) { $plain = $plain.Substring(0, $cols - 1) }
    $styled = $e + '[30;42m' + $plain.Substring(0, $head.Length) + $e + '[0m' + $plain.Substring($head.Length)
    [Console]::Write($e + '7' + $e + '[' + $n + ';1H' + $e + '[2K' + $styled + $e + '8' + $e + ']9;4;1;' + $p + [char]7)
  } catch {}
}
