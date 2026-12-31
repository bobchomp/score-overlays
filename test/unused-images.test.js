import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unusedImages, deleteUnusedImages } from '../scripts/unused-images.js';

test('a picture is unused when no settings file mentions it; the demo badges are always kept', () => {
  const files = ['badge.png', 'old-badge.png', 'swipe.png', 'riverside.svg', 'notes.txt'];
  const texts = ['{"clubLogo":"/assets/logos/badge.png"}', '{"cameraSwipeImage":{"url":"/assets/logos/swipe.png?v=2"}}'];
  assert.deepEqual(unusedImages(files, texts), ['old-badge.png']);
});

test('start.bat deletes unused pictures, looking in every settings file (teams and nested folders too)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'images-'));
  const logos = path.join(root, 'logos'), data = path.join(root, 'data'), config = path.join(root, 'config');
  fs.mkdirSync(logos); fs.mkdirSync(path.join(data, 'sub'), { recursive: true }); fs.mkdirSync(path.join(config, 'teams'), { recursive: true });
  for (const f of ['corner.png', 'team.png', 'lt.png', 'unused.jpg', 'unused-2.webp']) fs.writeFileSync(path.join(logos, f), 'x');
  fs.writeFileSync(path.join(data, 'theme.json'), JSON.stringify({ cornerLogo: { url: '/assets/logos/corner.png' } }));
  fs.writeFileSync(path.join(data, 'sub', 'state.json'), JSON.stringify({ saved: [{ badge: '/assets/logos/lt.png' }] }));
  fs.writeFileSync(path.join(config, 'teams', 'ross.json'), JSON.stringify({ logo: '/assets/logos/team.png' }));
  assert.deepEqual(deleteUnusedImages({ logosDir: logos, scanDirs: [data, config] }).sort(), ['unused-2.webp', 'unused.jpg']);
  assert.deepEqual(fs.readdirSync(logos).sort(), ['corner.png', 'lt.png', 'team.png']);
  // a settings file that can't be read: nothing is deleted
  fs.writeFileSync(path.join(logos, 'maybe.png'), 'x');
  fs.writeFileSync(path.join(data, 'broken.json'), '{"clubLogo": "/assets/lo');
  assert.throws(() => deleteUnusedImages({ logosDir: logos, scanDirs: [data, config] }));
  assert.ok(fs.existsSync(path.join(logos, 'maybe.png')));
});
