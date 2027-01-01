// Helpers for uninstall.bat (scripts/uninstall.ps1), in Node so they can use the app's own code and be tested:
//   node scripts/uninstall-tools.js scrub <OBS config folder>   remove the app's scenes and sources from the main OBS
//                                                               (OBS must be closed)
//   node scripts/uninstall-tools.js export <file>               save Export settings there, locked with the password
//                                                               in the SO_EXPORT_PASSWORD environment variable
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { collectionFile } from './obs-files.js';
import { GRAPHICS_NAME, SHARED_SCENE } from '../server/obs-setup.js';
import { REPLAY_SCENE, REPLAY_PLAYER } from '../server/replays.js';
import { ADVERT_SCENE, ADVERT_PLAYER } from '../server/adverts.js';
import { ALWAYS_SCENE, DIP_FILTER } from '../server/sound.js';
import { CAMERA_KEYS_SCENE, KEY_SLOTS, cameraKeySource } from '../server/camera-keys.js';
import { TEST_NAME, FADE_FILTER } from '../server/cameras.js';

const BOM = '\uFEFF';
const PROBE = 'Score Overlays setup (temporary)';
// What the app made in the main OBS. Your own scenes (e.g. Main), cameras and microphones stay.
export const APP_SCENES = [REPLAY_SCENE, SHARED_SCENE, ADVERT_SCENE, ALWAYS_SCENE, CAMERA_KEYS_SCENE];
export const APP_SOURCES = [GRAPHICS_NAME, REPLAY_PLAYER, ADVERT_PLAYER, TEST_NAME,
  ...Array.from({ length: KEY_SLOTS }, (_, i) => cameraKeySource(i + 1))];
export const APP_FILTERS = [FADE_FILTER, DIP_FILTER];
const isApp = name => APP_SCENES.includes(name) || APP_SOURCES.includes(name) || String(name).startsWith(PROBE);

/** A scene collection's text without the app's scenes, sources and filters. { text, removed: [names] } */
export function removeAppFromCollection(text) {
  const data = JSON.parse(String(text).replace(BOM, ''));
  const removed = [];
  const keep = [];
  for (const s of data.sources || []) {
    if (isApp(s.name)) { removed.push(s.name); continue; }
    if (s.id === 'scene' && Array.isArray(s.settings?.items)) {
      const gone = new Set(s.settings.items.filter(it => isApp(it.name)).map(it => it.id));
      if (gone.size) {
        s.settings.items = s.settings.items.filter(it => !gone.has(it.id));
        for (const id of gone) for (const k of ['show', 'hide']) delete s.hotkeys?.[`libobs.${k}_scene_item.${id}`];
      }
    }
    if (Array.isArray(s.filters)) {
      const before = s.filters.length;
      s.filters = s.filters.filter(f => !APP_FILTERS.includes(f.name));
      if (s.filters.length < before) removed.push(`${s.name}'s filters`);
    }
    keep.push(s);
  }
  data.sources = keep;
  if (Array.isArray(data.scene_order)) data.scene_order = data.scene_order.filter(s => !isApp(s.name));
  const first = data.scene_order?.[0]?.name || keep.find(s => s.id === 'scene')?.name || '';
  for (const k of ['current_scene', 'current_program_scene']) if (data[k] && isApp(data[k])) data[k] = first;
  if (data['virtual-camera'] && isApp(data['virtual-camera'].scene)) delete data['virtual-camera'];
  return { text: removed.length ? JSON.stringify(data, null, 4) : String(text), removed };
}

/** Remove them from the main OBS's scene collection file (OBS closed). Returns the names removed. */
export function scrubObs(configDir) {
  const file = collectionFile(configDir);
  if (!fs.existsSync(file)) return [];
  const r = removeAppFromCollection(fs.readFileSync(file, 'utf8'));
  if (r.removed.length) {
    fs.copyFileSync(file, `${file}.before-uninstall`);
    fs.writeFileSync(file, r.text);
  }
  return r.removed;
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'scrub') {
    const removed = scrubObs(arg);
    console.log(removed.length ? `Removed from OBS: ${removed.join(', ')}` : 'Nothing of the app\'s was left in OBS.');
  } else if (cmd === 'export') {
    const { backupFromDisk } = await import('../server/auto-backup.js');
    const { lockBackup } = await import('../server/backup.js');
    fs.writeFileSync(arg, JSON.stringify(lockBackup(backupFromDisk(), process.env.SO_EXPORT_PASSWORD)));
    console.log(`Settings saved: ${arg}`);
  } else throw new Error('Use: scrub <OBS config folder> | export <file>');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}
