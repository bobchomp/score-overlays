import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { TestVideo, TEST_NAME, testVideoIndex } from '../server/test-video.js';
import { Cameras, readScene } from '../server/cameras.js';

const it = (sourceName, sceneItemIndex, inputKind = 'dshow_input') => ({ sourceName, sceneItemIndex, inputKind });

test('test video goes just above the cameras, so never over the graphics (whatever they are called)', () => {
  assert.equal(testVideoIndex([it('Camera', 0), it('Browser', 1, 'browser_source'), it(TEST_NAME, 2, 'ffmpeg_source')]), 1, 'added on top: moved under the graphics');
  assert.equal(testVideoIndex([it(TEST_NAME, 0, 'ffmpeg_source'), it('Camera', 1), it('Browser', 2, 'browser_source')]), 1, 'under the camera: moved over it');
  assert.equal(testVideoIndex([it('Camera', 0), it(TEST_NAME, 1, 'ffmpeg_source'), it('Browser', 2, 'browser_source')]), null, 'already right');
  assert.equal(testVideoIndex([it('Browser', 0, 'browser_source'), it(TEST_NAME, 1, 'ffmpeg_source')]), 0, 'no camera: at the bottom');
});

test('cameras: the test video counts as a camera, and a browser source not called "Match Graphics" is the graphics', () => {
  const { cams, graphics } = readScene([
    { sourceName: 'Camera', sceneItemId: 1, sceneItemIndex: 0, inputKind: 'dshow_input' },
    { sourceName: 'Browser', sceneItemId: 2, sceneItemIndex: 1, inputKind: 'browser_source' },
    { sourceName: TEST_NAME, sceneItemId: 3, sceneItemIndex: 2, inputKind: 'ffmpeg_source' },
  ]);
  assert.deepEqual(cams.map(c => c.name), ['Camera', TEST_NAME]);
  assert.equal(graphics.sourceName, 'Browser');
});

/** A small stand-in OBS: scenes of items, inputs with settings and mute. */
function fakeObs() {
  const scenes = {
    Main: [{ sourceName: 'Camera', sceneItemId: 1, sceneItemIndex: 0, inputKind: 'dshow_input', sceneItemEnabled: true }, { sourceName: 'Pi', sceneItemId: 3, sceneItemIndex: 1, inputKind: 'srt_link_camera', sceneItemEnabled: false }, { sourceName: 'Browser', sceneItemId: 2, sceneItemIndex: 2, inputKind: 'browser_source', sceneItemEnabled: true }],
    'Clean feed': [{ sourceName: 'Camera', sceneItemId: 1, sceneItemIndex: 0, inputKind: 'dshow_input', sceneItemEnabled: true }],
  };
  const inputs = {};
  let nextId = 10;
  const add = (list, sourceName, enabled) => { list.push({ sourceName, sceneItemId: nextId++, sceneItemIndex: list.length, inputKind: inputs[sourceName].kind, sceneItemEnabled: enabled }); return nextId - 1; };
  const obs = Object.assign(new EventEmitter(), {
    status: { connected: true }, config: { mainScene: 'Main' }, scenes, inputs,
    async call(type, d) {
      const list = scenes[d?.sceneName];
      const item = list?.find(x => x.sceneItemId === d.sceneItemId || x.sourceName === d.sourceName);
      switch (type) {
        case 'GetSceneList': return { scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
        case 'GetInputSettings': if (!inputs[d.inputName]) throw new Error('no such input'); return { inputSettings: inputs[d.inputName].settings, inputKind: inputs[d.inputName].kind };
        case 'CreateInput': inputs[d.inputName] = { kind: d.inputKind, settings: d.inputSettings, muted: false }; add(list, d.inputName, d.sceneItemEnabled !== false); return {};
        case 'SetInputSettings': Object.assign(inputs[d.inputName].settings, d.inputSettings); return {};
        case 'RemoveInput': delete inputs[d.inputName]; for (const k of Object.keys(scenes)) scenes[k] = scenes[k].filter(x => x.sourceName !== d.inputName).map((x, i) => ({ ...x, sceneItemIndex: i })); return {};
        case 'GetSceneItemId': if (!item) throw new Error('not in scene'); return { sceneItemId: item.sceneItemId };
        case 'CreateSceneItem': return { sceneItemId: add(list, d.sourceName, d.sceneItemEnabled !== false) };
        case 'GetSceneItemList': return { sceneItems: list.map(x => ({ ...x })) };
        case 'SetSceneItemIndex': { const rest = list.filter(x => x !== item).sort((a, b) => a.sceneItemIndex - b.sceneItemIndex); rest.splice(d.sceneItemIndex, 0, item); rest.forEach((x, i) => { x.sceneItemIndex = i; }); return {}; }
        case 'GetSceneItemEnabled': return { sceneItemEnabled: !!item?.sceneItemEnabled };
        case 'SetSceneItemEnabled': item.sceneItemEnabled = d.sceneItemEnabled; return {};
        case 'SetSceneItemTransform': item.transform = d.sceneItemTransform; return {};
        case 'SetInputMute': inputs[d.inputName].muted = d.inputMuted; return {};
        case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
        case 'GetCurrentProgramScene': return { currentProgramSceneName: Object.keys(scenes)[0] };
        case 'TriggerMediaInputAction': (obs.restarts ||= []).push(d.inputName); return {};
      }
      return {};
    },
  });
  return obs;
}
const order = list => list.slice().sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).map(x => x.sourceName);
const onAir = list => list.filter(x => x.sceneItemEnabled && x.inputKind !== 'browser_source').map(x => x.sourceName);

