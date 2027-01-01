// Save a settings backup to data/backups (the update runs this before downloading a new version).
//   node scripts/backup-now.js ["reason"]
import { execFileSync } from 'node:child_process';
import { ROOT } from '../server/config.js';
import { saveAutoBackup, AUTO_BACKUP_DIR } from '../server/auto-backup.js';

let commit = null;
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
try {
  const reason = process.argv[2] || 'manual';
  const name = saveAutoBackup(commit ? `${reason} (${commit})` : reason, { commit });
  console.log(`Settings backed up: ${AUTO_BACKUP_DIR}\\${name}`.replace(/\\/g, process.platform === 'win32' ? '\\' : '/'));
  process.exit(0);
} catch (err) {
  console.error(`Couldn't back up the settings: ${err.message}`);
  process.exit(1);
}
