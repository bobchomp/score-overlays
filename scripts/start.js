// start.bat (after the update): checks this PC and both OBS, sets up anything missing, opens both OBS, then hands
// over to the Score Overlays window. On a new laptop it sets everything up; on match days everything is already
// there, so it just ticks through. It only asks questions when something is missing or different.
//
//  1. A PIN for the dock (.env), and (if a Cloudflare tunnel is set up) remote access this time or not
//     Match-day checks (Windows): on the charger (and the power plan on full performance until the app closes),
//     Windows Update's active hours and a restart it's waiting for, apps that compete for the upload or webcam,
//     cable or Wi-Fi signal, and the upload speed (which sets the stream bitrate in step 4)
//  2. OBS Studio installed (installs it with winget if not)
//  3. Both OBS: WebSocket server on, with the port and password in .env; no first-run wizard
//  4. The main OBS: stream encoder and bitrate, full-match recording, sound (asks before changing)
//  5. The Replay OBS: a portable copy of OBS in %USERPROFILE%\OBS-Replay, Replay Buffer on (20 s, saving to the
//     Recordings folder, starting by itself), hidden in the system tray, a "Replay OBS" shortcut on the Desktop
//  6. A "Score Overlays" shortcut on the Desktop (runs start.bat)
//  7. Opens both OBS, then the same checks as the dock's "Set up OBS…": scenes, sources, video, cameras, sound.
//     With one camera, the main OBS shares it with the Replay OBS through its Virtual Camera (a "Clean feed"
//     scene): OBS reads that setting when it starts, so it's written while OBS is closed.
//  8. Deletes uploaded pictures nothing uses any more
//  9. Opens the Score Overlays window (or, with "terminal", runs the server here)
//
//   node scripts/start.js [setup] [terminal] [--no-launch]
//     setup        ask every question again (cameras, frame rate, settings you said no to)
//     terminal     run the server in this terminal instead of the Score Overlays window
//     --no-launch  stop after the checks (tests)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { ROOT, DATA_DIR, CONFIG_DIR, LOGOS_DIR, START_RESULTS_FILE, remoteWanted, loadEnv, setEnvValues, loadObsConfig, readJson, writeJsonAtomic } from '../server/config.js';
import { ObsLink } from '../server/obs.js';
import { createObsSetup, FPS_OPTIONS, defaultReplayFolder, SHARED_SCENE } from '../server/obs-setup.js';
import { replayCopyFilter, removeReplaySkips, websocketPlan, iniGet, iniSet, replayProfile, pickEncoder, nvencTestResult, nvencFromLog, nvidiaDriver, NVENC_MIN_DRIVER, usableEncoder, mainProfilePlan, applyProfileChanges, ENCODER_NAMES, STREAM_BITRATE, readCameraKeys, writeCameraKeys, readVcamScene, writeVcamScene, fixMissingClips } from './obs-files.js';
import { REPLAY_SCENE, REPLAY_PLAYER } from '../server/replays.js';
import { ADVERT_PLAYER } from '../server/adverts.js';
import { CameraKeys } from '../server/camera-keys.js';
import { streamSettingsProblem, STREAM_KEY_FIX } from '../server/health.js';
import { keepAwake } from './keep-awake.js';
import { createProgress } from './progress.js';
import {
  powerStatus, boostPower, restorePower, keepAwakeWithLidClosed, restartPending, readActiveHours, activeHoursCover, setActiveHours, ACTIVE_HOURS,
  runningCompeting, pickApps, pickNumbers, closeApp, wiredUp, wlanStatus, signalRating, measureUpload, bitrateFor, mbps,
} from './match-day.js';
import { deleteUnusedImages } from './unused-images.js';

const WIN = process.platform === 'win32';
const ARGS = new Set(process.argv.slice(2).map(a => a.toLowerCase()));
const ASK_ALL = ARGS.has('setup');
const IN_TERMINAL = ARGS.has('terminal');
const REPLAY_ARGS = ['--portable', '--multi', '--disable-shutdown-check', '--startreplaybuffer', '--minimize-to-tray', '--disable-updater'];
// with one camera, the main OBS shares it with the Replay OBS through its Virtual Camera
const sharedCamera = () => (readJson(SETUP_FILE, {}) || {}).sharedCamera === true;
const mainArgs = () => (sharedCamera() ? ['--startvirtualcam'] : []);
const SETUP_FILE = path.join(DATA_DIR, 'obs-setup.json');
// the bar along the bottom of the window (the PowerShell steps before this took it to 20%)
const bar = createProgress();
const step = (pct, text) => bar.set(pct, text);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
// Everything shown here is also saved to data/start-log.txt (the last run only), to look back at afterwards.
const LOG_FILE = path.join(DATA_DIR, 'start-log.txt');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(LOG_FILE, `start.bat ${new Date().toLocaleString()}\n`); } catch {}
const logLine = s => { try { fs.appendFileSync(LOG_FILE, `${s}\n`); } catch {} };
const say = (s = '') => { console.log(s); logLine(s); };
const ok = s => say(` \u2713 ${s}`);
const fixed = s => say(` + ${s}`);
// what's still wrong at the end goes to the dock's pre-match check too (this window is gone by then)
const results = { problems: [], warnings: [] };
const bad = s => { problems++; results.problems.push(s); say(` \u2717 ${s}`); };
const warn = s => { results.warnings.push(s); say(` ! ${s}`); }; // worth knowing, but not stopping for
function saveResults(extra = {}) {
  try { writeJsonAtomic(START_RESULTS_FILE, { at: new Date().toISOString(), ...results, fixes, ...extra }); } catch {}
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fixes = 0;
let problems = 0;
const envChanges = {};

function ps(command, env = {}) {
  return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }).trim();
}
const knownFolder = name => { try { return ps(`[Environment]::GetFolderPath('${name}')`); } catch { return ''; } };

// ---------------------------------------------------------------- finding OBS
function obsFolderFromRegistry() {
  for (const key of ['HKLM\\SOFTWARE\\OBS Studio', 'HKLM\\SOFTWARE\\WOW6432Node\\OBS Studio']) {
    try {
      const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true });
      const m = out.match(/REG_SZ\s+(.+)/);
      if (m) return m[1].trim();
    } catch {}
  }
  return null;
}
function findMainObs() {
  const candidates = [obsFolderFromRegistry(), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'obs-studio'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'obs-studio')];
  return candidates.find(d => d && fs.existsSync(path.join(d, 'bin', '64bit', 'obs64.exe'))) || null;
}
const exeOf = dir => path.join(dir, 'bin', '64bit', 'obs64.exe');

