// Automatic settings backups, made before each update (scripts/update.ps1 runs scripts/backup-now.js when there's an
// update to download). The same contents as Settings → Export settings, built from the files on disk, so it works
// while the app is closed. They stay on this PC, in data/backups (never in git), unlocked: nobody is there to type
// a password during an update, and the same details are already on this PC unlocked. The last 5 are kept.
// The dock lists them under Settings → General → Exports & backup, and restores one through the normal import.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, readJson, loadEnv } from './config.js';
import { exportBackup, checkBackup } from './backup.js';
import { Store } from './store.js';

export const AUTO_BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const KEEP = 5;
const NAME = /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2} [\w .()-]{1,60}\.json$/;

/** This setup, from the files on disk (the server doesn't need to be running). */
export function backupFromDisk({ commit = null } = {}) {
  let state;
  try { state = new Store({ persist: true }).state; } catch { state = new Store({ persist: false }).state; }
  const replays = { settings: readJson(path.join(DATA_DIR, 'replays.json'), {})?.settings || null };
  const soundSaved = readJson(path.join(DATA_DIR, 'sound.json'), null);
  const env = loadEnv();
  return exportBackup({ store: { state }, replays, sound: soundSaved ? { settings: soundSaved } : null, commit, remote: env.tunnel });
}

/** Save one ("2027-01-01 11.30.05 before update (abc1234).json"), keeping the newest KEEP. Returns its name. */
export function saveAutoBackup(reason = 'manual', { dir = AUTO_BACKUP_DIR, commit = null, backup = null, at = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const d = at;
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  const clean = String(reason).replace(/[^\w .()-]/g, '').trim().slice(0, 60) || 'backup';
  const name = `${stamp} ${clean}.json`;
  const b = backup || backupFromDisk({ commit });
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ ...b, auto: { reason: clean } }));
  for (const old of listAutoBackups({ dir }).slice(KEEP)) { try { fs.rmSync(path.join(dir, old.name), { force: true }); } catch {} }
  return name;
}

/** Newest first: [{ name, at, reason }] */
export function listAutoBackups({ dir = AUTO_BACKUP_DIR } = {}) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => NAME.test(f)); } catch { return []; }
  return files.sort().reverse().map(name => {
    const [, y, mo, da, h, mi, s, reason] = name.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2}) (.+)\.json$/);
    return { name, at: new Date(+y, mo - 1, +da, +h, +mi, +s).toISOString(), reason };
  });
}

/** One of them, by its name (only names from the list: nothing else on the PC can be read this way). */
export function readAutoBackup(name, { dir = AUTO_BACKUP_DIR } = {}) {
  if (!NAME.test(String(name)) || !listAutoBackups({ dir }).some(b => b.name === name)) throw new Error('Backup not found');
  const b = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  checkBackup(b);
  return b;
}
