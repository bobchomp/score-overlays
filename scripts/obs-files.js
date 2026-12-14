// OBS's own settings files, edited while OBS is closed (used by setup-obs.js):
//   - obs-websocket's config.json (turn the WebSocket server on, with a password)
//   - OBS's .ini files (skip the first-run wizard; turn the Replay Buffer on in the Replay OBS's profile)
import crypto from 'node:crypto';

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

/**
 * The Replay OBS's profile (basic.ini): Replay Buffer on, 20 s, saving to the replay folder
 * (the Recordings folder in the Score Overlays folder).
 * @returns {{ text: string, changed: boolean }}
 */
export function replayProfile(text, folder, seconds = 20) {
  const mode = iniGet(text, 'Output', 'Mode') || 'Simple';
  const cat = mode === 'Advanced' ? 'AdvOut' : 'SimpleOutput';
  const on = String(iniGet(text, cat, 'RecRB')).toLowerCase() === 'true';
  const secs = Number(iniGet(text, cat, 'RecRBTime')) || 0;
  const pathKey = mode === 'Advanced' ? 'RecFilePath' : 'FilePath';
  const sameFolder = String(iniGet(text, cat, pathKey) || '').replace(/[\\/]+$/, '').toLowerCase() === folder.replace(/[\\/]+$/, '').toLowerCase();
  if (on && secs >= seconds && sameFolder) return { text, changed: false };
  let out = text || '';
  if (!iniGet(out, 'General', 'Name')) out = iniSet(out, 'General', 'Name', 'Untitled');
  if (!iniGet(out, 'Output', 'Mode')) out = iniSet(out, 'Output', 'Mode', 'Simple');
  out = iniSet(out, cat, 'RecRB', 'true');
  out = iniSet(out, cat, 'RecRBTime', String(seconds));
  if (!sameFolder) out = iniSet(out, cat, pathKey, folder);
  return { text: out, changed: true };
}
