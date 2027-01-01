// OBS's own settings files, edited while OBS is closed (used by start.js):
//   - obs-websocket's config.json (turn the WebSocket server on, with a password)
//   - OBS's .ini files (skip the first-run wizard; the Replay OBS's Replay Buffer; the main OBS's stream,
//     recording and sound settings)
//   - the main OBS's scene collection (what its Virtual Camera sends, when it shares the camera)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CAMERA_KEYS_SCENE, KEY_SLOTS } from '../server/camera-keys.js';

export const newPassword = () => crypto.randomBytes(12).toString('base64url');

/**
 * What to do about one OBS's WebSocket settings.
 * If OBS already has its WebSocket server on, OBS is left alone and .env is made to match it.
 * Otherwise the server is turned on (needs OBS closed) with .env's password, or a new one.
 * @returns {{ needsWrite: boolean, config?: object, port: number, password: string }}
 */
export function websocketPlan(cfg, { port, password = '' }) {
  if (cfg && cfg.server_enabled === true) {
    return { needsWrite: false, port: Number(cfg.server_port) || 4455, password: cfg.auth_required === false ? '' : String(cfg.server_password || '') };
  }
  const pw = password || newPassword();
  return {
    needsWrite: true, port, password: pw,
    config: { ...(cfg || {}), first_load: false, server_enabled: true, server_port: port, auth_required: true, server_password: pw, alerts_enabled: cfg?.alerts_enabled ?? false },
  };
}

// ---------- .ini (OBS's simple format: [Section] then key=value lines)
const BOM = '﻿';

export function iniGet(text, section, key) {
  let inSec = false;
  for (const raw of String(text || '').replace(BOM, '').split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) { inSec = sec[1] === section; continue; }
    if (!inSec) continue;
    const i = line.indexOf('=');
    if (i > 0 && line.slice(0, i).trim() === key) return line.slice(i + 1);
  }
  return null;
}

