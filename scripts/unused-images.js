// start.bat: deletes uploaded pictures nothing uses any more (public/assets/logos). A picture is in use if any of the
// app's settings files mentions it: the theme (badge, corner logo, camera swipe), the teams, the match (state.json,
// saved lower thirds), the demo's backup of the real match. Pictures that come with the app are always kept.
import fs from 'node:fs';
import path from 'node:path';

const IMAGE = /\.(png|jpe?g|svg|webp|gif)$/i;
export const SHIPPED = new Set(['riverside.svg', 'hillcrest.svg']); // the demo teams' badges

/** The image file names in `files` that no text in `texts` mentions as /assets/logos/<name>. */
export function unusedImages(files, texts) {
  const used = new Set();
  for (const t of texts) for (const m of String(t).matchAll(/\/assets\/logos\/([^"'\\\s?#)]+)/g)) used.add(decodeURIComponent(m[1]));
  return files.filter(f => IMAGE.test(f) && !SHIPPED.has(f) && !used.has(f));
}

/** Every .json file under the folders (settings, teams, match), read as text. */
function jsonTexts(dirs) {
  const out = [];
  const walk = dir => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) { try { out.push(fs.readFileSync(p, 'utf8')); } catch {} }
    }
  };
  dirs.forEach(walk);
  return out;
}

/** Deletes the unused pictures; returns their names. Throws (deleting nothing) if a settings file can't be read. */
export function deleteUnusedImages({ logosDir, scanDirs }) {
  let files = [];
  try { files = fs.readdirSync(logosDir); } catch { return []; }
  const texts = jsonTexts(scanDirs);
  // A settings file that's there but unreadable (e.g. half-written) could hide a picture in use: keep everything then.
  for (const t of texts) JSON.parse(t);
  const gone = [];
  for (const f of unusedImages(files, texts)) {
    try { fs.rmSync(path.join(logosDir, f)); gone.push(f); } catch {}
  }
  return gone;
}
