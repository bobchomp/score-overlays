// The "Score Overlays" window: start.bat opens this once it has updated and checked OBS.
//
// A tiny local web page (only reachable from this PC) shown in a Microsoft Edge app window: it runs the score
// server and shows everything it prints, in colour. Closing the window asks "Stop the score graphics?" first.
// While it's open the laptop is kept awake (scripts/keep-awake.js). No dependencies, so it works before "npm install".
//
//   node scripts/launcher.js [--update] [--no-window]
//     --update     run scripts/update.ps1 first
//     --no-window  don't open a window (tests; open the printed address yourself)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keepAwake } from './keep-awake.js';
import { restorePower } from './match-day.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const WANT_UPDATE = args.has('--update');
const NO_WINDOW = args.has('--no-window');
const LAUNCHER_PORT = Number(process.env.SCORE_LAUNCHER_PORT) || 47321;
const TOKEN = crypto.randomBytes(16).toString('hex'); // every action must carry it (stops other web pages poking us)
const WIN = process.platform === 'win32';

// ------------------------------------------------------------------ state shown in the window
const lines = []; // { text, color, src }
const clients = new Set();
let phase = 'starting'; // updating | update-failed | starting | running | stopped
let server = null, updater = null, windowProc = null;
let quitting = false;
let stoppingOnPurpose = false; // Stop server was pressed (not a crash)

function push(text, color = '', src = '') {
  const line = { text: String(text), color, src };
  lines.push(line);
  if (lines.length > 3000) lines.splice(0, lines.length - 3000);
  broadcast('line', line);
}
function setPhase(p) { phase = p; broadcast('phase', { phase, port: serverPort() }); }
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

function serverPort() {
  if (Number(process.env.PORT)) return Number(process.env.PORT); // .env never overrides a PORT already set
  try {
    const m = /^\s*PORT\s*=\s*(\d+)/m.exec(fs.readFileSync(path.join(ROOT, '.env'), 'utf8'));
    if (m) return Number(m[1]);
  } catch {}
  return 3000;
}

/** Feed a child's output in line by line (the updater tags coloured lines as "@@Color@@text"). */
function pipeLines(stream, src, defaultColor = '') {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', d => {
    buf += d;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop();
    for (const raw of parts) {
      const m = /^@@(\w+)@@(.*)$/.exec(raw);
      push(m ? m[2] : raw, m ? m[1] : defaultColor, src);
    }
  });
  stream.on('end', () => { if (buf) push(buf, defaultColor, src); });
}

// ------------------------------------------------------------------ update, then the server
function runUpdate() {
  if (updater) return; // one update at a time
  setPhase('updating');
  const ps = WIN ? 'powershell.exe' : 'pwsh';
  const script = process.env.SCORE_LAUNCHER_UPDATE_SCRIPT || path.join(ROOT, 'scripts', 'update.ps1'); // tests use a stand-in
  updater = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
    cwd: ROOT, windowsHide: true, env: { ...process.env, SCORE_LAUNCHER: '1' },
  });
  pipeLines(updater.stdout, 'update');
  pipeLines(updater.stderr, 'update', 'Red');
  updater.on('error', err => { push(`Could not run the updater: ${err.message}`, 'Red'); updateDone(1); });
  updater.on('exit', code => updateDone(code));
}
function updateDone(code) {
  if (!updater) return;
  updater = null;
  if (quitting) return;
  if (code === 0) { push(''); startServer(); return; }
  push('');
  push('The update did not finish, so the server was not started. See the messages above.', 'Red');
  push('You can try again, or start the server without updating (it runs the version you already have).', 'Yellow');
  setPhase('update-failed');
}

