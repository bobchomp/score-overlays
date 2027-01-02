// Match-day checks for start.bat: the things at a ground that spoil a stream and nothing else catches.
//   - the laptop on its charger, and Windows' power plan on full performance while the app runs
//   - Windows Update: a restart it's waiting for, and active hours so it never restarts itself mid-match
//   - apps that use the upload (OneDrive, Dropbox, Teams, Zoom...) or grab the webcam
//   - the connection: wired or Wi-Fi, and the Wi-Fi signal
//   - the upload speed, and the stream bitrate that fits it
// The Windows parts run PowerShell / netsh / reg; the parsing and the sums are plain functions (tested).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, readJson, writeJsonAtomic } from '../server/config.js';

export const POWER_FILE = path.join(DATA_DIR, 'power.json');

function ps(command) {
  return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim();
}
function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

// ---------------------------------------------------------------- power
/** On the charger? { battery: false } on a PC without one. */
export function powerStatus() {
  const out = ps('Add-Type -AssemblyName System.Windows.Forms; $p = [System.Windows.Forms.SystemInformation]::PowerStatus; "$($p.PowerLineStatus)|$($p.BatteryChargeStatus)|$([int]($p.BatteryLifePercent * 100))"');
  return parsePowerStatus(out);
}
export function parsePowerStatus(out) {
  const [line, charge, pct] = String(out).trim().split('|');
  if (/NoSystemBattery/i.test(charge || '')) return { battery: false, plugged: true, percent: null };
  return { battery: true, plugged: !/^Offline$/i.test(line || ''), percent: Number(pct) >= 0 && Number(pct) <= 100 ? Number(pct) : null };
}

const HIGH_PERFORMANCE = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const ULTIMATE = 'e9a42b02-d5df-448d-aa00-03f14749eb61';
// Windows 10/11 laptops with only "Balanced" have a power mode slider instead: these are its settings
export const BEST_PERFORMANCE_MODE = 'ded574b5-45a0-4f42-8737-46345c09c238';
const OVERLAY_API = `Add-Type -Namespace SO -Name Pwr -MemberDefinition '[DllImport("powrprof.dll")] public static extern uint PowerSetActiveOverlayScheme(Guid g); [DllImport("powrprof.dll")] public static extern uint PowerGetEffectiveOverlayScheme(out Guid g);'`;

/** powercfg /list → [{ guid, name, active }] */
export function parsePowercfgList(out) {
  const plans = [];
  for (const line of String(out).split(/\r?\n/)) {
    const m = line.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\(([^)]*)\)\s*(\*)?/i);
    if (m) plans.push({ guid: m[1].toLowerCase(), name: m[2].trim(), active: !!m[3] });
  }
  return plans;
}

/**
 * Full performance while the app runs: the High performance plan if the laptop has one, otherwise the power mode
 * slider on "Best performance". What it was before is kept in data/power.json and put back when the app closes
 * (restorePower). Returns a line to show, or throws.
 */
export function boostPower() {
  const plans = parsePowercfgList(run('powercfg', ['/list']));
  const active = plans.find(p => p.active);
  const saved = readJson(POWER_FILE, null); // still there if the app didn't close properly last time: keep the original
  const best = plans.find(p => p.guid === ULTIMATE) || plans.find(p => p.guid === HIGH_PERFORMANCE);
  if (best) {
    if (active?.guid === best.guid) return { changed: false, text: `Power plan: ${best.name}` };
    if (!saved) writeJsonAtomic(POWER_FILE, { plan: active?.guid || null });
    run('powercfg', ['/setactive', best.guid]);
    return { changed: true, text: `Power plan: ${best.name} while Score Overlays is open (was ${active?.name || 'another plan'})` };
  }
  const now = ps(`${OVERLAY_API}; $g = [Guid]::Empty; [void][SO.Pwr]::PowerGetEffectiveOverlayScheme([ref]$g); $g.ToString()`).toLowerCase();
  if (now === BEST_PERFORMANCE_MODE) return { changed: false, text: 'Power mode: Best performance' };
  if (!saved) writeJsonAtomic(POWER_FILE, { overlay: now });
  const r = ps(`${OVERLAY_API}; [SO.Pwr]::PowerSetActiveOverlayScheme([Guid]'${BEST_PERFORMANCE_MODE}')`);
  if (r !== '0') throw new Error(`Windows said ${r}`);
  return { changed: true, text: 'Power mode: Best performance while Score Overlays is open' };
}

