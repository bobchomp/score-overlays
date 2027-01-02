// import_data.bat's helper: brings an Export settings file in, as the dock's Settings → General → Import settings does.
//   node scripts/import-data.js describe <file>   prints what's in it (JSON)
//   node scripts/import-data.js import <file>     brings it in
// The password is in SO_IMPORT_PASSWORD; for import, SO_TEAMS (merge | replace), SO_MATCH=1 (replace the current
// match) and SO_REMOTE=0 (leave remote access as it is). If the app is open it goes through the app (with the PIN
// from .env), so it shows straight away; if not, it's written into the app's saved files.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadEnv, setEnvValues } from '../server/config.js';

async function appApi(env, route, body) {
  let up = false;
  try { up = (await fetch(`http://127.0.0.1:${env.port}/__instance`, { signal: AbortSignal.timeout(2000) })).ok; } catch {}
  if (!up) return null;
  const res = await fetch(`http://127.0.0.1:${env.port}/api/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pin': env.pin || '' }, body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({ ok: false, error: `The app answered ${res.status}` }));
  if (!j.ok) throw new Error(j.error || 'The app refused it');
  return j;
}

/** The app's pieces, loaded from its saved files without starting anything (no OBS connection). */
async function offline() {
  const { Store } = await import('../server/store.js');
  const { Replays } = await import('../server/replays.js');
  const { Sound } = await import('../server/sound.js');
  const { ObsLink } = await import('../server/obs.js');
  const obs = new ObsLink({ url: 'ws://127.0.0.1:9' }, {}, 'Main OBS'); // never started: nothing connects
  const store = new Store({ persist: true });
  const replays = new Replays({ mainObs: obs });
  const sound = new Sound({ obs });
  return { store, replays, sound };
}

async function main() {
  const [cmd, file] = process.argv.slice(2);
  if (!['describe', 'import'].includes(cmd) || !file) throw new Error('Use: describe <file> | import <file>');
  let backup;
  try { backup = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error("That file can't be read as a Score Overlays settings file"); }
  const password = process.env.SO_IMPORT_PASSWORD || '';
  const env = loadEnv();
  if (cmd === 'describe') {
    const { unlockBackup, describeBackup } = await import('../server/backup.js');
    console.log(JSON.stringify(describeBackup(unlockBackup(backup, password))));
    return;
  }
  const opts = { teamsMode: process.env.SO_TEAMS === 'replace' ? 'replace' : 'merge', includeMatch: process.env.SO_MATCH === '1', includeRemote: process.env.SO_REMOTE !== '0' };
  const viaApp = await appApi(env, 'backup/import', { backup, password, ...opts });
  if (viaApp) { console.log(JSON.stringify({ via: 'app', imported: viaApp.imported })); return; }
  const { unlockBackup, importBackup } = await import('../server/backup.js');
  const r = importBackup(unlockBackup(backup, password), {
    ...(await offline()), ...opts,
    onRemote: ({ token, publicUrl }) => setEnvValues({ CLOUDFLARE_TUNNEL_TOKEN: token, PUBLIC_URL: publicUrl }),
  });
  console.log(JSON.stringify({ via: 'files', imported: r.imported }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(() => process.exit(0), err => { console.error(err.message); process.exit(1); });
}