function startServer() {
  if (server) return;
  push('Starting the score server...', 'Cyan');
  setPhase('starting');
  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) push('First run: dependencies are missing. Use start.bat, which installs them.', 'Yellow');
  if (!fs.existsSync(path.join(ROOT, '.env')) && fs.existsSync(path.join(ROOT, '.env.example'))) {
    fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(ROOT, '.env'));
    push('Created .env - edit it to set CONTROL_PIN and your OBS password.', 'Yellow');
  }
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, FORCE_COLOR: '0' },
  });
  pipeLines(server.stdout, 'server');
  pipeLines(server.stderr, 'server', 'Yellow');
  server.stdout.once('data', () => { if (server) setPhase('running'); });
  server.on('exit', code => {
    server = null;
    if (quitting) return;
    push('');
    if (stoppingOnPurpose) push('Score server stopped. The graphics are off until you press Start server.', 'Yellow');
    else push(`The score server stopped${code ? ` (exit code ${code})` : ''}. The graphics are off until it is started again.`, 'Red');
    stoppingOnPurpose = false;
    setPhase('stopped');
  });
}

/** Stop the server properly (it saves and stops its tunnel), forcing it after a few seconds. */
function stopServer() {
  return new Promise(resolve => {
    if (!server) return resolve();
    const s = server;
    const timer = setTimeout(() => { try { s.kill(); } catch {} }, 5000);
    s.once('exit', () => { clearTimeout(timer); resolve(); });
    try { s.send('shutdown'); } catch { try { s.kill(); } catch {} }
  });
}

async function quit({ handover = false } = {}) {
  if (quitting) return;
  quitting = true;
  // the power plan start.bat turned up goes back as it was (not when a newer window takes over: it's still needed)
  if (!handover) restorePower();
  push('Stopping...', 'Cyan');
  try { updater?.kill(); } catch {}
  await stopServer();
  broadcast('bye', {});
  for (const res of clients) res.end();
  try { windowProc?.kill(); } catch {}
  asker.stop();
  setTimeout(() => process.exit(0), 300);
}

/**
 * Exit: close both OBS and then this window. OBS is closed the polite way (as if its X was clicked), so it saves
 * its settings and doesn't offer Safe Mode next time. The score server first stops anything OBS is streaming or
 * recording, which would otherwise make OBS ask "are you sure?" (the Replay OBS asks where nobody can see it).
 */
