// Settings backup: export everything that makes up this setup into one file, and import it on another device.
//
// In the file: teams (squads, colours, managers, formations), every badge image, the theme, the dock's options,
// the replay settings (with the replay keyboard shortcuts), the Sound tab's settings, the current match, and the remote-access (Cloudflare tunnel) key and address. Left out:
// the PIN and the OBS passwords (start.bat sets them up on each PC), the adverts (big videos) and each PC's own
// camera order and test video. The file is locked with a password chosen at export
// (AES-256-GCM, key from scrypt), because it holds player names and the tunnel key.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LOGOS_DIR, listTeams, saveTeam, deleteTeam, loadTheme, saveTheme } from './config.js';

export const BACKUP_KIND = 'score-overlays-backup';
const LOGO_URL = '/assets/logos/';
const IMAGE_EXT = /\.(png|jpe?g|svg|webp|gif)$/i;

export function exportBackup({ store, replays, sound = null, commit = null, remote = null }) {
  const logos = {};
  for (const f of fs.readdirSync(LOGOS_DIR)) {
    if (IMAGE_EXT.test(f)) logos[f] = fs.readFileSync(path.join(LOGOS_DIR, f)).toString('base64');
  }
  let replaySettings = null;
  try {
    replaySettings = structuredClone(replays.settings);
    delete replaySettings.main;    // OBS addresses/passwords are in .env, per device
    delete replaySettings.replay;
  } catch { replaySettings = null; }
  const state = structuredClone(store.state);
  return {
    kind: BACKUP_KIND,
    version: 1,
    exportedAt: new Date().toISOString(),
    appVersion: commit,
    teams: listTeams(),
    theme: loadTheme(),
    options: state.settings,
    replaySettings,
    soundSettings: sound?.settings ? structuredClone(sound.settings) : null,
    match: { state },
    remote: remote?.token ? { tunnelToken: remote.token, publicUrl: remote.publicUrl || '' } : null,
    logos,
  };
}

