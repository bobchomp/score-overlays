// setup-obs.bat: gets OBS and the Replay OBS ready on this PC. Run it on a new laptop, or any time:
// it checks everything and fixes only what's missing.
//
//  1. OBS Studio installed (installs it with winget if not)
//  2. The Replay OBS: a portable copy of OBS in %USERPROFILE%\OBS-Replay, with a "Replay OBS" shortcut on the Desktop
//  3. Both OBS: WebSocket server on, with the port and password in .env
//  4. The Replay OBS: Replay Buffer on (20 s, saving to Videos\Replays); no first-run wizard
//  5. Opens both OBS, then the same checks as the dock's "Set up OBS…": scenes, sources, video, clean camera
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { ROOT, DATA_DIR, loadEnv, setEnvValues, loadObsConfig, readJson } from '../server/config.js';
import { ObsLink } from '../server/obs.js';
import { createObsSetup, FPS_OPTIONS, defaultReplayFolder } from '../server/obs-setup.js';
import { websocketPlan, iniGet, iniSet, replayProfile } from './obs-files.js';

const WIN = process.platform === 'win32';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const say = (s = '') => console.log(s);
const ok = s => say(` \u2713 ${s}`);
const fixed = s => say(` + ${s}`);
const bad = s => say(` \u2717 ${s}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fixes = 0;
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
  return a || def;
}
async function waitClosed(exe, what) {
  if (!isRunning(exe)) return true;
  say(`   ${what} is open. Close it (File → Exit), then press Enter. (Type s and Enter to skip this step.)`);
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
  if (!dir) { bad(`Couldn't install OBS${r.error ? ` (${r.error.message})` : ''}. Install it from obsproject.com and run setup-obs.bat again.`); return null; }
  fixed(`OBS Studio installed (${dir})`); fixes++;
  return dir;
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
      fs.cpSync(mainDir, replayDir, { recursive: true, force: true, preserveTimestamps: true });
      fixed(`Replay OBS ${have ? 'updated' : 'made'} in ${replayDir}`); fixes++;
    }
  }
  const marker = path.join(replayDir, 'portable_mode.txt');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '');

  const desktop = knownFolder('Desktop');
  const lnk = desktop && path.join(desktop, 'Replay OBS.lnk');
  if (lnk && !fs.existsSync(lnk)) {
    try {
      ps('$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath=$env:EXE; $s.Arguments=\'--portable --multi --disable-shutdown-check\'; $s.WorkingDirectory=$env:WD; $s.IconLocation=$env:EXE; $s.Save()',
        { LNK: lnk, EXE: exe, WD: path.dirname(exe) });
      fixed('"Replay OBS" shortcut on the Desktop'); fixes++;
    } catch (err) { bad(`Couldn't make the Desktop shortcut (${err.message.split('\n')[0]})`); }
  } else if (lnk) ok('"Replay OBS" shortcut on the Desktop');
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

/** Skip OBS's first-run wizard (user.ini in OBS 31+, global.ini before). */
function skipWizard(configDir) {
  for (const f of ['user.ini', 'global.ini']) {
    const file = path.join(configDir, f);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (iniGet(text, 'General', 'FirstRun') === 'true') continue;
    if (f === 'global.ini' && fs.existsSync(path.join(configDir, 'user.ini')) && text) continue; // OBS 31+: user.ini holds it
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(file, iniSet(text, 'General', 'FirstRun', 'true'));
  }
}