const OBS_EXE = process.env.SCORE_LAUNCHER_OBS_EXE || 'obs64.exe';
let exiting = false;
async function exitAll() {
  if (exiting || quitting) return;
  exiting = true;
  push('');
  push('Closing OBS...', 'Cyan');
  if (server?.connected) {
    const s = server;
    await new Promise(resolve => {
      const timer = setTimeout(done, 20000);
      function done() { clearTimeout(timer); s.off('message', onMsg); s.off('exit', done); resolve(); }
      function onMsg(m) { if (m === 'obs-outputs-stopped') done(); }
      s.on('message', onMsg);
      s.once('exit', done);
      try { s.send('stop-obs-outputs'); } catch { done(); }
    });
  }
  if (WIN && await obsRunning()) {
    execFile('taskkill.exe', ['/IM', OBS_EXE], { windowsHide: true }, () => {});
    const end = Date.now() + 30000, replayBy = Date.now() + REPLAY_CLOSE_MS, hiddenBy = Date.now() + HIDDEN_CLOSE_MS;
    let forced = false, forcedHidden = false;
    while (await obsRunning() && Date.now() < end) {
      await new Promise(r => setTimeout(r, 500));
      // The Replay OBS is hidden by the clock and often ignores the polite close. It's started with
      // --disable-shutdown-check and only holds the last few seconds of replay buffer, so closing it firmly is
      // safe (the main OBS is never forced while it has a window: it may be asking about something that matters).
      if (!forced && Date.now() > replayBy) {
        forced = true;
        const all = await obsProcesses();
        const replay = all.filter(isReplayObs);
        if (replay.length) {
          push('The Replay OBS did not close by itself: closing it.', 'Yellow');
          await forceClose(replay);
        } else if (all.length) {
          push(`Still open: ${all.map(p => p.path || `OBS (process ${p.id})`).join(', ')}`, 'Gray');
        }
      }
      // Still there and nothing to see of it (no window, only an icon by the clock): that's a Replay OBS too,
      // e.g. one started from another folder.
      if (!forcedHidden && Date.now() > hiddenBy) {
        forcedHidden = true;
        const hidden = (await obsProcesses()).filter(p => !p.window);
        if (hidden.length) {
          push('Closing the OBS that is only by the clock.', 'Yellow');
          await forceClose(hidden);
        }
      }
    }
    if (await obsRunning()) {
      push('OBS is still open. If it is asking a question, answer it.', 'Yellow');
      if ((await obsProcesses()).some(p => isReplayObs(p) || !p.window)) push('The Replay OBS is hidden by the clock: right-click its icon there and pick Exit.', 'Yellow');
      push('Score Overlays closes once OBS has.', 'Yellow');
      while (await obsRunning()) await new Promise(r => setTimeout(r, 1000));
    }
  }
  push('OBS closed.', 'Green');
  quit();
}
const REPLAY_CLOSE_MS = 6000, HIDDEN_CLOSE_MS = 12000;
const REPLAY_OBS_DIR = path.resolve(process.env.REPLAY_OBS_DIR || path.join(os.homedir(), 'OBS-Replay')).toLowerCase();
const isReplayObs = p => !!p.path && path.resolve(p.path).toLowerCase().startsWith(REPLAY_OBS_DIR + path.sep);
/** The running OBS programs: process id, where it runs from, and whether it has a window (not just the clock icon). */
function obsProcesses() {
  return new Promise(resolve => {
    const name = OBS_EXE.replace(/\.exe$/i, '').replace(/'/g, "''");
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-Process -Name '${name}' -ErrorAction SilentlyContinue | ForEach-Object { '{0}|{1}|{2}' -f $_.Id, $_.MainWindowHandle, $_.Path }`],
    { windowsHide: true, timeout: 15000 }, (err, out) => {
      if (err && !out) { push(`Could not list the OBS programs: ${err.message}`, 'Gray'); return resolve([]); }
      resolve(String(out).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const [id, win, ...rest] = l.split('|');
        return { id: Number(id), window: Number(win) !== 0, path: rest.join('|') };
      }).filter(p => p.id));
    });
  });
}
function forceClose(procs) {
  return new Promise(resolve => {
    execFile('taskkill.exe', ['/F', '/T', ...procs.flatMap(p => ['/PID', String(p.id)])], { windowsHide: true }, (err, _out, errOut) => {
      if (err) push(`Windows would not close it: ${String(errOut || err.message).trim()}`, 'Red');
      resolve();
    });
  });
}
function obsRunning() {
  return new Promise(resolve => {
    execFile('tasklist.exe', ['/FI', `IMAGENAME eq ${OBS_EXE}`, '/NH', '/FO', 'CSV'], { windowsHide: true },
      (err, out) => resolve(!err && out.toLowerCase().includes(`"${OBS_EXE.toLowerCase()}"`)));
  });
}

// ------------------------------------------------------------------ the window
function edgePath() {
  const candidates = [
    `${process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles || 'C:\\Program Files'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.LOCALAPPDATA || ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  return candidates.find(p => fs.existsSync(p));
}
function openWindow() {
  const url = `http://127.0.0.1:${LAUNCHER_PORT}/?t=${TOKEN}`;
  if (NO_WINDOW) { console.log(`Score Overlays window: ${url}`); return; }
  const edge = WIN && edgePath();
  if (edge) {
    // Its own profile, so this is a separate app window (not a tab in someone's browser).
    const profile = path.join(process.env.LOCALAPPDATA || ROOT, 'ScoreOverlays', 'window');
    windowProc = spawn(edge, [`--app=${url}`, `--user-data-dir=${profile}`, '--window-size=900,640', '--no-first-run', '--no-default-browser-check'], { detached: true, stdio: 'ignore' });
    windowProc.unref();
  } else if (WIN) {
    spawn('cmd.exe', ['/c', 'start', '""', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } else {
    console.log(`Open ${url}`);
  }
}

/** The window was closed: ask before stopping. "No" opens it again. */
let closeTimer = null;
function windowGone() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(async () => {
    if (clients.size || quitting) return; // it came back (e.g. the page was reloaded)
    const stop = await confirmStop();
    if (clients.size || quitting) return;
    if (stop) quit(); else openWindow();
  }, 700); // long enough for a page reload to reconnect, short enough to feel immediate
}
function confirmStop() {
  if (!server && !updater) return Promise.resolve(true); // nothing running: just close
  if (process.env.SCORE_LAUNCHER_CONFIRM) return Promise.resolve(process.env.SCORE_LAUNCHER_CONFIRM === 'yes');
  if (!WIN) return Promise.resolve(true);
  const what = server ? 'Stop the score graphics?\n\nThe overlay, dock and replays stop working until you run start.bat again.'
    : 'Stop updating and close Score Overlays?';
  return asker.ask(what);
}

// A normal Windows question box, on top of other windows, with "No" as the safe default. PowerShell takes a few
// seconds to start and load the dialog code, so one is started in the background ahead of time and waits; asking
// then shows the box straight away. If that helper isn't available, a fresh PowerShell is used (slower).
const ASKER_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $msg = $line.Replace('\\n', [Environment]::NewLine)
  $r = [System.Windows.Forms.MessageBox]::Show($msg, 'Score Overlays', 'YesNo', 'Warning', 'Button2', [System.Windows.Forms.MessageBoxOptions]::DefaultDesktopOnly)
  [Console]::Out.WriteLine([string]$r)
}`;
const asker = {
  proc: null, out: '', waiting: null,
  warm() {
    if (!WIN || this.proc) return;
    // Tests can't click a box, so SCORE_LAUNCHER_ASKER_FAKE answers for it (everything else is the real thing).
    const script = process.env.SCORE_LAUNCHER_ASKER_FAKE
      ? ASKER_SCRIPT.replace(/\[System\.Windows\.Forms\.MessageBox\]::Show\([^\n]*\)/, `'${process.env.SCORE_LAUNCHER_ASKER_FAKE === 'yes' ? 'Yes' : 'No'}'`)
      : ASKER_SCRIPT;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      this.out += d;
      const i = this.out.indexOf('\n');
      if (i < 0 || !this.waiting) return;
      const answer = this.out.slice(0, i).trim();
      this.out = '';
      const w = this.waiting; this.waiting = null;
      w(answer === 'Yes');
    });
    const gone = () => { if (this.proc === p) this.proc = null; if (this.waiting) { const w = this.waiting; this.waiting = null; w(null); } };
    p.on('exit', gone);
    p.on('error', gone);
  },
  async ask(text) {
    this.warm();
    if (this.proc && !this.waiting) {
      const answer = await new Promise(resolve => {
        this.waiting = resolve;
        this.out = '';
        this.proc.stdin.write(`${text.replace(/\r?\n/g, '\\n')}\n`);
      });
      if (answer !== null) return answer;
    }
    // Fallback: a one-off PowerShell (takes a few seconds to appear).
    const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${text.replace(/'/g, "''")}', 'Score Overlays', 'YesNo', 'Warning', 'Button2', [System.Windows.Forms.MessageBoxOptions]::DefaultDesktopOnly)`;
    return new Promise(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true }, (err, out) => resolve(!err && /Yes/.test(out)));
    });
  },
  stop() { try { this.proc?.stdin.end(); this.proc?.kill(); } catch {} },
};

