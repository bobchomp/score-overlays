// Keeps the laptop awake while Score Overlays runs: no sleep, and the screen doesn't dim or turn off.
//
// Uses Windows' own "a presentation is running" request (SetThreadExecutionState) from a small hidden PowerShell
// that lives as long as this process. Nothing in the power settings is changed, so there's nothing to put back:
// when Score Overlays closes (or crashes) the request ends with it. Closing the lid still sleeps the laptop.
// Windows only; does nothing elsewhere.
import { spawn } from 'node:child_process';

const SCRIPT = `
Add-Type -Name Power -Namespace ScoreOverlays -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
[void][ScoreOverlays.Power]::SetThreadExecutionState([uint32]'0x80000003')
while (Get-Process -Id $env:SCORE_PARENT_PID -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 5 }
`;

/** Start keeping the laptop awake until this process ends. Returns a stop() function. */
export function keepAwake() {
  if (process.platform !== 'win32') return () => {};
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, SCORE_PARENT_PID: String(process.pid) },
    });
    child.on('error', () => {});
    return () => { try { child.kill(); } catch {} };
  } catch { return () => {}; }
}