test('test video: upload, on (a camera, on air, under the graphics, and in the clean feed), sound, off (deleted), remove', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-video-'));
  const obs = fakeObs();
  const cameras = new Cameras({ obs, orderFile: null });
  const tv = new TestVideo({ obs, cameras, dir });
  await assert.rejects(tv.set({ on: true }), /Choose a video or a picture first/);
  await assert.rejects(tv.upload(Readable.from([Buffer.from('x')]), 'notes.txt', 1), /doesn't look like a video or a picture/);
  await tv.upload(Readable.from([Buffer.from('fake video bytes')]), 'match.mp4', 16);
  assert.equal(tv.status().video.name, 'match.mp4');
  assert.equal(obs.inputs[TEST_NAME], undefined, 'not in OBS until it is switched on');

  await tv.set({ on: true });
  const input = obs.inputs[TEST_NAME];
  assert.equal(input.kind, 'ffmpeg_source');
  assert.equal(input.settings.looping, true);
  assert.ok(fs.existsSync(input.settings.local_file), 'OBS reads the uploaded file');
  assert.deepEqual(order(obs.scenes.Main), ['Camera', 'Pi', TEST_NAME, 'Browser'], 'under the graphics');
  assert.deepEqual(onAir(obs.scenes.Main), [TEST_NAME], 'switched to it, the camera hidden');
  assert.deepEqual(order(obs.scenes['Clean feed']), ['Camera', TEST_NAME]);
  assert.equal(input.muted, true, 'muted unless asked');
  await cameras.poll();
  assert.deepEqual(cameras.list.map(c => `${c.name}:${c.label}`), [`${TEST_NAME}:Test video`, 'Pi:SRT Link'], 'in the Cameras card as camera 1, standing in for the camera that was 1');
  cameras.setOrder(['Pi']); // dragging while it's on
  assert.deepEqual(cameras.order.slice(0, 2), ['Camera', 'Pi'], 'the camera it stands in for keeps its place as 1');

  await tv.set({ sound: true });
  assert.equal(input.muted, false);
  assert.deepEqual(onAir(obs.scenes.Main), [TEST_NAME], 'a sound change leaves the cameras alone');

  // a new video replaces the old file
  const first = input.settings.local_file;
  await tv.upload(Readable.from([Buffer.from('another video')]), 'other.mov', 13);
  assert.notEqual(obs.inputs[TEST_NAME].settings.local_file, first);
  assert.ok(!fs.existsSync(first), 'the old file is deleted');

  // a picture in its place: an Image source of the same name, still on air and under the graphics
  await tv.upload(Readable.from([Buffer.from('fake png')]), 'card.png', 8);
  assert.equal(obs.inputs[TEST_NAME].kind, 'image_source');
  assert.ok(fs.existsSync(obs.inputs[TEST_NAME].settings.file), 'OBS reads the picture');
  assert.equal(tv.status().video.kind, 'image');
  assert.deepEqual(onAir(obs.scenes.Main), [TEST_NAME], 'stays on air');
  assert.deepEqual(order(obs.scenes.Main), ['Camera', 'Pi', TEST_NAME, 'Browser']);
  assert.deepEqual(order(obs.scenes['Clean feed']), ['Camera', TEST_NAME]);
  // and back to a video
  await tv.upload(Readable.from([Buffer.from('another video')]), 'other.mov', 13);
  assert.equal(obs.inputs[TEST_NAME].kind, 'ffmpeg_source');
  assert.deepEqual(onAir(obs.scenes.Main), [TEST_NAME]);

  await tv.set({ on: false });
  assert.equal(obs.inputs[TEST_NAME], undefined, 'off: deleted from OBS, not just hidden');
  assert.deepEqual(order(obs.scenes.Main), ['Camera', 'Pi', 'Browser']);
  await cameras.poll();
  assert.deepEqual(cameras.list.map(c => c.name), ['Camera', 'Pi'], 'Camera is back as 1');
  assert.deepEqual(onAir(obs.scenes.Main), ['Camera'], 'the camera is back on air');

  // the settings are kept for next time
  const again = new TestVideo({ obs, dir });
  assert.deepEqual({ ...again.status(), error: null }, { video: { name: 'other.mov', size: 13, kind: 'video' }, on: false, sound: true, error: null });

  // one left in OBS (hidden, by an older version) is deleted when the app connects with it off
  obs.inputs[TEST_NAME] = { kind: 'ffmpeg_source', settings: {}, muted: true };
  obs.scenes.Main.push({ sourceName: TEST_NAME, sceneItemId: 99, sceneItemIndex: 3, inputKind: 'ffmpeg_source', sceneItemEnabled: false });
  await tv.apply();
  assert.equal(obs.inputs[TEST_NAME], undefined);
  assert.deepEqual(onAir(obs.scenes.Main), ['Camera'], 'the camera stays on air');

  const file = tv.settings.video.path;
  await tv.remove();
  assert.ok(!fs.existsSync(file), 'remove deletes the file');
  assert.equal(tv.status().video, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('test video: it goes on top of the Replay OBS camera too, so replays show it (and comes out with it)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-video-'));
  const obs = fakeObs();
  const replay = fakeObs();
  // its own scene: just the clean camera it records
  for (const k of Object.keys(replay.scenes)) delete replay.scenes[k];
  const rs = { Replay: [{ sourceName: 'Clean camera', sceneItemId: 1, sceneItemIndex: 0, inputKind: 'dshow_input', sceneItemEnabled: true }] };
  const call = replay.call.bind(replay);
  replay.call = async (type, d) => {
    if (type === 'GetCurrentProgramScene') return { currentProgramSceneName: 'Replay' };
    if (type === 'GetSceneList') return { scenes: [{ sceneName: 'Replay' }] };
    return call(type, d);
  };
  Object.assign(replay.scenes, rs);
  const tv = new TestVideo({ obs, dir, getReplayObs: () => replay });
  await tv.upload(Readable.from([Buffer.from('fake video bytes')]), 'match.mp4', 16);
  await tv.set({ on: true });
  assert.equal(replay.inputs[TEST_NAME].kind, 'ffmpeg_source');
  assert.equal(replay.inputs[TEST_NAME].settings.local_file, obs.inputs[TEST_NAME].settings.local_file, 'the same file');
  assert.deepEqual(order(replay.scenes.Replay), ['Clean camera', TEST_NAME], 'on top of the camera it records');
  assert.equal(replay.scenes.Replay.find(x => x.sourceName === TEST_NAME).sceneItemEnabled, true);
  assert.deepEqual([obs.restarts, replay.restarts], [[TEST_NAME], [TEST_NAME]], 'both start from the beginning together');

  await tv.upload(Readable.from([Buffer.from('fake png')]), 'card.png', 8);
  assert.equal(replay.inputs[TEST_NAME].kind, 'image_source', 'a picture there too');
  assert.deepEqual(order(replay.scenes.Replay), ['Clean camera', TEST_NAME]);

  await tv.set({ on: false });
  assert.equal(replay.inputs[TEST_NAME], undefined, 'off: out of the Replay OBS too');
  assert.deepEqual(order(replay.scenes.Replay), ['Clean camera']);
  fs.rmSync(dir, { recursive: true, force: true });
});