// ------------------------------------------------------------------ local web server for the window
const PAGE = path.join(ROOT, 'scripts', 'launcher.html');
const ICON = path.join(ROOT, 'public', 'assets', 'app-icon.png');

const app = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return fs.createReadStream(PAGE).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/icon.png') {
    res.writeHead(200, { 'content-type': 'image/png' });
    return fs.createReadStream(ICON).pipe(res);
  }
  if (url.searchParams.get('t') !== TOKEN && req.headers['x-token'] !== TOKEN) { res.writeHead(403); return res.end(); }
  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`event: hello\ndata: ${JSON.stringify({ lines, phase, port: serverPort() })}\n\n`);
    clients.add(res);
    clearTimeout(closeTimer);
    req.on('close', () => { clients.delete(res); if (!clients.size) windowGone(); });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/open-url') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
      let link = null;
      try { link = new URL(JSON.parse(body).url); } catch {}
      if (link && (link.protocol === 'http:' || link.protocol === 'https:')) openInBrowser(link.href);
    });
    return;
  }
  if (req.method === 'POST') {
    const act = url.pathname.slice(1);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    if (act === 'start') { if (!server && !updater) startServer(); }
    else if (act === 'retry-update') { if (!server && !updater) runUpdate(); }
    else if (act === 'restart') { stopServer().then(() => { push(''); startServer(); }); }
    else if (act === 'stop') { if (server) { stoppingOnPurpose = true; push('Stopping the score server...', 'Cyan'); stopServer(); } }
    else if (act === 'open-dock') {
      const dock = `http://localhost:${serverPort()}/dock`;
      if (WIN) spawn('cmd.exe', ['/c', 'start', '""', dock], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    } else if (act === 'exit') exitAll();
    else if (act === 'handover') quit({ handover: true }); // a newer Score Overlays window is starting
    return;
  }
  res.writeHead(404); res.end();
});