async function stepReplayProfile(configDir, exe, folder) {
  const userIni = ['user.ini', 'global.ini'].map(f => path.join(configDir, f)).find(f => fs.existsSync(f));
  const profileDir = (userIni && iniGet(fs.readFileSync(userIni, 'utf8'), 'Basic', 'ProfileDir')) || 'Untitled';
  const file = path.join(configDir, 'basic', 'profiles', profileDir, 'basic.ini');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const p = replayProfile(text, folder);
  if (!p.changed) { ok(`Replay OBS: Replay Buffer on, saving to ${folder}`); return; }
  if (!await waitClosed(exe, 'The Replay OBS')) { bad('Replay OBS: Replay Buffer not turned on (it was open)'); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, p.text);
  fixed(`Replay OBS: Replay Buffer on (20 s), saving to ${folder}`); fixes++;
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

async function phase2(mainExe, replayExe, replaysOn) {
  const env = loadEnv();
  const names = (readJson(path.join(DATA_DIR, 'replays.json'), {})?.settings?.names) || { scene: 'REPLAY', player: 'Replay Player' };
  say('');
  say(' Connecting to OBS…');
  const main = await connect('Main OBS', env.obs);
  const replay = replaysOn ? await connect('Replay OBS', env.replayObs) : null;
  if (!main.status.connected) bad(`Main OBS: couldn't connect (${main.status.error}).`);
  if (replay && !replay.status.connected) bad(`Replay OBS: couldn't connect (${replay.status.error}).`);
  const setup = createObsSetup({
    mainObs: main, getReplayObs: () => replay, getNames: () => ({ scene: names.scene || 'REPLAY', player: names.player || 'Replay Player' }),
    port: env.port, liveScene: loadObsConfig().mainScene,
  });

  const run = async () => {
    const rep = await setup.inspect();
    const choices = {};
    let section = '';
    for (const it of rep.items) {
      if (it.obs !== section) { section = it.obs; say(''); say(` ${section === 'main' ? 'Main OBS' : 'Replay OBS'}`); }
      const mark = it.status === 'ok' ? '\u2713' : it.status === 'fix' ? '+' : it.status === 'off' ? '-' : '\u2717';
      say(` ${mark} ${it.label}${it.detail ? `: ${it.detail}` : ''}`);
      if (it.id === 'main-video') {
        say(`   Frame rate: ${FPS_OPTIONS.map((f, i) => `${i + 1}) ${f} fps`).join('   ')}`);
        const cur = Math.max(0, FPS_OPTIONS.indexOf(Number(it.choices[0].value))) + 1;
        const n = Number(await ask('Pick a number', String(cur)));
        choices.fps = String(FPS_OPTIONS[n - 1] || FPS_OPTIONS[cur - 1]);
      } else if (it.choices.length) Object.assign(choices, await chooseFor(it, choices, rep.items.find(i => i.id === 'main-camera')?.choices[0]?.value, setup));
    }
    const r = await setup.apply(choices);
    say('');
    for (const x of r.results) (x.ok ? fixed : bad)(`${x.label}: ${x.message}`);
    fixes += r.fixed;
    return r;
  };

  if (main.status.connected || replay?.status.connected) {
    let r = await run();
    if (r.restartReplayObs && replay) {
      say('');
      say(' The Replay OBS needs to be reopened to start its Replay Buffer.');
      if (!replayExe) say(' Close the Replay OBS, open it again, then run setup-obs.bat again to finish.');
      else if (await waitClosed(replayExe, 'The Replay OBS')) {
        start(replayExe, ['--portable', '--multi', '--disable-shutdown-check']);
        say(' Reopening the Replay OBS…');
        await sleep(3000);
        const end = Date.now() + 60000;
        while (!replay.status.connected && Date.now() < end) await sleep(500);
        r = await run();
      }
    }
  }
  main.stop?.(); replay?.stop?.();
}

// ---------------------------------------------------------------- main
async function main() {
  say('');
  say(' Score Overlays: OBS setup');
  say(' Checks both OBS and fixes only what\'s missing. Safe to run any time.');
  say('');
  // Quiet the OBS connection's own retry messages: this window says what's happening.
  const quiet = fn => (...a) => { if (!/^\[obs\]/.test(String(a[0]))) fn(...a); };
  console.warn = quiet(console.warn.bind(console));
  console.log = quiet(console.log.bind(console));

  loadEnv();
  const replaysOn = readJson(path.join(DATA_DIR, 'replays.json'), {})?.settings?.enabled !== false;
  let mainExe = null, replayExe = null;

  if (!WIN) {
    say(' (Not Windows: skipping the install and OBS file steps; checking scenes and sources only.)');
  } else {
    const mainDir = await stepInstall();
    if (mainDir) {
      mainExe = exeOf(mainDir);
      const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      const mainConfig = path.join(appdata, 'obs-studio');
      await stepWebsocket({ what: 'Main OBS', configDir: mainConfig, exe: mainExe, portKey: 'OBS_PORT', passwordKey: 'OBS_PASSWORD', defaultPort: 4455 });
      if (!isRunning(mainExe)) skipWizard(mainConfig);

      if (replaysOn) {
        const replayDir = process.env.REPLAY_OBS_DIR || path.join(os.homedir(), 'OBS-Replay');
        await stepReplayCopy(mainDir, replayDir);
        replayExe = exeOf(replayDir);
        const replayConfig = path.join(replayDir, 'config', 'obs-studio');
        await stepWebsocket({ what: 'Replay OBS', configDir: replayConfig, exe: replayExe, portKey: 'REPLAY_OBS_PORT', passwordKey: 'REPLAY_OBS_PASSWORD', defaultPort: 4456 });
        if (!isRunning(replayExe)) skipWizard(replayConfig);
        await stepReplayProfile(replayConfig, replayExe, defaultReplayFolder());
      } else say(' - Replays are turned off (Settings → Replays): skipping the Replay OBS.');
    }

    if (Object.keys(envChanges).length) {
      if (!fs.existsSync(path.join(ROOT, '.env')) && fs.existsSync(path.join(ROOT, '.env.example'))) fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(ROOT, '.env'));
      setEnvValues(envChanges);
      fixed(`.env updated (${Object.keys(envChanges).join(', ')})`);
    }

    // open both OBS
    if (mainExe && !isRunning(mainExe)) { say(' Opening OBS…'); start(mainExe, []); }
    if (replayExe && !isRunning(replayExe)) { say(' Opening the Replay OBS…'); start(replayExe, ['--portable', '--multi', '--disable-shutdown-check']); }
    if (mainExe || replayExe) await sleep(4000);
  }

  await phase2(mainExe, replayExe, replaysOn);

  say('');
  say(fixes ? ` All done: ${fixes} thing${fixes > 1 ? 's' : ''} fixed.` : ' All done: everything was already set up.');
  if (Object.keys(envChanges).length) say(' If Score Overlays is open, click "Restart server" so it uses the new OBS settings.');
  rl.close();
  process.exit(0);
}

main().catch(err => { console.error(`\n Setup stopped: ${err.message}`); rl.close(); process.exit(1); });
