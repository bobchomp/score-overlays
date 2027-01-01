// Camera keys: OBS hotkeys (Ctrl+N / Numpad N) that switch cameras, through a hidden "Camera keys" scene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CameraKeys, CAMERA_KEYS_SCENE } from '../server/camera-keys.js';
import { cameraKeysState, bindCameraKeys } from '../scripts/obs-files.js';

function fakeObs() {
  const ws = new EventEmitter();
  const scenes = {}, inputs = new Set(), log = [];
  let nextId = 1;
  const obs = Object.assign(new EventEmitter(), {
    obs: ws, log, scenes,
    async call(type, d = {}) {
      log.push([type, d]);
      switch (type) {
        case 'GetSceneList': return { scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
        case 'CreateScene': scenes[d.sceneName] = []; return {};
        case 'GetSceneItemList': return { sceneItems: scenes[d.sceneName].map(i => ({ ...i })) };
        case 'GetInputSettings': if (!inputs.has(d.inputName)) throw new Error('No source'); return { inputSettings: {} };
        case 'CreateInput': inputs.add(d.inputName); scenes[d.sceneName].push({ sourceName: d.inputName, sceneItemId: nextId++, sceneItemEnabled: d.sceneItemEnabled }); return {};
        case 'CreateSceneItem': scenes[d.sceneName].push({ sourceName: d.sourceName, sceneItemId: nextId++, sceneItemEnabled: d.sceneItemEnabled }); return {};
        case 'SetSceneItemEnabled': scenes[d.sceneName].find(i => i.sceneItemId === d.sceneItemId).sceneItemEnabled = d.sceneItemEnabled; return {};
        default: return {};
      }
    },
  });
  return obs;
}

test('the Camera keys scene: nine hidden blank items, made once', async () => {
  const obs = fakeObs();
  const keys = new CameraKeys({ obs, onKey() {} });
  await keys.ensure();
  await keys.ensure();
  assert.deepEqual(obs.scenes[CAMERA_KEYS_SCENE].map(i => i.sourceName), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `Camera key ${n}`));
  assert.ok(obs.scenes[CAMERA_KEYS_SCENE].every(i => !i.sceneItemEnabled));
});

test("a key pressed in OBS: that tile's number goes to the app, and the item is hidden again for next time", async () => {
  const obs = fakeObs();
  const pressed = [];
  const keys = new CameraKeys({ obs, onKey: n => pressed.push(n) });
  await keys.ensure();
  const item = obs.scenes[CAMERA_KEYS_SCENE][2];
  item.sceneItemEnabled = true; // OBS's "Show" hotkey
  await keys.onShown({ sceneName: CAMERA_KEYS_SCENE, sceneItemId: item.sceneItemId, sceneItemEnabled: true });
  assert.deepEqual(pressed, [3]);
  assert.equal(item.sceneItemEnabled, false);
  await keys.onShown({ sceneName: 'Main', sceneItemId: item.sceneItemId, sceneItemEnabled: true });
  await keys.onShown({ sceneName: CAMERA_KEYS_SCENE, sceneItemId: item.sceneItemId, sceneItemEnabled: false });
  assert.deepEqual(pressed, [3], 'other scenes, and hiding, are ignored');
});

test("the hotkeys in OBS's files: Ctrl+N and Numpad N (also where OBS saved an empty list), added once, and a key changed in OBS is kept", () => {
  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ name: `Camera key ${n}`, id: n + 10 }));
  const col = JSON.stringify({ sources: [{ id: 'scene', name: 'Camera keys', settings: { items }, hotkeys: { 'libobs.show_scene_item.12': [{ key: 'OBS_KEY_F2' }], 'libobs.show_scene_item.11': [], 'libobs.hide_scene_item.11': [] } }] });
  assert.equal(cameraKeysState('{"sources":[]}'), 'missing');
  assert.equal(cameraKeysState(col), 'unbound');
  const r = bindCameraKeys(col);
  assert.equal(r.added, 8);
  const hk = JSON.parse(r.text).sources[0].hotkeys;
  assert.deepEqual(hk['libobs.show_scene_item.11'], [{ control: true, key: 'OBS_KEY_1' }, { key: 'OBS_KEY_NUM1' }]);
  assert.deepEqual(hk['libobs.show_scene_item.19'], [{ control: true, key: 'OBS_KEY_9' }, { key: 'OBS_KEY_NUM9' }]);
  assert.deepEqual(hk['libobs.show_scene_item.12'], [{ key: 'OBS_KEY_F2' }], "the person's own key for 2 is kept");
  assert.equal(cameraKeysState(r.text), 'bound');
  assert.equal(bindCameraKeys(r.text).added, 0);
});
