// start.bat's progress bar: one line pinned to the bottom of the window while everything above it scrolls, e.g.
//   Progress: [ 59%] [##################...........] Checking OBS
// (the bottom line is kept out of the scrolling area, the way apt does it). The same percentage shows on the
// Windows Terminal tab and taskbar icon. The two PowerShell steps before this (scripts/progress.ps1) draw the
// first part of the same bar. Not on Windows older than 10 version 1809, which would print the codes as text.
import os from 'node:os';

const ESC = '\x1b';

/**
 * Can this window draw the bar? Windows' console understands these codes from Windows 10 version 1809 (build 17763),
 * in Windows Terminal and the old console window alike (Node switches them on). WT_SESSION isn't enough on its own:
 * Windows Terminal doesn't set it when a double-clicked .bat is handed to it.
 */
export function canDraw(env = process.env, platform = process.platform, release = os.release()) {
  if (env.SCORE_LAUNCHER === '1' || env.NO_PROGRESS) return false;
  if (platform !== 'win32') return true;
  if (env.WT_SESSION) return true;
  return Number(String(release).split('.')[2]) >= 17763;
}

export function barLine(pct, label, cols) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const head = ` Progress: [${String(p).padStart(3)}%] `;
  const text = label ? ` ${label}` : '';
  const width = Math.max(10, Math.min(50, cols - head.length - text.length - 4));
  const filled = Math.round((width * p) / 100);
  const bar = `[${'#'.repeat(filled)}${'.'.repeat(width - filled)}]`;
  const plain = `${head}${bar}${text}`.slice(0, cols - 1);
  // the "Progress: [ 59%]" part highlighted, like apt
  return { plain, styled: `${ESC}[30;42m${plain.slice(0, head.length)}${ESC}[0m${plain.slice(head.length)}` };
}

export function createProgress(out = process.stdout, env = process.env) {
  const on = !!out.isTTY && canDraw(env);
  let pct = 0, label = '', ready = false, rows = 0;
  const region = n => `${ESC}7${ESC}[1;${n - 1}r${ESC}8`;

  function draw() {
    if (!on) return;
    const n = out.rows || 24;
    if (n < 6) return;
    if (!ready) { out.write(`\n${region(n)}${ESC}[1A`); ready = true; rows = n; } // a line for the bar, then pin it
    else if (n !== rows) { out.write(region(n)); rows = n; } // the window was resized
    const { styled } = barLine(pct, label, out.columns || 80);
    out.write(`${ESC}7${ESC}[${n};1H${ESC}[2K${styled}${ESC}8${ESC}]9;4;1;${Math.round(pct)}\x07`);
  }
  if (on) out.on?.('resize', () => { if (ready) draw(); });

  return {
    on,
    /** Move the bar on (never backwards) and say what's happening. */
    set(p, text) {
      pct = Math.max(pct, Math.min(100, p));
      if (text !== undefined) label = text;
      draw();
    },
    /** Take the bar away and give the whole window back to scrolling text. */
    done() {
      if (!on || !ready) return;
      const n = out.rows || 24;
      out.write(`${ESC}7${ESC}[r${ESC}[${n};1H${ESC}[2K${ESC}8${ESC}]9;4;0;0\x07`);
      ready = false;
    },
  };
}
