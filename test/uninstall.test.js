// uninstall.bat: taking the app's scenes, sources and filters out of the main OBS, and leaving everything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeAppFromCollection } from '../scripts/uninstall-tools.js';

const collection = {
  current_scene: 'REPLAY', current_program_scene: 'Main',
  scene_order: [{ name: 'Main' }, { name: 'REPLAY' }, { name: 'Clean feed' }, { name: 'Camera keys' }, { name: 'My interview' }],
  'virtual-camera': { type2: 1, scene: 'Clean feed' },
  sources: [
    { id: 'scene', name: 'Main', settings: { items: [{ name: 'Camera', id: 1 }, { name: 'Match Graphics', id: 2 }, { name: 'Test video', id: 3 }] },
      hotkeys: { 'libobs.show_scene_item.2': [], 'libobs.show_scene_item.1': [{ key: 'OBS_KEY_F1' }] } },
    { id: 'scene', name: 'My interview', settings: { items: [{ name: 'Camera', id: 1 }] } },
    { id: 'scene', name: 'REPLAY', settings: { items: [{ name: 'Replay Player', id: 1 }] } },
    { id: 'scene', name: 'Clean feed', settings: { items: [{ name: 'Camera', id: 1 }] } },
    { id: 'scene', name: 'Camera keys', settings: { items: [{ name: 'Camera key 1', id: 1 }] } },
    { id: 'dshow_input', name: 'Camera', filters: [{ name: 'Camera fade' }, { name: 'My LUT' }] },
    { id: 'wasapi_input_capture', name: 'Pitch mic', filters: [{ name: 'Replay dip' }] },
    { id: 'browser_source', name: 'Match Graphics' },
    { id: 'ffmpeg_source', name: 'Replay Player' },
    { id: 'color_source_v3', name: 'Camera key 1' },
    { id: 'ffmpeg_source', name: 'Test video' },
  ],
};

test("the app's scenes, sources and filters go; your own scenes, cameras and filters stay", () => {
  const r = removeAppFromCollection(JSON.stringify(collection));
  const d = JSON.parse(r.text);
  assert.deepEqual(d.sources.map(s => s.name), ['Main', 'My interview', 'Camera', 'Pitch mic']);
  assert.deepEqual(d.sources[0].settings.items.map(i => i.name), ['Camera']);
  assert.deepEqual(Object.keys(d.sources[0].hotkeys), ['libobs.show_scene_item.1'], "the removed item's hotkeys go too");
  assert.deepEqual(d.sources[2].filters.map(f => f.name), ['My LUT']);
  assert.deepEqual(d.sources[3].filters, []);
  assert.deepEqual(d.scene_order.map(s => s.name), ['Main', 'My interview']);
  assert.equal(d.current_scene, 'Main', "the scene OBS opens on isn't a removed one");
  assert.equal(d.current_program_scene, 'Main');
  assert.equal(d['virtual-camera'], undefined);
  assert.ok(r.removed.includes('REPLAY') && r.removed.includes('Match Graphics'));
});

test('nothing of the app there: the file is left exactly as it was', () => {
  const text = JSON.stringify({ sources: [{ id: 'scene', name: 'Main', settings: { items: [] } }], scene_order: [{ name: 'Main' }] });
  const r = removeAppFromCollection(text);
  assert.equal(r.text, text);
  assert.deepEqual(r.removed, []);
});