/** Paths of the OBS programs running now. */
function runningObs() {
  try { return ps('Get-Process obs64 -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean); } catch { return []; }
}
const isRunning = exe => runningObs().includes(exe.toLowerCase());

async function ask(q, def = '') {
  const a = (await rl.question(`   ${q}${def ? ` [${def}]` : ''}: `)).trim();
  logLine(`   ${q}: ${a || `(Enter) ${def}`}`);
  return a || def;
}
async function waitClosed(exe, what) {
  if (!isRunning(exe)) return true;
  const how = /replay/i.test(what) ? 'right-click its icon by the clock (you may need the ^ arrow) → Exit' : 'File → Exit';
  say(`   ${what} is open. Close it (${how}), then press Enter. (Type s and Enter to skip this step.)`);
  while (isRunning(exe)) {
    const a = (await rl.question('   > ')).trim().toLowerCase();
    if (a === 's') return false;
    if (isRunning(exe)) say('   Still open…');
  }
  return true;
}

function start(exe, args) {
  spawn(exe, args, { cwd: path.dirname(exe), detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

// ---------------------------------------------------------------- steps
async function stepInstall() {
  let dir = findMainObs();
  if (dir) { ok(`OBS Studio installed (${dir})`); return dir; }
  say(' OBS Studio isn\'t installed.');
  if ((await ask('Install it now with winget? (Y/n)', 'Y')).toLowerCase().startsWith('n')) { bad('OBS Studio not installed'); return null; }
  const r = spawnSync('winget', ['install', '-e', '--id', 'OBSProject.OBSStudio', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'inherit' });
  dir = findMainObs();
  if (!dir) { bad(`Couldn't install OBS${r.error ? ` (${r.error.message})` : ''}. Install it from obsproject.com and run start.bat again.`); return null; }
  fixed(`OBS Studio installed (${dir})`); fixes++;
  return dir;
}

/** Version numbers like "31.0.3" → [31, 0, 3]; compare() > 0 when a is newer. */
const verParts = v => String(v || '').replace(/^v/i, '').split(/[.\s-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
const verNewer = (a, b) => { const x = verParts(a), y = verParts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

/**
 * Is there a newer OBS than this one? Asks OBS's GitHub releases page (5 s at most; no internet = skipped). If there
 * is, installs it straight away: the official installer, run quietly (Windows asks for administrator access once).
 * Skipped while OBS is open. The Replay OBS then follows it in the next step.
 */
async function stepObsUpdate(mainDir) {
  const exe = exeOf(mainDir);
  let have = '';
  try { have = ps(`(Get-Item -LiteralPath $env:OBS_EXE).VersionInfo.ProductVersion`, { OBS_EXE: exe }); } catch {}
  if (!have) return;
  let latest = null;
  try {
    const r = await fetch('https://api.github.com/repos/obsproject/obs-studio/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'score-overlays' }, signal: AbortSignal.timeout(5000),
    });
    if (r.ok) latest = await r.json();
  } catch {}
  if (!latest?.tag_name) { ok(`OBS ${have} (couldn't check for a newer one)`); return; }
  const newest = latest.tag_name.replace(/^v/i, '');
  if (!verNewer(newest, have)) { ok(`OBS ${have} is the latest`); return; }
  const asset = (latest.assets || []).find(a => /windows.*installer\.exe$/i.test(a.name) && !/arm64/i.test(a.name));
  say(` ! OBS ${newest} is out (you have ${have}): updating.`);
  if (!asset) { say('   Get it from obsproject.com when you have time.'); return; }
  // updated straight away (like cloudflared), but never while OBS is open: that could be in the middle of a match
  if (isRunning(exe)) { say('   OBS is open, so it was left as it is: it updates the next time start.bat runs with OBS closed.'); return; }
  const file = path.join(os.tmpdir(), asset.name);
  try {
    say(`   Downloading ${asset.name} (${Math.round(asset.size / 1048576)} MB)…`);
    const r = await fetch(asset.browser_download_url, { headers: { 'user-agent': 'score-overlays' }, signal: AbortSignal.timeout(10 * 60000) });
    if (!r.ok) throw new Error(`download answered ${r.status}`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    say('   Installing (say Yes if Windows asks for administrator access)…');
    ps(`$p = Start-Process -FilePath $env:OBS_SETUP -ArgumentList '/S' -Verb RunAs -Wait -PassThru; exit $p.ExitCode`, { OBS_SETUP: file });
  } catch (err) {
    bad(`OBS not updated (${String(err.message || err).split(/\r?\n/)[0]}). You can update it from obsproject.com.`);
    return;
  } finally { try { fs.rmSync(file, { force: true }); } catch {} }
  let now = '';
  try { now = ps(`(Get-Item -LiteralPath $env:OBS_EXE).VersionInfo.ProductVersion`, { OBS_EXE: exe }); } catch {}
  if (now && !verNewer(newest, now)) { fixed(`OBS updated to ${now}`); fixes++; }
  else bad(`OBS still says ${now || have}: the update may not have finished. You can update it from obsproject.com.`);
}

/** Recordings\placeholder.mp4 (a second of black, shipped with the app), and the main OBS's Replay Player and Advert
 *  Player pointed at it if the last clip or advert they played has been deleted, so OBS doesn't ask about a missing file when it opens. */
function stepPlaceholder(configDir, exe) {
  const folder = defaultReplayFolder();
  const placeholder = path.join(folder, 'placeholder.mp4');
  try {
    if (!fs.existsSync(placeholder)) { fs.mkdirSync(folder, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'scripts', 'placeholder.mp4'), placeholder); }
  } catch (err) { bad(`Couldn't put placeholder.mp4 in ${folder}: ${err.message}`); return; }
  if (isRunning(exe)) return; // OBS keeps its scenes in memory and would write over the change
  const names = readJson(path.join(DATA_DIR, 'replays.json'), {})?.settings?.names || {};
  const players = [REPLAY_PLAYER, names.playerB, ADVERT_PLAYER].filter(Boolean);
  try {
    const changed = fixMissingClips(configDir, { players, folder, placeholder, exists: f => fs.existsSync(f) });
    if (changed.length) { fixed(`Main OBS: ${changed.join(', ')} pointed at placeholder.mp4 (its last clip was deleted), so OBS won't ask about a missing file`); fixes++; }
  } catch (err) { bad(`Main OBS: couldn't check the Replay and Advert Players' files: ${err.message}`); }
}

async function stepReplayCopy(mainDir, replayDir) {
  const exe = exeOf(replayDir);
  const mainStat = fs.statSync(exeOf(mainDir));
  const have = fs.existsSync(exe);
  const stale = have && Math.abs(fs.statSync(exe).mtimeMs - mainStat.mtimeMs) > 2000;
  if (have && !stale) ok(`Replay OBS in ${replayDir}`);
  else {
    if (stale && !await waitClosed(exe, 'The Replay OBS')) { bad('Replay OBS not updated (it was open)'); }
    else {
      say(`   ${have ? 'Updating the Replay OBS to match your OBS' : 'Making the Replay OBS (a portable copy of OBS)'}: copying to ${replayDir} …`);
      fs.cpSync(mainDir, replayDir, { recursive: true, force: true, preserveTimestamps: true, filter: replayCopyFilter(mainDir) });
      fixed(`Replay OBS ${have ? 'updated' : 'made'} in ${replayDir}`); fixes++;
    }
  }
  const marker = path.join(replayDir, 'portable_mode.txt');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '');
  // SRT Link (cameras over the network) belongs to the main OBS only: two copies would fight over its ports.
  const { removed, failed } = removeReplaySkips(replayDir);
  if (removed.length) { fixed('SRT Link taken out of the Replay OBS (it stays in your main OBS, for the cameras)'); fixes++; }
  if (failed.length) bad('SRT Link is still in the Replay OBS: close the Replay OBS (right-click its icon by the clock, Exit) and start again');

  // Settings > Replays can turn the Desktop shortcut off (start.bat opens the Replay OBS anyway)
  if ((readJson(path.join(DATA_DIR, 'replays.json'), {}) || {}).settings?.desktopShortcut === false) ok('No "Replay OBS" Desktop shortcut (turned off in Settings > Replays)');
  else shortcut('Replay OBS', { target: exe, args: REPLAY_ARGS.join(' '), dir: path.dirname(exe), icon: exe });
}

/** A Desktop shortcut, made or put right (e.g. older Replay OBS shortcuts without --startreplaybuffer). */
function shortcut(name, { target, args = '', dir, icon }) {
  const desktop = knownFolder('Desktop');
  if (!desktop) return;
  const lnk = path.join(desktop, `${name}.lnk`);
  const env = { LNK: lnk, TARGET: target, ARGS: args, WD: dir, ICON: icon };
  if (fs.existsSync(lnk)) {
    try {
      const now = ps('$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); "$($s.TargetPath)|$($s.Arguments)"', env);
      if (now.toLowerCase() === `${target}|${args}`.toLowerCase()) { ok(`"${name}" shortcut on the Desktop`); return; }
    } catch {}
  }
  try {
    ps('$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath=$env:TARGET; $s.Arguments=$env:ARGS; $s.WorkingDirectory=$env:WD; $s.IconLocation=$env:ICON; $s.Save()', env);
    fixed(`"${name}" shortcut on the Desktop`); fixes++;
  } catch (err) { bad(`Couldn't make the "${name}" Desktop shortcut (${err.message.split('\n')[0]})`); }
}

/** The app's icon as a .ico for the Desktop shortcut (Windows reads PNG data inside an .ico). */
function appIcon() {
  const png = fs.readFileSync(path.join(ROOT, 'public', 'assets', 'app-icon.png'));
  const file = path.join(DATA_DIR, 'app-icon.ico');
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);      // icon file, 1 image
  head.writeUInt8(png.readUInt32BE(16) >= 256 ? 0 : png.readUInt32BE(16), 6);       // width (from the PNG header)
  head.writeUInt8(png.readUInt32BE(20) >= 256 ? 0 : png.readUInt32BE(20), 7);       // height
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);                             // planes, bits per pixel
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);                    // size, offset
  fs.writeFileSync(file, Buffer.concat([head, png]));
  return file;
}

// ---------------------------------------------------------------- the PIN
async function stepPin() {
  if (String(process.env.CONTROL_PIN || '').trim()) { ok('PIN for the dock set'); return; }
  say(' Choose a PIN for the dock (4 to 8 digits). Everyone who controls the graphics needs it.');
  for (;;) {
    const pin = (await rl.question('   PIN: ')).trim();
    if (/^\d{4,8}$/.test(pin)) { envChanges.CONTROL_PIN = pin; process.env.CONTROL_PIN = pin; fixed('PIN saved in .env'); fixes++; return; }
    if (!pin) { say('   Skipped: the app will make up a new PIN each time it starts (shown in the Score Overlays window).'); return; }
    say('   Use 4 to 8 digits.');
  }
}

/**
 * Remote access (the Cloudflare tunnel) this time? Asked every time, when a tunnel is set up; Enter repeats the last
 * answer. The server reads it when it starts (no: the tunnel stays off until the next start, the token is kept).
 */
async function stepRemote() {
  const env = loadEnv();
  if (!env.tunnel.token) return;
  // switched on or off in the dock (Settings → General), straight away; kept for next time
  if (remoteWanted()) ok(`Remote access: on${env.tunnel.publicUrl ? ` (${env.tunnel.publicUrl}/dock)` : ''}. Switch it off in the dock: Settings → General`);
  else say(' - Remote access: off (only phones and tablets on this network can use the dock). Switch it on in the dock: Settings → General');
}

/** WebSocket server on in one OBS; .env made to match. */
async function stepWebsocket({ what, configDir, exe, portKey, passwordKey, defaultPort }) {
  const file = path.join(configDir, 'plugin_config', 'obs-websocket', 'config.json');
  const cfg = readJson(file, null);
  const plan = websocketPlan(cfg, { port: Number(process.env[portKey]) || defaultPort, password: process.env[passwordKey] || '' });
  if (plan.needsWrite) {
    if (!await waitClosed(exe, what)) { bad(`${what}: WebSocket not turned on (OBS was open)`); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(plan.config, null, 2));
    fixed(`${what}: WebSocket turned on (port ${plan.port}, password saved in .env)`); fixes++;
  } else ok(`${what}: WebSocket on (port ${plan.port})`);
  if ((Number(process.env[portKey]) || defaultPort) !== plan.port) envChanges[portKey] = String(plan.port);
  if ((process.env[passwordKey] || '') !== plan.password) envChanges[passwordKey] = plan.password;
}

/** Set OBS's own app settings (user.ini in OBS 31+, global.ini before; OBS must be closed). True if any changed. */
function userIni(configDir, settings) {
  let changed = false;
  for (const f of ['user.ini', 'global.ini']) {
    const file = path.join(configDir, f);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (settings.every(([sec, key, value]) => iniGet(text, sec, key) === value)) continue;
    if (f === 'global.ini' && fs.existsSync(path.join(configDir, 'user.ini')) && text) continue; // OBS 31+: user.ini holds them
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(file, settings.reduce((t, [sec, key, value]) => iniSet(t, sec, key, value), text));
    changed = true;
  }
  return changed;
}

/** Skip OBS's first-run wizard. */
const skipWizard = configDir => userIni(configDir, [['General', 'FirstRun', 'true']]);

/** The Replay OBS starts hidden in the system tray (its icon by the clock opens it), however it's opened. */
function replayInTray(configDir) {
  if (userIni(configDir, [['BasicWindow', 'SysTrayEnabled', 'true'], ['BasicWindow', 'SysTrayWhenStarted', 'true']])) {
    fixed('Replay OBS: starts hidden in the system tray (its icon by the clock opens it)'); fixes++;
  }
}

/**
 * The Replay OBS never updates itself: start.bat copies your main OBS over it whenever that one changes. Its own
 * update check would pop its window out of the tray and ask for administrator access. OBS keeps this setting in
 * global.ini (also written to user.ini, which some versions read).
 */
function replayNoUpdates(configDir) {
  let changed = false;
  for (const f of ['global.ini', 'user.ini']) {
    const file = path.join(configDir, f);
    if (f === 'user.ini' && !fs.existsSync(file)) continue;
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (iniGet(text, 'General', 'EnableAutoUpdates') === 'false') continue;
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(file, iniSet(text, 'General', 'EnableAutoUpdates', 'false'));
    changed = true;
  }
  if (changed) { fixed('Replay OBS: its own update check is off (it is kept up to date from your OBS instead)'); fixes++; }
}

/** The profile settings file (basic.ini) OBS uses. */
function profileFile(configDir) {
  const userIni = ['user.ini', 'global.ini'].map(f => path.join(configDir, f)).find(f => fs.existsSync(f));
  const profileDir = (userIni && iniGet(fs.readFileSync(userIni, 'utf8'), 'Basic', 'ProfileDir')) || 'Untitled';
  return path.join(configDir, 'basic', 'profiles', profileDir, 'basic.ini');
}

async function stepReplayProfile(configDir, exe, folder, encoder) {
  const file = profileFile(configDir);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const p = replayProfile(text, folder, 20, encoder);
  if (!p.changed) { ok(`Replay OBS: Replay Buffer on, saving to ${folder}`); return; }
  if (!await waitClosed(exe, 'The Replay OBS')) { bad('Replay OBS: Replay Buffer settings not saved (it was open)'); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, p.text);
  fixed(`Replay OBS: Replay Buffer on (20 s, ${ENCODER_NAMES[encoder] || encoder}), saving to ${folder}`); fixes++;
}

/** Which encoder this laptop's graphics card has. */
function detectEncoder() {
  let cards = [];
  try {
    cards = ps('Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name)|$($_.DriverVersion)" }').split(/\r?\n/)
      .map(s => s.trim()).filter(Boolean).map(s => { const [name, version = ''] = s.split('|'); return { name: name.trim(), version: version.trim() }; });
  } catch {}
  const names = cards.map(c => c.name);
  return { ...pickEncoder(names), names, cards };
}

/**
 * Can OBS use NVENC? Asks OBS's own check program (OBS 31+); without it, whether the driver has NVENC's library.
 * { usable: true | false | null, reason }
 */
function checkNvenc(mainDir, configDir, enc) {
  // 1. the NVIDIA driver's version: too old and OBS can't use NVENC whatever else says
  const card = (enc.cards || []).find(c => c.name === enc.gpu);
  const driver = nvidiaDriver(card?.version);
  if (driver != null && driver < NVENC_MIN_DRIVER) return { usable: false, reason: `NVIDIA driver ${driver.toFixed(2)} is too old` };
  // 2. OBS's own check program (OBS 31+)
  for (const rel of [['bin', '64bit'], ['obs-plugins', '64bit']]) {
    const test = path.join(mainDir, ...rel, 'obs-nvenc-test.exe');
    if (!fs.existsSync(test)) continue;
    const r = spawnSync(test, [], { encoding: 'utf8', timeout: 15000, windowsHide: true, cwd: path.dirname(test) });
    const res = nvencTestResult(r.stdout);
    if (res.usable !== null) return res;
  }
  // 3. what OBS wrote in its log the last time it started
  try {
    const dir = path.join(configDir, 'logs');
    const last = fs.readdirSync(dir).filter(f => f.endsWith('.txt')).map(f => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    const fromLog = last ? nvencFromLog(fs.readFileSync(last, 'utf8')) : null;
    if (fromLog === false) return { usable: false, reason: 'OBS said the driver needs updating' };
    if (fromLog === true) return { usable: true, reason: '' };
  } catch {}
  // 4. the driver has NVENC's library at all
  const dll = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvEncodeAPI64.dll');
  return fs.existsSync(dll) ? { usable: null, reason: '' } : { usable: false, reason: "the NVIDIA driver has no NVENC library" };
}

/** The main OBS's stream, recording and sound settings: shows what's different and asks before changing it. */
async function stepMainProfile(configDir, exe, enc, speed = null) {
  const file = profileFile(configDir);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const folder = path.join(defaultReplayFolder(), 'Full matches');
  const mem = readJson(SETUP_FILE, {}) || {};
  const bitrate = speed?.bitrate ?? null;
  const bitrateNote = speed && bitrate < STREAM_BITRATE ? ` (for today's ${mbps(speed.upload)} Mbps upload)` : '';
  const full = mainProfilePlan(text, { encoder: enc.encoder, hq: enc.hq, folder, bitrate, bitrateNote }, ASK_ALL ? {} : mem.declinedProfile || {});
  const what = `stream ${ENCODER_NAMES[enc.encoder]}, recording ${enc.hq ? 'high quality' : 'same as stream'}`;
  if (full.advanced) {
    ok('Main OBS: Advanced output mode, so its stream and recording settings are left as they are');
    if (bitrate && bitrate < STREAM_BITRATE) warn(`Set the stream bitrate to ${bitrate} kbps or less for today's upload (OBS: Settings → Output → Streaming)`);
    return;
  }
  if (!full.changes.length) { ok(`Main OBS: stream and recording settings (${what})`); return; }
  say(` Main OBS: recommended stream, recording and sound settings for this laptop${enc.gpu ? ` (${enc.gpu})` : ''}:`);
  const many = full.changes.length > 1;
  full.changes.forEach((c, i) => say(`     ${many ? `${i + 1}. ` : ''}${c.label}: ${c.from} -> ${c.to}`));
  let pick;
  if (!many) pick = (await ask('Make this change? (Y/n)', 'Y')).toLowerCase().startsWith('n') ? [] : [0];
  else {
    // all, none, or just some (e.g. keep your own recording folder)
    while (!(pick = pickNumbers(await ask('Change which? Enter for all, n for none, or the numbers (e.g. 1 3)', ''), full.changes.length))) {
      say(`   Type numbers from 1 to ${full.changes.length}, separated by spaces.`);
    }
  }
  const chosen = pick.map(i => full.changes[i]);
  const left = full.changes.filter(c => !chosen.includes(c));
  if (left.length) {
    const declined = { ...(mem.declinedProfile || {}) };
    // a bitrate for one day's upload speed isn't a lasting choice: asked again next time
    for (const c of left) if (c.key !== 'SimpleOutput.VBitrate' || !bitrateNote) declined[c.key] = c.value;
    try { writeJsonAtomic(SETUP_FILE, { ...(readJson(SETUP_FILE, {}) || {}), declinedProfile: declined }); } catch {}
    say(`   Left as ${left.length > 1 ? 'they are' : 'it is'}: ${left.map(c => c.label).join(', ')} (not asked again; "start.bat setup" asks again).`);
  }
  if (!chosen.length) return;
  if (!await waitClosed(exe, 'OBS')) { bad('Main OBS: stream and recording settings not saved (OBS was open)'); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (chosen.some(c => c.key === 'SimpleOutput.FilePath')) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, applyProfileChanges(text, chosen));
  fixed(`Main OBS: ${chosen.length} setting${chosen.length > 1 ? 's' : ''} changed${chosen.length === full.changes.length ? ` (${what})` : ''}`); fixes++;
}

// ---------------------------------------------------------------- match-day checks
const errText = err => String(err?.message || err).split(/\r?\n/)[0];

/** Wait for check() to come true (checked every 2 s), or for Enter. True if it came true. */
async function waitUntil(q, check) {
  const ac = new AbortController();
  const timer = setInterval(() => { try { if (check()) ac.abort(); } catch {} }, 2000);
  try {
    await rl.question(`   ${q}: `, { signal: ac.signal });
    logLine(`   ${q}: (Enter)`);
    return false;
  } catch (err) {
    if (!ac.signal.aborted) throw err;
    say('');
    return true;
  } finally { clearInterval(timer); }
}

/** On the charger (Windows slows a laptop on battery), and full performance while the app is open. */
async function stepPower() {
  let p;
  try { p = powerStatus(); } catch { return; }
  if (p.battery && !p.plugged) {
    warn(`On battery${p.percent != null ? ` (${p.percent}%)` : ''}: Windows slows the laptop down on battery, and the stream drops frames.`);
    const plugged = await waitUntil('Plug in the charger (this carries on by itself), or press Enter to carry on without it', () => powerStatus().plugged);
    if (plugged) ok('On the charger'); else warn('Carrying on, on battery');
  } else if (p.battery) ok(`On the charger${p.percent != null ? ` (${p.percent}%)` : ''}`);
  try { ok(boostPower().text); } catch (err) { warn(`Couldn't turn the power plan up (${errText(err)})`); }
  if (p.battery) {
    try { ok(keepAwakeWithLidClosed().text); } catch (err) { warn(`Couldn't stop the laptop sleeping when its lid is closed (${errText(err)}). Keep the lid open.`); }
  }
}

/** No Windows Update restarts during the day (active hours), and a restart it's waiting for. */
async function stepUpdates() {
  const h = ACTIVE_HOURS;
  const hours = `between ${h.start}am and ${h.end - 12}pm`;
  const mem = readJson(SETUP_FILE, {}) || {};
  if (activeHoursCover(readActiveHours())) ok(`Windows Update: no restarts ${hours}`);
  else if (mem.declinedActiveHours && !ASK_ALL) say(' - Windows Update: active hours left as they are (you said no; "start.bat setup" asks again)');
  else {
    warn('Windows Update could restart the laptop by itself in the middle of a match.');
    if ((await ask(`Stop it restarting ${hours} (Windows asks for permission)? (Y/n)`, 'Y')).toLowerCase().startsWith('n')) {
      try { writeJsonAtomic(SETUP_FILE, { ...(readJson(SETUP_FILE, {}) || {}), declinedActiveHours: true }); } catch {}
      say('   Left as it is.');
    } else {
      let done = false;
      try { done = setActiveHours(); } catch {}
      if (done) { fixed(`Windows Update: no restarts ${hours} (its active hours)`); fixes++; }
      else bad('Windows Update: active hours not set. Set them in Settings → Windows Update → Advanced options → Active hours.');
    }
  }
  if (restartPending()) warn('Windows is waiting to restart to finish an update. If there\'s time before the match, restart the laptop (Start → Power → Update and restart).');
}

/** Apps that use the upload (file syncing, calls, game downloads) or can take the webcam: offer to close them. */
async function stepApps() {
  const apps = runningCompeting();
  if (!apps.length) { ok('No apps competing with the stream for the upload or the webcam'); return; }
  warn('These are open and compete with the stream:');
  const many = apps.length > 1;
  apps.forEach((a, i) => say(`     ${many ? `${i + 1}. ` : ''}${a.name}: ${a.why}`));
  let pick;
  if (!many) pick = (await ask('Close it now? (Y/n)', 'Y')).toLowerCase().startsWith('n') ? [] : [0];
  else {
    // all, none, or just some of them (e.g. keep Teams open for a call)
    while (!(pick = pickApps(await ask('Close which? Enter for all, n for none, or the numbers (e.g. 1 3)', ''), apps.length))) {
      say(`   Type numbers from 1 to ${apps.length}, separated by spaces.`);
    }
  }
  const chosen = pick.map(i => apps[i]);
  const kept = apps.filter(a => !chosen.includes(a));
  if (kept.length) say(`   Left open: ${kept.map(a => a.name).join(', ')}.`);
  if (!chosen.length) return;
  for (const a of chosen) closeApp(a);
  await sleep(2000);
  const left = runningCompeting().filter(a => chosen.some(b => b.name === a.name));
  const closed = chosen.filter(a => !left.some(b => b.name === a.name));
  if (closed.length) { fixed(`Closed ${closed.map(a => a.name).join(', ')}`); fixes++; }
  if (left.length) warn(`Still open: ${left.map(a => a.name).join(', ')}. Close ${left.length > 1 ? 'them' : 'it'} by hand (right-click the icon by the clock → Quit).`);
}

/** Cable or Wi-Fi (and its signal), then the upload speed and the stream bitrate that fits it. */
async function stepNetwork() {
  if (wiredUp()) ok('Connected by cable');
  else {
    const w = wlanStatus();
    if (w.connected) {
      const rating = signalRating(w.signal);
      const text = `Wi-Fi "${w.ssid}"${w.signal != null ? `: signal ${w.signal}%` : ''}`;
      if (rating === 'good' || rating === 'unknown') ok(text);
      else (rating === 'weak' ? warn : bad)(`${text}, ${rating}. Move the laptop nearer the router or phone hotspot, or use a cable, if you can.`);
    }
  }
  say(' Testing the upload speed (about 10 seconds)…');
  try {
    let creep = 36;
    const timer = setInterval(() => step(Math.min(46, ++creep), 'Testing the upload speed'), 1000);
    const r = await measureUpload().finally(() => clearInterval(timer));
    if (!r.kbps) throw new Error('nothing got through');
    const bitrate = bitrateFor(r.kbps, STREAM_BITRATE);
    const text = `Upload ${mbps(r.kbps)} Mbps`;
    if (bitrate >= STREAM_BITRATE) ok(`${text}: enough for the full ${STREAM_BITRATE} kbps stream`);
    else if (bitrate >= 2500) warn(`${text}: stream at ${bitrate} kbps, not ${STREAM_BITRATE}`);
    else bad(`${text}: slow for a stream (${bitrate} kbps will look soft). A cable, a better spot for the hotspot, or fewer other devices on it helps.`);
    return { upload: r.kbps, bitrate };
  } catch (err) {
    bad(`Couldn't test the upload speed: is the internet connected? (${errText(err)})`);
    return null;
  }
}

// ---------------------------------------------------------------- phase 2: scenes and sources
async function connect(label, opts) {
  const link = new ObsLink(opts, label === 'Main OBS' ? loadObsConfig() : {}, label);
  link.start();
  const end = Date.now() + 60000;
  while (!link.status.connected && Date.now() < end) await sleep(500);
  return link;
}

const DEVICE_KEYS = ['camera', 'cleanCamera'];
const WATCH_MS = 2000;

/** Merge a fresh device list into a choice's options: new devices appear, unplugged ones go (the current one stays). */
function mergeDevices(options, fresh, current) {
  const byValue = new Map(options.map(o => [o.value, o]));
  const next = fresh.map(d => byValue.get(d.value) || d);
  const keep = options.find(o => o.value && o.value === current && !fresh.some(d => d.value === current));
  if (keep) next.unshift(keep);
  return next;
}

/** One question, re-asked with a new list whenever check() reports that the devices changed. */
async function askWatching(q, def, check) {
  for (;;) {
    const ac = new AbortController();
    let changed = null;
    const timer = setInterval(async () => {
      if (changed) return;
      const r = await check();
      if (r && !changed) { changed = r; ac.abort(); }
    }, WATCH_MS);
    try {
      const a = (await rl.question(`   ${q}${def ? ` [${def}]` : ''}: `, { signal: ac.signal })).trim();
      logLine(`   ${q}: ${a || `(Enter) ${def}`}`);
      return { answer: a || def };
    } catch (err) {
      if (!changed) throw err;
      say('');
      return { changed };
    } finally { clearInterval(timer); }
  }
}

async function chooseFor(it, picked = {}, mainWas = '', setup = null) {
  const out = {};
  for (const c0 of it.choices) {
    // the device picked for the live scene can't also be the clean feed (one OBS per capture device);
    // the one it used before is free again
    const freed = o => mainWas && picked.camera && picked.camera !== mainWas && o.value === mainWas;
    const mark = options => (c0.key === 'cleanCamera' && picked.camera
      ? options.map(o => (o.value === picked.camera ? { ...o, label: o.disabled ? o.label : `${o.label} (used by the main OBS)`, disabled: true }
        : freed(o) ? { ...o, label: o.label.replace(' (used by the main OBS)', ''), disabled: false } : o))
      : options);
    let base = c0.options.filter(o => o.value);
    // devices: keep an eye out for cameras being plugged in or out while the question is waiting
    const watch = DEVICE_KEYS.includes(c0.key) && setup ? await setup.deviceWatch(c0.key) : null;
    try {
      for (;;) {
        const options = mark(base);
        const usable = options.filter(o => !o.disabled);
        let pickedValue;
        const check = async () => {
          if (!watch) return null;
          const fresh = await watch.list();
          if (!fresh) return null;
          const next = mergeDevices(base, fresh, c0.value);
          const was = new Set(base.map(o => o.value));
          const now = new Set(next.map(o => o.value));
          const added = next.filter(o => !was.has(o.value));
          const gone = base.filter(o => !now.has(o.value));
          return added.length || gone.length ? { next, added, gone } : null;
        };
        if (!usable.length) {
          say(`   ${c0.label}: no ${options.length ? 'free ' : ''}video devices found.${watch ? ' Plug one in (checking every 2 s), or press Enter to skip.' : ''}`);
          const r = watch ? await askWatching('Waiting', '', check) : { answer: '' };
          if (r.changed) { report(r.changed); base = r.changed.next; continue; }
          out[c0.key] = '';
          break;
        }
        say(`   ${c0.label}${it.status === 'ok' ? ' (Enter keeps the current one)' : ''}${watch ? ' (plug in a camera and the list updates)' : ''}:`);
        options.forEach((o, i) => say(`     ${i + 1}) ${o.label}${it.status === 'ok' && o.value === c0.value ? '  <- now' : ''}`));
        const want = options.findIndex(o => o.value === c0.value && !o.disabled);
        const defIdx = (want >= 0 ? want : options.findIndex(o => !o.disabled)) + 1;
        for (;;) {
          const r = await askWatching('Pick a number', String(defIdx), check);
          if (r.changed) { pickedValue = r; break; }
          const o = options[Number(r.answer) - 1];
          if (o && !o.disabled) { pickedValue = { value: o.value }; break; }
          say('   That one can\'t be used: pick another.');
        }
        if (pickedValue.changed) { report(pickedValue.changed); base = pickedValue.changed.next; continue; }
        out[c0.key] = pickedValue.value;
        break;
      }
    } finally { await watch?.close(); }
  }
  return out;
}

function report({ added, gone }) {
  for (const o of added) say(`   + Found: ${o.label}`);
  for (const o of gone) say(`   - Unplugged: ${o.label.replace(' (used by the main OBS)', '')}`);
}

/** Make the main OBS's Virtual Camera send the shared scene (OBS must be closed). */
/** The camera keys' hotkeys into the main OBS's files (OBS must be closed; only ones not already set). */
function stepCameraKeys(configDir) {
  try {
    const added = writeCameraKeys(configDir);
    if (added) { fixed(`Main OBS: camera keys added (Ctrl+1-8 or Numpad 1-8 for the cameras, Ctrl+9 or Numpad 9 for the adverts; change them in OBS Settings → Hotkeys)`); fixes++; }
  } catch (err) { warn(`Main OBS: couldn't add the camera keys (${errText(err)})`); }
}

function stepVcam(configDir) {
  if (readVcamScene(configDir) === SHARED_SCENE) return true;
  if (!writeVcamScene(configDir, SHARED_SCENE)) { bad(`Main OBS: couldn't set its Virtual Camera to send "${SHARED_SCENE}" (no scene collection yet). Run start.bat again.`); return false; }
  fixed(`Main OBS: its Virtual Camera sends "${SHARED_SCENE}" (the camera, for the Replay OBS)`); fixes++;
  return true;
}

async function phase2(mainExe, replayExe, replaysOn, mainConfig) {
  const env = loadEnv();
  say('');
  say(' Connecting to OBS…');
  const main = await connect('Main OBS', env.obs);
  const replay = replaysOn ? await connect('Replay OBS', env.replayObs) : null;
  if (!main.status.connected) bad(`Main OBS: couldn't connect (${main.status.error}).`);
  if (replay && !replay.status.connected) bad(`Replay OBS: couldn't connect (${replay.status.error}).`);
  const setup = createObsSetup({
    mainObs: main, getReplayObs: () => replay, getNames: () => ({ scene: REPLAY_SCENE, player: REPLAY_PLAYER }),
    port: env.port, liveScene: loadObsConfig().mainScene,
    mainVcamScene: mainConfig ? () => readVcamScene(mainConfig) : null,
  });

  // Questions only for what's missing (or everything, with "start.bat setup"). On a normal match day nothing is
  // missing, so this is a quick look (no device probes) and no questions.
  const run = async () => {
    let rep = await setup.inspect({ quick: !ASK_ALL });
    if (!ASK_ALL && rep.items.some(i => i.status === 'fix')) rep = await setup.inspect();
    const asking = it => ASK_ALL || (it.status === 'fix' && !it.keepChoice); // keepChoice: fixed with the choice made before
    const choices = {};
    let section = '';
    for (const it of rep.items) {
      if (it.obs !== section) { section = it.obs; say(''); say(` ${section === 'main' ? 'Main OBS' : 'Replay OBS'}`); }
      const mark = it.status === 'ok' ? '\u2713' : it.status === 'fix' ? '+' : it.status === 'off' ? '-' : '\u2717';
      say(` ${mark} ${it.label}${it.detail && it.status !== 'ok' ? `: ${it.detail}` : ''}`);
      if (it.status === 'blocked' && !(it.restartMainObs && mainExe && mainConfig)) problems++; // a restart is done below
      if (!asking(it) || !it.choices.length) continue;
      if (it.id === 'main-video') {
        say(`   Frame rate: ${FPS_OPTIONS.map((f, i) => `${i + 1}) ${f} fps`).join('   ')}`);
        const cur = Math.max(0, FPS_OPTIONS.indexOf(Number(it.choices[0].value))) + 1;
        const n = Number(await ask('Pick a number', String(cur)));
        choices.fps = String(FPS_OPTIONS[n - 1] || FPS_OPTIONS[cur - 1]);
      } else Object.assign(choices, await chooseFor(it, choices, rep.items.find(i => i.id === 'main-camera')?.choices[0]?.value, setup));
    }
    const changedChoice = rep.items.some(it => it.status === 'ok' && it.choices.some(c => choices[c.key] !== undefined && choices[c.key] !== c.value));
    if (!rep.items.some(i => i.status === 'fix') && !changedChoice) return { results: [], restartReplayObs: false, restartMainObs: rep.items.some(i => i.restartMainObs), fixed: 0 };
    step(85, 'Setting up scenes and sources');
    const r = await setup.apply(choices);
    say('');
    for (const x of r.results) (x.ok ? fixed : bad)(`${x.label}: ${x.message}`);
    fixes += r.fixed;
    return r;
  };

  if (main.status.connected || replay?.status.connected) {
    step(76, 'Checking scenes, sources and cameras');
    const r = await run();
    // somewhere to stream to (start.bat can't fill in the stream key: it's the person's own)
    if (main.status.connected) {
      try {
        const problem = streamSettingsProblem(await main.call('GetStreamServiceSettings'));
        if (problem) warn(`Main OBS: ${problem} ${STREAM_KEY_FIX}`); else ok('Main OBS: stream key set');
      } catch {}
    }
    // the Camera keys scene (OBS hotkeys for the cameras): made now if it's new; its keys go into OBS's files
    // while OBS is closed, so the first time OBS is reopened once
    let keysRestart = false;
    if (main.status.connected && mainConfig) {
      try {
        await new CameraKeys({ obs: main, onKey() {} }).ensure();
        keysRestart = readCameraKeys(mainConfig) !== 'bound';
      } catch (err) { warn(`Main OBS: couldn't set up the camera keys (${errText(err)})`); }
    }
    let reopened = false;
    if (r.restartMainObs || keysRestart) {
      say('');
      say(r.restartMainObs
        ? ' OBS needs to be reopened once, so its Virtual Camera sends the camera to the Replay OBS.'
        : ' OBS needs to be reopened once, to add the camera keys (Ctrl+1-8 or Numpad 1-8 for the cameras, Ctrl+9 or Numpad 9 for the adverts).');
      if (!mainExe || !mainConfig) { problems++; say(' Close OBS, then run start.bat again.'); }
      else if (await waitClosed(mainExe, 'OBS')) {
        if (r.restartMainObs) stepVcam(mainConfig);
        stepCameraKeys(mainConfig);
        start(mainExe, mainArgs());
        say(' Reopening OBS…');
        reopened = true;
      } else problems++;
    }
    if (r.restartReplayObs && replay) {
      say('');
      say(' The Replay OBS needs to be reopened to start its Replay Buffer.');
      if (!replayExe) { problems++; say(' Close the Replay OBS (right-click its icon by the clock, Exit), then open start.bat again.'); }
      else if (await waitClosed(replayExe, 'The Replay OBS')) {
        start(replayExe, REPLAY_ARGS);
        say(' Reopening the Replay OBS…');
        reopened = true;
      } else problems++;
    }
    if (reopened) {
      await sleep(3000);
      const end = Date.now() + 60000;
      while ((!main.status.connected || (replay && !replay.status.connected)) && Date.now() < end) await sleep(500);
      await run();
    }
  }
  main.stop?.(); replay?.stop?.();
}

// ---------------------------------------------------------------- main
/** Uploaded pictures (badges, logos, the camera swipe) that nothing uses any more are deleted. */
function stepImages() {
  try {
    const gone = deleteUnusedImages({ logosDir: LOGOS_DIR, scanDirs: [DATA_DIR, CONFIG_DIR] });
    if (gone.length) say(` - Deleted ${gone.length} unused picture${gone.length > 1 ? 's' : ''}: ${gone.join(', ')}`);
  } catch (err) { say(` - Kept every uploaded picture (couldn't read the settings: ${err.message})`); }
}

async function main() {
  say('');
  say(' Score Overlays: checking this PC and OBS');
  say('');
  // Quiet the OBS connection's own retry messages: this window says what's happening.
  const quiet = fn => (...a) => { if (!/^\[obs\]/.test(String(a[0]))) fn(...a); };
  console.warn = quiet(console.warn.bind(console));
  const log = console.log.bind(console);
  console.log = quiet(log);

  loadEnv();
  step(22, 'Checking the PIN');
  await stepPin();
  step(24, 'Remote access');
  await stepRemote();
  stepImages();
  const replaysOn = readJson(path.join(DATA_DIR, 'replays.json'), {})?.settings?.enabled !== false;
  let mainExe = null, replayExe = null, mainConfig = null, speed = null;

  if (!WIN) {
    say(' (Not Windows: skipping the install and OBS file steps; checking scenes and sources only.)');
  } else {
    // match-day checks: charger, Windows Update, apps competing with the stream, the connection and its upload
    step(26, 'Checking the charger and power plan');
    await stepPower();
    step(29, 'Checking Windows Update');
    await stepUpdates();
    step(32, 'Checking for apps using the upload');
    await stepApps();
    step(34, 'Checking the connection');
    speed = await stepNetwork();
    step(47, 'Checking OBS');
    const mainDir = await stepInstall();
    step(49, 'Checking for a newer OBS');
    if (mainDir) await stepObsUpdate(mainDir);
    if (mainDir) {
      mainExe = exeOf(mainDir);
      let enc = detectEncoder();
      const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      mainConfig = path.join(appdata, 'obs-studio');
      if (enc.encoder === 'nvenc') {
        const nv = checkNvenc(mainDir, mainConfig, enc);
        enc = usableEncoder(enc, nv.usable, enc.names);
        if (enc.nvencBlocked) {
          warn(`OBS can't use the ${enc.nvidia}'s video encoder (NVENC) yet${nv.reason ? ` (${nv.reason})` : ''}, so ${ENCODER_NAMES[enc.encoder]} is suggested for now. `
            + 'Update the NVIDIA driver (the NVIDIA App, or nvidia.com/drivers), restart the PC, then run start.bat again: it will offer NVENC then.');
        }
      }
      step(52, 'Main OBS: WebSocket');
      await stepWebsocket({ what: 'Main OBS', configDir: mainConfig, exe: mainExe, portKey: 'OBS_PORT', passwordKey: 'OBS_PASSWORD', defaultPort: 4455 });
      if (!isRunning(mainExe)) skipWizard(mainConfig);
      step(55, 'Main OBS: stream and recording settings');
      await stepMainProfile(mainConfig, mainExe, enc, speed);
      if (sharedCamera() && !isRunning(mainExe)) stepVcam(mainConfig);
      if (!isRunning(mainExe)) stepCameraKeys(mainConfig);
      stepPlaceholder(mainConfig, mainExe);

      if (replaysOn) {
        const replayDir = process.env.REPLAY_OBS_DIR || path.join(os.homedir(), 'OBS-Replay');
        step(58, 'Replay OBS');
        await stepReplayCopy(mainDir, replayDir);
        replayExe = exeOf(replayDir);
        const replayConfig = path.join(replayDir, 'config', 'obs-studio');
        await stepWebsocket({ what: 'Replay OBS', configDir: replayConfig, exe: replayExe, portKey: 'REPLAY_OBS_PORT', passwordKey: 'REPLAY_OBS_PASSWORD', defaultPort: 4456 });
        if (!isRunning(replayExe)) { skipWizard(replayConfig); replayInTray(replayConfig); replayNoUpdates(replayConfig); }
        step(62, 'Replay OBS: Replay Buffer');
        await stepReplayProfile(replayConfig, replayExe, defaultReplayFolder(), enc.encoder);
      } else say(' - Replays are turned off (Settings → Replays): skipping the Replay OBS.');
    }
    try { shortcut('Score Overlays', { target: path.join(ROOT, 'start.bat'), dir: ROOT, icon: appIcon() }); } catch {}
  }

  if (Object.keys(envChanges).length) {
    if (!fs.existsSync(path.join(ROOT, '.env')) && fs.existsSync(path.join(ROOT, '.env.example'))) fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(ROOT, '.env'));
    setEnvValues(envChanges);
    fixed(`.env updated (${Object.keys(envChanges).join(', ')})`);
  }

  if (WIN) {
    step(66, 'Opening OBS');
    // open both OBS (the Replay OBS starts its Replay Buffer by itself)
    if (mainExe && !isRunning(mainExe)) { say(' Opening OBS…'); start(mainExe, mainArgs()); }
    if (replayExe && !isRunning(replayExe)) { say(' Opening the Replay OBS…'); start(replayExe, REPLAY_ARGS); }
    if (mainExe || replayExe) await sleep(4000);
  }

  step(70, 'Connecting to OBS');
  await phase2(mainExe, replayExe, replaysOn, mainConfig);

  step(95, 'Nearly done');
  saveResults();
  say('');
  if (problems) {
    say(` ${problems} thing${problems > 1 ? 's' : ''} still need${problems > 1 ? '' : 's'} sorting (marked \u2717 above).${fixes ? ` ${fixes} fixed.` : ''}`);
    say(' The pre-match check in the dock shows them too. Run start.bat again once they are sorted.');
    try { await rl.question(' Press Enter to start Score Overlays anyway.'); } catch {}
  } else say(fixes ? ` All set: ${fixes} thing${fixes > 1 ? 's' : ''} fixed.` : ' All set.');
  step(100, 'Done');
  await sleep(400);
  bar.done();

  if (ARGS.has('--no-launch')) { rl.close(); process.exit(0); }
  console.log = log;
  if (IN_TERMINAL) {
    // the old way, for troubleshooting: the server runs in this window (and gets the keyboard)
    rl.close();
    keepAwake();
    say(' Starting the score server in this window (close it to stop)...');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, stdio: 'inherit' });
    restorePower();
    process.exit(r.status ?? 0);
  }
  say(' Opening the Score Overlays window...');
  if (WIN) spawn('wscript.exe', ['//nologo', path.join(ROOT, 'scripts', 'hidden.vbs'), ROOT, 'node', 'scripts\\launcher.js'], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref();
  else spawn(process.execPath, [path.join(ROOT, 'scripts', 'launcher.js')], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref();
  await sleep(500);
  // keep this window open so everything above can be read; closing it doesn't close the app
  if (process.stdin.isTTY && process.env.SCORE_LAUNCHER !== '1') {
    say('');
    say(' The Score Overlays window is opening. Read through the checks above, then press Enter to close this window');
    try { await rl.question('   (the app keeps running). '); } catch {} // the app is open by now: nothing here can stop it
  }
  rl.close();
  process.exit(0);
}

main().catch(err => { bar.done(); saveResults({ stopped: String(err.message || err) }); console.error(`\n Stopped: ${err.message}`); logLine(`Stopped: ${err.stack || err.message}`); rl.close(); process.exit(1); });