export const LOCKED_KIND = 'score-overlays-backup-locked';
const MIN_PASSWORD = 6;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Lock a backup with a password. The result is what goes in the file. */
export function lockBackup(backup, password) {
  password = String(password ?? '');
  if (password.length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters`);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, SCRYPT);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(backup), 'utf8'), cipher.final()]);
  return {
    kind: LOCKED_KIND,
    version: 1,
    exportedAt: backup.exportedAt,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

/** Open a locked backup with its password. Files from before backups were locked pass straight through. */
export function unlockBackup(file, password) {
  if (file?.kind !== LOCKED_KIND) return file;
  const fail = msg => Object.assign(new Error(msg), { locked: true });
  if (!password) throw fail('This file is locked. Enter the password it was exported with.');
  try {
    const key = crypto.scryptSync(String(password), Buffer.from(file.salt, 'base64'), 32, SCRYPT);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
    const text = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
    return JSON.parse(text);
  } catch {
    throw fail('Wrong password, or the file is damaged.');
  }
}

/** What's in a backup, for the "are you sure?" step. */
export function describeBackup(b) {
  checkBackup(b);
  const st = b.match?.state;
  const score = st ? scoreOf(st) : null;
  return {
    exportedAt: b.exportedAt,
    teams: (b.teams || []).map(t => t.name),
    hasTheme: !!b.theme,
    hasOptions: !!b.options,
    hasReplaySettings: !!b.replaySettings,
    hasSound: !!b.soundSettings,
    match: st?.teams?.home?.id ? `${st.teams.home.name} ${score.home}–${score.away} ${st.teams.away.name}` : null,
    remote: b.remote?.tunnelToken ? (b.remote.publicUrl || 'remote access (no address saved)') : null,
    logos: Object.keys(b.logos || {}).length,
  };
}

/**
 * Bring a backup in. teamsMode: 'merge' (add and update teams) or 'replace' (end up with exactly the file's teams).
 * includeMatch: replace the current match with the one in the file.
 */
export function importBackup(b, { store, replays, sound = null, onThemeChange, onRemote, teamsMode = 'merge', includeMatch = false, includeRemote = true }) {
  checkBackup(b);
  const done = [];

  // Badges first, so teams and the theme can point at them. A file with the same name but different content
  // on this device is kept: the imported one gets a new name, and everything that used it follows.
  const rename = new Map();
  for (const [name, data] of Object.entries(b.logos || {})) {
    const base = path.basename(name);
    if (!IMAGE_EXT.test(base)) continue;
    const buf = Buffer.from(String(data), 'base64');
    let target = base;
    for (let n = 2; fs.existsSync(path.join(LOGOS_DIR, target)) && !sameFile(path.join(LOGOS_DIR, target), buf); n++) {
      target = base.replace(IMAGE_EXT, m => `-${n}${m}`);
    }
    if (!fs.existsSync(path.join(LOGOS_DIR, target))) fs.writeFileSync(path.join(LOGOS_DIR, target), buf);
    if (target !== base) rename.set(LOGO_URL + base, LOGO_URL + target);
  }
  const logo = url => rename.get(url) || url;
  if (Object.keys(b.logos || {}).length) done.push(`${Object.keys(b.logos).length} badge image(s)`);

  // Teams
  if (Array.isArray(b.teams)) {
    const incoming = new Set();
    for (const t of b.teams) {
      const saved = saveTeam({ ...t, logo: logo(t.logo || '') });
      incoming.add(saved.id);
    }
    let removed = 0;
    if (teamsMode === 'replace') {
      for (const t of listTeams()) if (!incoming.has(t.id)) { deleteTeam(t.id); removed++; }
    }
    done.push(`${b.teams.length} team(s)${teamsMode === 'replace' ? `, ${removed} other team(s) removed` : ''}`);
  }

  // Theme and the dock's options
  if (b.theme) {
    saveTheme({ ...b.theme, clubLogo: logo(b.theme.clubLogo || '') });
    onThemeChange?.();
    done.push('theme');
  }
  if (b.options) { store.dispatch('settings.set', b.options); done.push('options'); }

  // Replay settings (the OBS addresses and passwords stay in this device's .env: they aren't in the file)
  if (b.replaySettings && replays?.updateSettings) {
    try { replays.updateSettings(b.replaySettings); done.push('replay settings'); } catch (err) { done.push(`replay settings skipped (${err.message})`); }
  }

  // Sound tab settings (sources with the same OBS name as on the other PC)
  if (b.soundSettings && sound?.importSettings) {
    try { sound.importSettings(b.soundSettings); done.push('sound settings'); } catch (err) { done.push(`sound settings skipped (${err.message})`); }
  }

  // Remote access: written into this device's .env, and the tunnel (re)starts straight away.
  if (includeRemote && b.remote?.tunnelToken && onRemote) {
    onRemote({ token: String(b.remote.tunnelToken), publicUrl: String(b.remote.publicUrl || '') });
    done.push('remote access');
  }

  // The match, with nothing left on air. Otherwise refresh the current match's copies of any imported teams.
  if (includeMatch && b.match?.state) {
    const st = structuredClone(b.match.state);
    for (const s of ['home', 'away']) if (st.teams?.[s]) st.teams[s].logo = logo(st.teams[s].logo || '');
    if (st.match) st.match.competitionLogo = logo(st.match.competitionLogo || '');
    if (st.graphics) for (const g of ['lowerThird', 'board', 'lineup', 'shootout']) if (st.graphics[g]) st.graphics[g].visible = false;
    // Undo brings back the match that was here before the import.
    const before = {};
    for (const k of ['match', 'teams', 'clock', 'events', 'shootout']) before[k] = structuredClone(store.state[k]);
    store.replace(st, [...store.undoStack, { label: 'Import settings', type: 'backup.import', snapshot: before, at: Date.now() }].slice(-30));
    done.push('the match');
  } else {
    for (const s of ['home', 'away']) {
      const id = store.state.teams[s].id;
      if (id && b.teams?.some(t => t.id === id)) store.dispatch('team.refresh', { teamId: id });
    }
  }
  return { imported: done };
}

export function checkBackup(b) {
  if (!b || typeof b !== 'object' || b.kind !== BACKUP_KIND) throw new Error("That isn't a Score Overlays settings file");
  if (b.version !== 1) throw new Error('That settings file is from a newer version of Score Overlays: update this device first');
}

function sameFile(file, buf) {
  const hash = x => crypto.createHash('sha1').update(x).digest('hex');
  try { return hash(fs.readFileSync(file)) === hash(buf); } catch { return false; }
}

function scoreOf(st) {
  const s = { home: 0, away: 0 };
  for (const e of st.events || []) if (e.type === 'goal' && s[e.team] !== undefined) s[e.team]++;
  return s;
}
