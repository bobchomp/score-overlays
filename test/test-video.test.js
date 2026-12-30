import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { TestVideo, TEST_NAME, testVideoIndex } from '../server/test-video.js';

test('test video goes just under the graphics (over the cameras), or on top with no graphics', () => {
  const it = (sourceName, sceneItemIndex) => ({ sourceName, sceneItemIndex });
  assert.equal(testVideoIndex([it('Camera', 0), it('Match Graphics', 1), it(TEST_NAME, 2)]), 1, 'added on top: moved under the graphics');
  assert.equal(testVideoIndex([it(TEST_NAME, 0), it('Camera', 1), it('Match Graphics', 2)]), 1, 'under the camera: moved over it');
  assert.equal(testVideoIndex([it('Camera', 0), it(TEST_NAME, 1), it('Match Graphics', 2)]), null, 'already right');
  assert.equal(testVideoIndex([it(TEST_NAME, 0), it('Camera', 1)]), 1, 'clean feed: on top');
});

/** A small stand-in OBS: scenes of items, inputs with settings and mute. */
function fakeObs() {
  const scenes = { Main: [{ sourceName: 'Camera', sceneItemId: 1, sceneItemIndex: 0 }, { sourceName: 'Match Graphics', sceneItemId: 2, sceneItemIndex: 1 }], 'Clean feed': [{ sourceName: 'Camera', sceneItemId: 1, sceneItemIndex: 0 }] };
  const inputs = {};
  let nextId = 10;
  const obs = Object.assign(new EventEmitter(), {
    status: { connected: true }, config: { mainScene: 'Main' }, scenes, inputs,
    async call(type, d) {
      const list = scenes[d?.sceneName];
      const item = list?.find(x => x.sceneItemId === d.sceneItemId || x.sourceName === d.sourceName);
      switch (type) {
        case 'GetSceneList': return { scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
        case 'GetInputSettings': if (!inputs[d.inputName]) throw new Error('no such input'); return { inputSettings: inputs[d.inputName].settings };
        case 'CreateInput': inputs[d.inputName] = { kind: d.inputKind, settings: d.inputSettings, muted: false }; list.push({ sourceName: d.inputName, sceneItemId: nextId++, sceneItemIndex: list.length, enabled: true }); return {};
        case 'SetInputSettings': Object.assign(inputs[d.inputName].settings, d.inputSettings); return {};
        case 'RemoveInput': delete inputs[d.inputName]; for (const k of Object.keys(scenes)) scenes[k] = scenes[k].filter(x => x.sourceName !== d.inputName); return {};
        case 'GetSceneItemId': if (!item) throw new Error('not in scene'); return { sceneItemId: item.sceneItemId };
        case 'CreateSceneItem': list.push({ sourceName: d.sourceName, sceneItemId: nextId++, sceneItemIndex: list.length, enabled: true }); return { sceneItemId: nextId - 1 };
        case 'GetSceneItemList': return { sceneItems: list.map(x => ({ ...x })) };
        case 'SetSceneItemIndex': { const rest = list.filter(x => x !== item).sort((a, b) => a.sceneItemIndex - b.sceneItemIndex); rest.splice(d.sceneItemIndex, 0, item); rest.forEach((x, i) => { x.sceneItemIndex = i; }); return {}; }
        case 'SetSceneItemEnabled': item.enabled = d.sceneItemEnabled; return {};
        case 'SetSceneItemTransform': item.transform = d.sceneItemTransform; return {};
        case 'SetInputMute': inputs[d.inputName].muted = d.inputMuted; return {};
        case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
      }
      return {};
    },
  });
  return obs;
}
const order = list => list.slice().sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).map(x => x.sourceName);

test('test video: upload, show (over the camera, under the graphics, and in the clean feed), sound, off, remove', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-video-'));
  const obs = fakeObs();
  const tv = new TestVideo({ obs, dir });
  await assert.rejects(tv.set({ on: true }), /Choose a video first/);
  await assert.rejects(tv.upload(Readable.from([Buffer.from('x')]), 'notes.txt', 1), /doesn't look like a video/);
  await tv.upload(Readable.from([Buffer.from('fake video bytes')]), 'match.mp4', 16);
  assert.equal(tv.status().video.name, 'match.mp4');
  assert.equal(tv.status().video.size, 16);
  assert.equal(obs.inputs[TEST_NAME], undefined, 'not in OBS until it is switched on');

  await tv.set({ on: true });
  const input = obs.inputs[TEST_NAME];
  assert.equal(input.kind, 'ffmpeg_source');
  assert.equal(input.settings.looping, true);
  assert.ok(fs.existsSync(input.settings.local_file), 'OBS reads the uploaded file');
  assert.deepEqual(order(obs.scenes.Main), ['Camera', TEST_NAME, 'Match Graphics']);
  assert.deepEqual(order(obs.scenes['Clean feed']), ['Camera', TEST_NAME]);
  assert.equal(input.muted, true, 'muted unless asked');
  assert.equal(obs.scenes.Main.find(x => x.sourceName === TEST_NAME).transform.boundsWidth, 1920, 'fills the picture');

  await tv.set({ sound: true });
  assert.equal(input.muted, false);

  // a new video replaces the old file
  const first = input.settings.local_file;
  await tv.upload(Readable.from([Buffer.from('another video')]), 'other.mov', 13);
  assert.notEqual(obs.inputs[TEST_NAME].settings.local_file, first);
  assert.ok(!fs.existsSync(first), 'the old file is deleted');

  await tv.set({ on: false });
  assert.ok(obs.scenes.Main.find(x => x.sourceName === TEST_NAME).enabled === false, 'hidden when off');
  assert.ok(obs.scenes['Clean feed'].find(x => x.sourceName === TEST_NAME).enabled === false);

  // the settings are kept for next time
  const again = new TestVideo({ obs, dir });
  assert.deepEqual({ ...again.status(), error: null }, { video: { name: 'other.mov', size: 13 }, on: false, sound: true, error: null });

  const file = obs.inputs[TEST_NAME].settings.local_file;
  await tv.remove();
  assert.equal(obs.inputs[TEST_NAME], undefined, 'taken out of OBS');
  assert.ok(!fs.existsSync(file), 'and deleted');
  assert.equal(tv.status().video, null);
  fs.rmSync(dir, { recursive: true, force: true });
});