/** Put the power plan back as it was before start.bat (the app is closing). */
export function restorePower() {
  if (process.platform !== 'win32') return;
  restoreLid();
  const saved = readJson(POWER_FILE, null);
  if (!saved) return;
  try {
    if (saved.plan) run('powercfg', ['/setactive', saved.plan]);
    if (saved.overlay && /^[0-9a-f-]{36}$/.test(saved.overlay)) ps(`${OVERLAY_API}; [void][SO.Pwr]::PowerSetActiveOverlayScheme([Guid]'${saved.overlay}')`);
  } catch {}
  try { fs.rmSync(POWER_FILE, { force: true }); } catch {}
}

// ---------------------------------------------------------------- laptop lid
export const LID_FILE = path.join(DATA_DIR, 'lid.json');
const LID = ['SUB_BUTTONS', 'LIDACTION']; // 0 do nothing, 1 sleep, 2 hibernate, 3 shut down

/** powercfg /query … LIDACTION → { ac, dc } (numbers; undefined if not shown) */
export function parseLidQuery(out) {
  const val = which => { const m = String(out).match(new RegExp(`Current ${which} Power Setting Index:\\s*0x([0-9a-f]+)`, 'i')); return m ? parseInt(m[1], 16) : undefined; };
  return { ac: val('AC'), dc: val('DC') };
}

/**
 * Closing the lid does nothing while the app is open (laptops only: the setting is in the power plan now in use,
 * so this runs after boostPower). What it was is kept in data/lid.json and put back when the app closes
 * (restoreLid). Returns a line to show, or throws.
 */
export function keepAwakeWithLidClosed() {
  const plan = parsePowercfgList(run('powercfg', ['/list'])).find(p => p.active);
  if (!plan) throw new Error('no active power plan');
  const now = parseLidQuery(run('powercfg', ['/query', plan.guid, ...LID]));
  if (now.ac === undefined) throw new Error('this PC has no lid setting');
  if (now.ac === 0 && now.dc === 0) return { changed: false, text: 'Closing the lid: does nothing' };
  if (!readJson(LID_FILE, null)) writeJsonAtomic(LID_FILE, { plan: plan.guid, ac: now.ac, dc: now.dc });
  run('powercfg', ['/setacvalueindex', plan.guid, ...LID, '0']);
  run('powercfg', ['/setdcvalueindex', plan.guid, ...LID, '0']);
  run('powercfg', ['/setactive', plan.guid]); // apply
  return { changed: true, text: 'Closing the lid: does nothing while Score Overlays is open (so the stream carries on)' };
}

/** Put the lid setting back (the app is closing). */
export function restoreLid() {
  if (process.platform !== 'win32') return;
  const saved = readJson(LID_FILE, null);
  if (!saved) return;
  try {
    if (/^[0-9a-f-]{36}$/.test(saved.plan)) {
      for (const [flag, v] of [['/setacvalueindex', saved.ac], ['/setdcvalueindex', saved.dc]]) {
        if (Number.isInteger(v) && v >= 0 && v <= 3) run('powercfg', [flag, saved.plan, ...LID, String(v)]);
      }
      const active = parsePowercfgList(run('powercfg', ['/list'])).find(p => p.active);
      if (active) run('powercfg', ['/setactive', active.guid]);
    }
  } catch {}
  try { fs.rmSync(LID_FILE, { force: true }); } catch {}
}

// ---------------------------------------------------------------- Windows Update
const regExists = key => { try { run('reg', ['query', key]); return true; } catch { return false; } };

/** Windows has installed an update and is waiting to restart (it may restart by itself outside active hours). */
export function restartPending() {
  return regExists('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')
    || regExists('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending');
}

export const ACTIVE_HOURS = { start: 8, end: 23 }; // Windows allows up to 18 hours
const UX_KEY = 'HKLM\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings';