/** Open a web address in the usual browser. explorer.exe takes it as one argument (no command line to break out of). */
function openInBrowser(href) {
  if (WIN) spawn('explorer.exe', [href], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  else console.log(`Open ${href}`);
}

// One window at a time: if another is already running, it closes (and stops its server) for this one.
let started = false;
function listen(triesLeft = 20) {
  app.once('error', async err => {
    if (err.code !== 'EADDRINUSE' || !triesLeft) { console.error(err); process.exit(1); }
    if (triesLeft === 20) await askOldToQuit();
    setTimeout(() => listen(triesLeft - 1), 500);
  });
  // Every listen() call queues its callback, and a failed try leaves its callback queued, so after a handover
  // they would all run at once (two updates fighting over git). Only the first one may start things.
  app.listen(LAUNCHER_PORT, '127.0.0.1', () => {
    if (started) return;
    started = true;
    openWindow();
    if (!process.env.SCORE_LAUNCHER_CONFIRM) asker.warm(); // have the close question ready before it's needed
    if (!process.env.SCORE_LAUNCHER_CONFIRM) keepAwake(); // ends with this window (not in tests)
    if (WANT_UPDATE) runUpdate(); else startServer();
  });
}
function askOldToQuit() {
  return new Promise(resolve => {
    // The old window's token is unknown, so ask through its one token-free door: the page tells it to hand over.
    const req = http.request({ host: '127.0.0.1', port: LAUNCHER_PORT, path: '/handover-request', method: 'POST', headers: { 'x-score-launcher': '1' } }, r => { r.resume(); r.on('end', resolve); });
    req.on('error', resolve);
    req.end();
  });
}
// Token-free handover door (only from this PC): a second launch replaces the first. It needs a custom header,
// which web pages can't send to us without our permission, so a website can't use it to stop the graphics.
app.prependListener('request', req => {
  if (req.method === 'POST' && req.url === '/handover-request' && req.headers['x-score-launcher'] === '1') req.url = `/handover?t=${TOKEN}`;
});

listen();
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