/** Set key=value in [section], keeping every other line; adds the section/key if missing. */
export function iniSet(text, section, key, value) {
  const src = String(text || '');
  const bom = src.startsWith(BOM) ? BOM : '';
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.replace(BOM, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  let start = lines.findIndex(l => l.trim() === `[${section}]`);
  if (start < 0) {
    if (lines.length && lines.at(-1).trim() !== '') lines.push('');
    lines.push(`[${section}]`, `${key}=${value}`);
  } else {
    let end = lines.findIndex((l, i) => i > start && /^\s*\[.+\]\s*$/.test(l));
    if (end < 0) end = lines.length;
    const at = lines.findIndex((l, i) => i > start && i < end && l.includes('=') && l.slice(0, l.indexOf('=')).trim() === key);
    if (at >= 0) lines[at] = `${key}=${value}`;
    else {
      let ins = end;
      while (ins - 1 > start && lines[ins - 1].trim() === '') ins--; // before the blank line that ends the section
      lines.splice(ins, 0, `${key}=${value}`);
    }
  }
  return bom + lines.join(nl) + nl;
}

/** Same folder? OBS may save a path with doubled backslashes (C:\\\\Users\\\\…), so any run of slashes counts as one. */
export function samePath(a, b) {
  const norm = p => String(p || '').replace(/[\\/]+/g, '\\').replace(/\\$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * The Replay OBS's profile (basic.ini): Replay Buffer on, 20 s, saving to the replay folder
 * (the Recordings folder in the Score Overlays folder).
 * @returns {{ text: string, changed: boolean }}
 */
export function replayProfile(text, folder, seconds = 20, encoder = null) {
  const mode = iniGet(text, 'Output', 'Mode') || 'Simple';
  const cat = mode === 'Advanced' ? 'AdvOut' : 'SimpleOutput';
  const on = String(iniGet(text, cat, 'RecRB')).toLowerCase() === 'true';
  const secs = Number(iniGet(text, cat, 'RecRBTime')) || 0;
  const pathKey = mode === 'Advanced' ? 'RecFilePath' : 'FilePath';
  const sameFolder = samePath(iniGet(text, cat, pathKey), folder);
  // Simple mode: the buffer uses the stream encoder, so put it on the graphics card (the main OBS is encoding too).
  const enc = encoder && mode !== 'Advanced' ? [['StreamEncoder', encoder], ['RecEncoder', encoder], ['RecQuality', 'Stream'], ['VBitrate', String(REPLAY_BITRATE)]]
    .filter(([k, v]) => (iniGet(text, cat, k) ?? '') !== v) : [];
  if (on && secs >= seconds && sameFolder && !enc.length) return { text, changed: false };
  let out = text || '';
  if (!iniGet(out, 'General', 'Name')) out = iniSet(out, 'General', 'Name', 'Untitled');
  if (!iniGet(out, 'Output', 'Mode')) out = iniSet(out, 'Output', 'Mode', 'Simple');
  out = iniSet(out, cat, 'RecRB', 'true');
  out = iniSet(out, cat, 'RecRBTime', String(Math.max(secs, seconds)));
  if (!sameFolder) out = iniSet(out, cat, pathKey, folder);
  for (const [k, v] of enc) out = iniSet(out, cat, k, v);
  return { text: out, changed: true };
}

// ---------- encoders and the main OBS's profile

export const STREAM_BITRATE = 6000;  // kbps, 1080p
const REPLAY_BITRATE = 8000;
export const ENCODER_NAMES = { x264: 'Software (x264)', nvenc: 'NVIDIA NVENC', amd: 'AMD', qsv: 'Intel Quick Sync' };

/**
 * The best OBS (Simple mode) encoder for the graphics cards Windows lists. NVIDIA's MX and older GT laptop chips have
 * no video encoder, so they don't count. hq: worth a separate higher-quality recording (only on NVIDIA).
 */
/**
 * Whether OBS can use NVENC, from the output of OBS's own check (obs-plugins/64bit/obs-nvenc-test.exe, OBS 31+), an
 * ini like "[general]\nok=true\nnvenc_ver=..." or "ok=false\nreason=...". true / false, or null if it can't be read.
 */
export function nvencTestResult(text) {
  const ok = /^\s*ok\s*=\s*(true|false)\s*$/im.exec(String(text || ''));
  if (!ok) return { usable: null, reason: '' };
  const reason = /^\s*reason\s*=\s*(.+?)\s*$/im.exec(text)?.[1] || '';
  return { usable: ok[1].toLowerCase() === 'true', reason };
}

/** What OBS's log says about NVENC: true (it started), false (driver too old, not supported), or null. */
export function nvencFromLog(text) {
  const t = String(text || '');
  if (/does not support this NVENC version|please upgrade your driver|NVENC not supported|Missing NvEncodeAPI/i.test(t)) return false;
  if (/NVENC version: [\d.]+ \(compiled\)/i.test(t)) return true;
  return null;
}

/**
 * NVIDIA's driver number from Windows' driver version: the last five digits, e.g. 27.21.14.5751 -> 457.51 and
 * 32.0.15.6094 -> 560.94. null if it doesn't look like one.
 */
export function nvidiaDriver(windowsVersion) {
  const digits = String(windowsVersion || '').split('.').slice(-2).join('');
  if (!/^\d{5,}$/.test(digits)) return null;
  const five = digits.slice(-5);
  return Number(`${five.slice(0, 3)}.${five.slice(3)}`);
}
// Older than this, today's OBS can't use NVENC at all (its NVENC needs at least NVIDIA's SDK 12.1 driver).
export const NVENC_MIN_DRIVER = 531.61;

/**
 * The encoder to recommend once it's known whether OBS can use NVENC (usable false: it can't, e.g. a fresh Windows
 * with an old NVIDIA driver), so OBS isn't set to an encoder it will say is missing: the next best card, else x264.
 */
export function usableEncoder(enc, nvencUsable, gpuNames = []) {
  if (enc.encoder !== 'nvenc' || nvencUsable !== false) return { ...enc, nvencBlocked: false };
  return { ...pickEncoder(gpuNames, { noNvenc: true }), nvencBlocked: true, nvidia: enc.gpu };
}

export function pickEncoder(gpuNames = [], { noNvenc = false } = {}) {
  const names = gpuNames.map(String);
  const nvidia = names.find(n => /nvidia/i.test(n) && !/\bMX\s?\d|\bGT\s?\d{3,4}\b|\bGT\s?10\d0\b/i.test(n));
  if (nvidia && !noNvenc) return { encoder: 'nvenc', hq: true, gpu: nvidia };
  const amd = names.find(n => /radeon|\bamd\b/i.test(n));
  if (amd) return { encoder: 'amd', hq: false, gpu: amd };
  const intel = names.find(n => /intel/i.test(n) && /(uhd|iris|arc|hd graphics)/i.test(n));
  if (intel) return { encoder: 'qsv', hq: false, gpu: intel };
  return { encoder: 'x264', hq: false, gpu: names[0] || '' };
}

/**
 * The main OBS's stream, recording and sound settings (Simple output mode). Returns each setting that differs
 * from the recommended one; declined: { 'Section.Key': value } the person said no to before (not asked again).
 * bitrate: the stream bitrate to use (the upload speed test's, at most STREAM_BITRATE); null leaves it alone.
 * Advanced output mode is left alone: those settings were chosen by hand.
 * @returns {{ advanced: boolean, changes: {key: string, label: string, from: string, to: string, set: [string,string,string][]}[] }}
 */
export function mainProfilePlan(text, { encoder, hq, folder, bitrate = STREAM_BITRATE, bitrateNote = '' }, declined = {}) {
  if ((iniGet(text, 'Output', 'Mode') || 'Simple') === 'Advanced') return { advanced: true, changes: [] };
  const get = (sec, key, def) => iniGet(text, sec, key) ?? def;
  const changes = [];
  const want = (key, label, from, to, set, show = v => v) => {
    if (String(from) === String(to) || declined[key] === String(to)) return;
    changes.push({ key, label, from: show(from), to: show(to), value: String(to), set });
  };
  const encName = e => ENCODER_NAMES[e] || e;
  want('SimpleOutput.StreamEncoder', 'Stream encoder', get('SimpleOutput', 'StreamEncoder', 'x264'), encoder,
    [['SimpleOutput', 'StreamEncoder', encoder]], encName);
  // bitrate: what today's upload speed allows (null: not known, so left as it is)
  if (bitrate != null) {
    want('SimpleOutput.VBitrate', `Stream bitrate${bitrateNote}`, get('SimpleOutput', 'VBitrate', '2500'), bitrate,
      [['SimpleOutput', 'VBitrate', String(bitrate)]], v => `${v} kbps`);
  }
  const recQ = hq ? 'HQ' : 'Stream';
  const recNames = { Stream: 'Same as stream', HQ: 'High quality', Small: 'High quality, medium file size', Lossless: 'Lossless' };
  const recSet = [['SimpleOutput', 'RecQuality', recQ]];
  if (hq) recSet.push(['SimpleOutput', 'RecEncoder', encoder]);
  want('SimpleOutput.RecQuality', 'Recording quality', get('SimpleOutput', 'RecQuality', 'Stream'), recQ, recSet, v => recNames[v] || v);
  if (hq && get('SimpleOutput', 'RecQuality', 'Stream') === 'HQ') {
    want('SimpleOutput.RecEncoder', 'Recording encoder', get('SimpleOutput', 'RecEncoder', 'x264'), encoder, [['SimpleOutput', 'RecEncoder', encoder]], encName);
  }
  // Not in the file: OBS's own default, which differs between versions, so it's set either way.
  const fmt = get('SimpleOutput', 'RecFormat2', get('SimpleOutput', 'RecFormat', ''));
  want('SimpleOutput.RecFormat2', 'Recording format', fmt, 'mkv', [['SimpleOutput', 'RecFormat2', 'mkv'], ['SimpleOutput', 'RecFormat', 'mkv']],
    v => (v === 'mkv' ? 'MKV (safe if the laptop crashes)' : v ? v.replace('hybrid_', 'hybrid ').toUpperCase() : "OBS's default"));
  want('Video.AutoRemux', 'Also make an MP4 when recording stops', get('Video', 'AutoRemux', 'false'), 'true',
    [['Video', 'AutoRemux', 'true']], v => (v === 'true' ? 'yes' : 'no'));
  const path = get('SimpleOutput', 'FilePath', '');
  if (!samePath(path, folder)) want('SimpleOutput.FilePath', 'Recording folder', path || 'Videos', folder, [['SimpleOutput', 'FilePath', folder]]);
  want('Audio.SampleRate', 'Sound sample rate', get('Audio', 'SampleRate', '48000'), '48000', [['Audio', 'SampleRate', '48000']], v => `${Number(v) / 1000} kHz`);
  return { advanced: false, changes };
}

/** Apply the chosen changes from mainProfilePlan to the profile text. */
export function applyProfileChanges(text, changes) {
  let out = text || '';
  if (!iniGet(out, 'General', 'Name')) out = iniSet(out, 'General', 'Name', 'Untitled');
  if (!iniGet(out, 'Output', 'Mode')) out = iniSet(out, 'Output', 'Mode', 'Simple');
  for (const c of changes) for (const [sec, key, val] of c.set) out = iniSet(out, sec, key, val);
  return out;
}

// ---------- the main OBS's Virtual Camera
// With one camera, the main OBS shares it with the Replay OBS: its Virtual Camera sends one scene (just the
// camera, no graphics) and the Replay OBS records that. OBS keeps this in the scene collection file and only
// reads it when it starts, so it's written while OBS is closed.
const VCAM_SCENE_OUTPUT = 1; // OBS's VCamOutputType::SceneOutput

/** The scene collection file OBS loads: basic/scenes/<SceneCollectionFile>.json (user.ini in OBS 31+, global.ini before). */
export function collectionFile(configDir) {
  let name = null;
  for (const f of ['user.ini', 'global.ini']) {
    try { name = iniGet(fs.readFileSync(path.join(configDir, f), 'utf8'), 'Basic', 'SceneCollectionFile'); } catch {}
    if (name) break;
  }
  name = name || 'Untitled';
  return path.join(configDir, 'basic', 'scenes', name.endsWith('.json') ? name : `${name}.json`);
}

/** The scene the Virtual Camera sends, from the scene collection's text (null: it sends something else). */
export function vcamScene(collectionText) {
  try {
    const v = JSON.parse(String(collectionText).replace(BOM, ''))['virtual-camera'];
    return v && Number(v.type2) === VCAM_SCENE_OUTPUT ? String(v.scene || '') : null;
  } catch { return null; }
}

/** The scene collection's text with the Virtual Camera sending one scene. */
export function setVcamScene(collectionText, scene) {
  const data = JSON.parse(String(collectionText).replace(BOM, ''));
  data['virtual-camera'] = { type2: VCAM_SCENE_OUTPUT, scene };
  return JSON.stringify(data, null, 4);
}

/** The scene the main OBS's Virtual Camera sends (undefined if there's no scene collection file yet). */
export function readVcamScene(configDir) {
  try { return vcamScene(fs.readFileSync(collectionFile(configDir), 'utf8')); } catch { return undefined; }
}

/** Set it (OBS must be closed). False if there's no scene collection file yet (OBS makes one when it closes). */
export function writeVcamScene(configDir, scene) {
  const file = collectionFile(configDir);
  if (!fs.existsSync(file)) return false;
  fs.writeFileSync(file, setVcamScene(fs.readFileSync(file, 'utf8'), scene));
  return true;
}

// ---------------------------------------------------------------- missing replay clips
// The Replay Player keeps the last clip it played. Once that clip is deleted, OBS asks about the missing file
// every time it opens, so before it opens the player (and any video source whose clip in the Recordings folder has
// gone) is pointed at placeholder.mp4, which is always there.

/** OBS writes Windows paths with forward slashes, in any case. */
const normPath = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * The scene collection's text with missing clips pointed at the placeholder.
 * @param {string} collectionText
 * @param {{ players: string[], folder: string, placeholder: string, exists: (file: string) => boolean }} o
 * @returns {{ text: string, changed: string[] }} changed: the sources' names (text unchanged if none)
 */
export function pointMissingClips(collectionText, { players, folder, placeholder, exists }) {
  const data = JSON.parse(String(collectionText).replace(BOM, ''));
  const dir = `${normPath(folder)}/`;
  const changed = [];
  for (const src of data.sources || []) {
    if (src?.id !== 'ffmpeg_source' || !src.settings || src.settings.is_local_file === false) continue;
    const file = String(src.settings.local_file || '');
    if (!file || exists(file) || normPath(file) === normPath(placeholder)) continue;
    if (!players.includes(src.name) && !normPath(file).startsWith(dir)) continue;
    src.settings.local_file = placeholder.replace(/\\/g, '/');
    changed.push(src.name);
  }
  return { text: changed.length ? JSON.stringify(data, null, 4) : String(collectionText), changed };
}

/** Do it in the main OBS's files (OBS must be closed). Returns the sources changed. */
export function fixMissingClips(configDir, o) {
  const file = collectionFile(configDir);
  if (!fs.existsSync(file)) return [];
  const r = pointMissingClips(fs.readFileSync(file, 'utf8'), o);
  if (r.changed.length) fs.writeFileSync(file, r.text);
  return r.changed;
}

// ---------------------------------------------------------------- Replay OBS copy
// Plugins the Replay OBS (a copy of the main OBS folder) must not load. SRT Link listens on fixed network ports
// (UDP 9710 and 9711), so only one OBS on a PC can have it: the main one, where the cameras go. Paths are relative
// to the OBS folder.
export const REPLAY_SKIP = [
  ['obs-plugins', '64bit', 'srt-link.dll'],
  ['obs-plugins', '64bit', 'srt-link.pdb'],
  ['data', 'obs-plugins', 'srt-link'],
].map(p => path.join(...p));

/** For fs.cpSync's filter: false for anything in REPLAY_SKIP (under the main OBS folder). */
export function replayCopyFilter(mainDir) {
  const skip = REPLAY_SKIP.map(rel => path.resolve(mainDir, rel).toLowerCase());
  return src => {
    const s = path.resolve(src).toLowerCase();
    return !skip.some(k => s === k || s.startsWith(k + path.sep));
  };
}

/** Take REPLAY_SKIP out of an existing Replay OBS folder. Returns what was removed, and what couldn't be (in use). */
export function removeReplaySkips(replayDir) {
  const removed = [], failed = [];
  for (const rel of REPLAY_SKIP) {
    const p = path.join(replayDir, rel);
    if (!fs.existsSync(p)) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); removed.push(rel); } catch { failed.push(rel); }
  }
  return { removed, failed };
}

// ---------- camera keys: OBS hotkeys that switch cameras
// The app keeps a scene "Camera keys" in the main OBS with nine blank items ("Camera key 1"-"Camera key 9"). Each
// item's "Show" hotkey is Ctrl+N and Numpad N: pressing one shows the item, the app sees that, hides it again and
// switches to camera N (9: the adverts; server/camera-keys.js). OBS keeps hotkeys in the scene collection file and
// reads them when it starts, so they're written while OBS is closed. OBS saves an empty list for every hotkey with
// no key, so an empty one is filled in (a key cleared in OBS comes back); a key changed in OBS Settings -> Hotkeys
// is left alone.

const hasKey = (hotkeys, name) => Array.isArray(hotkeys?.[name]) && hotkeys[name].length > 0;

/** The collection's Camera keys scene: 'missing', 'unbound' (an item without its hotkey yet) or 'bound'. */
export function cameraKeysState(collectionText) {
  try {
    const data = JSON.parse(String(collectionText).replace(BOM, ''));
    const scene = (data.sources || []).find(s => s.id === 'scene' && s.name === CAMERA_KEYS_SCENE);
    if (!scene) return 'missing';
    const items = (scene.settings?.items || []).filter(it => /^Camera key [1-9]$/.test(it.name));
    if (items.length < KEY_SLOTS) return 'missing';
    return items.every(it => hasKey(scene.hotkeys, `libobs.show_scene_item.${it.id}`)) ? 'bound' : 'unbound';
  } catch { return 'missing'; }
}

/** The collection's text with Ctrl+N and Numpad N on each Camera key item that has no hotkey yet. */
export function bindCameraKeys(collectionText) {
  const data = JSON.parse(String(collectionText).replace(BOM, ''));
  const scene = (data.sources || []).find(s => s.id === 'scene' && s.name === CAMERA_KEYS_SCENE);
  if (!scene) return { text: String(collectionText), added: 0 };
  scene.hotkeys = scene.hotkeys || {};
  let added = 0;
  for (const it of scene.settings?.items || []) {
    const n = /^Camera key ([1-9])$/.exec(it.name)?.[1];
    const show = `libobs.show_scene_item.${it.id}`;
    if (!n || hasKey(scene.hotkeys, show)) continue;
    scene.hotkeys[show] = [{ control: true, key: `OBS_KEY_${n}` }, { key: `OBS_KEY_NUM${n}` }];
    scene.hotkeys[`libobs.hide_scene_item.${it.id}`] = scene.hotkeys[`libobs.hide_scene_item.${it.id}`] || [];
    added++;
  }
  return { text: added ? JSON.stringify(data, null, 4) : String(collectionText), added };
}

/** Read the main OBS's files: the Camera keys state. */
export function readCameraKeys(configDir) {
  try { return cameraKeysState(fs.readFileSync(collectionFile(configDir), 'utf8')); } catch { return 'missing'; }
}
/** Write the hotkeys (OBS must be closed). Returns how many were added. */
export function writeCameraKeys(configDir) {
  const file = collectionFile(configDir);
  if (!fs.existsSync(file)) return 0;
  const r = bindCameraKeys(fs.readFileSync(file, 'utf8'));
  if (r.added) fs.writeFileSync(file, r.text);
  return r.added;
}