/** reg query output → { start, end, smart } (numbers; undefined when not set) */
export function parseActiveHours(out) {
  const val = name => { const m = String(out).match(new RegExp(`${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i')); return m ? parseInt(m[1], 16) : undefined; };
  return { start: val('ActiveHoursStart'), end: val('ActiveHoursEnd'), smart: val('SmartActiveHoursState') };
}
/** Do the active hours cover 8am to 11pm (so no restart then)? Windows' own "adjust automatically" doesn't count. */
export function activeHoursCover(h, want = ACTIVE_HOURS) {
  if (h.smart === 1 || h.start === undefined || h.end === undefined) return false;
  const inside = x => (h.start <= h.end ? x >= h.start && x <= h.end : x >= h.start || x <= h.end);
  const span = ((h.end - h.start) + 24) % 24;
  return inside(want.start) && inside(want.end) && span >= ((want.end - want.start) + 24) % 24;
}
export function readActiveHours() {
  try { return parseActiveHours(run('reg', ['query', UX_KEY])); } catch { return {}; }
}
/** Set them (Windows asks for administrator access). Returns true if they're set afterwards. */
export function setActiveHours(want = ACTIVE_HOURS) {
  const inner = [
    `$k = 'HKLM:\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings'`,
    'if (-not (Test-Path $k)) { New-Item $k -Force | Out-Null }',
    `Set-ItemProperty $k ActiveHoursStart ${want.start} -Type DWord`,
    `Set-ItemProperty $k ActiveHoursEnd ${want.end} -Type DWord`,
    'Set-ItemProperty $k SmartActiveHoursState 0 -Type DWord',
  ].join('; ');
  const b64 = Buffer.from(inner, 'utf16le').toString('base64');
  ps(`Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${b64}'`);
  return activeHoursCover(readActiveHours(), want);
}

// ---------------------------------------------------------------- apps using the upload or the camera
// exe (lower case) → what to call it, and how to close it
export const COMPETING_APPS = {
  'onedrive.exe': { name: 'OneDrive', why: 'syncs files over the upload', close: ['onedrive', ['/shutdown']] },
  'dropbox.exe': { name: 'Dropbox', why: 'syncs files over the upload' },
  'googledrivefs.exe': { name: 'Google Drive', why: 'syncs files over the upload' },
  'icloudservices.exe': { name: 'iCloud', why: 'syncs files over the upload' },
  'icloudphotos.exe': { name: 'iCloud Photos', why: 'syncs photos over the upload' },
  'ms-teams.exe': { name: 'Microsoft Teams', why: 'uses the upload and can take the webcam' },
  'teams.exe': { name: 'Microsoft Teams', why: 'uses the upload and can take the webcam' },
  'zoom.exe': { name: 'Zoom', why: 'uses the upload and can take the webcam' },
  'skype.exe': { name: 'Skype', why: 'uses the upload and can take the webcam' },
  'discord.exe': { name: 'Discord', why: 'uses the upload and can take the webcam' },
  'steam.exe': { name: 'Steam', why: 'downloads and updates games' },
  'epicgameslauncher.exe': { name: 'Epic Games', why: 'downloads and updates games' },
  'qbittorrent.exe': { name: 'qBittorrent', why: 'uploads to other people' },
  'utorrent.exe': { name: 'uTorrent', why: 'uploads to other people' },
  'bittorrent.exe': { name: 'BitTorrent', why: 'uploads to other people' },
};

/** tasklist /fo csv /nh → the competing apps running, one entry each. */
export function findCompeting(tasklistCsv) {
  const seen = new Map();
  for (const line of String(tasklistCsv).split(/\r?\n/)) {
    const exe = (line.match(/^"([^"]+)"/)?.[1] || '').toLowerCase();
    const app = COMPETING_APPS[exe];
    if (app && ![...seen.values()].some(a => a.name === app.name)) seen.set(exe, { exe, ...app });
  }
  return [...seen.values()];
}
/**
 * Which of n numbered items to take (apps to close, settings to change), from the answer to "Which?": Enter or "all"
 * = every one, "n"/"none" = none,
 * otherwise the numbers typed (e.g. "1 3" or "1,3"). Returns the 0-based indexes, or null if the answer doesn't make
 * sense (ask again).
 */
export function pickNumbers(answer, n) {
  const a = String(answer ?? '').trim().toLowerCase();
  if (!a || a === 'y' || a === 'yes' || a === 'all' || a === 'a') return [...Array(n).keys()];
  if (a === 'n' || a === 'no' || a === 'none') return [];
  const parts = a.split(/[\s,]+/).filter(Boolean);
  if (!parts.every(p => /^\d+$/.test(p) && +p >= 1 && +p <= n)) return null;
  return [...new Set(parts.map(p => +p - 1))].sort((x, y) => x - y);
}

export const pickApps = pickNumbers;

export function runningCompeting() {
  try { return findCompeting(run('tasklist', ['/fo', 'csv', '/nh'])); } catch { return []; }
}
export function closeApp(app) {
  try {
    if (app.close) run(app.close[0], app.close[1]);
    else run('taskkill', ['/f', '/im', app.exe]);
  } catch {}
}

// ---------------------------------------------------------------- the connection
/** netsh wlan show interfaces → { connected, ssid, signal } (first Wi-Fi adapter) */
export function parseWlan(out) {
  const get = k => String(out).match(new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'im'))?.[1]?.trim();
  const state = get('State') || '';
  const signal = Number((get('Signal') || '').replace('%', ''));
  return { connected: /^connected$/i.test(state), ssid: get('SSID') || '', signal: Number.isFinite(signal) && get('Signal') ? signal : null };
}
/** Is a cable plugged in and connected? (a physical, non-Wi-Fi adapter that's up) */
export function wiredUp() {
  try {
    return ps("@(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and $_.MediaType -eq '802.3' -and $_.InterfaceDescription -notmatch 'Wi-?Fi|Wireless|WLAN|Bluetooth' }).Count") !== '0';
  } catch { return false; }
}
export function wlanStatus() {
  try { return parseWlan(run('netsh', ['wlan', 'show', 'interfaces'])); } catch { return { connected: false, ssid: '', signal: null }; }
}
/** How good a Wi-Fi signal is for streaming. */
export function signalRating(pct) {
  if (pct == null) return 'unknown';
  return pct >= 70 ? 'good' : pct >= 50 ? 'weak' : 'poor';
}

// ---------------------------------------------------------------- upload speed
export const SPEED_URL = 'https://speed.cloudflare.com/__up';

/**
 * Measure the upload: a few connections send random data for about `seconds`, each send growing while it's quick.
 * Only data the server confirmed counts. Returns { kbps, bytes, ms } (kbps null if nothing got through).
 */
export async function measureUpload({ seconds = 8, streams = 4, url = SPEED_URL, post = null, now = () => Date.now() } = {}) {
  const send = post || (async (body, signal) => {
    const r = await fetch(url, { method: 'POST', body, signal, headers: { 'content-type': 'application/octet-stream' } });
    await r.arrayBuffer().catch(() => {});
    if (!r.ok) throw new Error(`speed test answered ${r.status}`);
  });
  const start = now();
  const deadline = start + seconds * 1000;
  const ac = new AbortController();
  const hardStop = setTimeout(() => ac.abort(), seconds * 1000 + 4000);
  const pool = crypto.randomBytes(8 * 1048576);
  let bytes = 0, last = start, err = null;
  const worker = async () => {
    let size = 256 * 1024;
    while (now() < deadline && !ac.signal.aborted) {
      const t = now();
      try { await send(pool.subarray(0, size), ac.signal); } catch (e) { if (!ac.signal.aborted) err = e; return; }
      bytes += size; last = now();
      if (last - t < 1500) size = Math.min(size * 2, pool.length);
    }
  };
  try { await Promise.all(Array.from({ length: streams }, worker)); } finally { clearTimeout(hardStop); ac.abort(); }
  if (!bytes && err) throw err;
  const ms = Math.max(1, last - start);
  return { kbps: bytes ? Math.round((bytes * 8) / ms) : null, bytes, ms };
}

export const AUDIO_KBPS = 160;
/**
 * The video bitrate to stream at for an upload speed: about three-quarters of the upload (room for the audio and
 * for the speed going up and down), in steps of 500, at most `max` (the normal 6000 kbps).
 */
export function bitrateFor(uploadKbps, max = 6000) {
  if (!uploadKbps) return null;
  const fit = Math.floor((uploadKbps * 0.75 - AUDIO_KBPS) / 500) * 500;
  return Math.max(500, Math.min(max, fit));
}
export const mbps = kbps => (kbps >= 10000 ? Math.round(kbps / 1000) : Math.round(kbps / 100) / 10);
