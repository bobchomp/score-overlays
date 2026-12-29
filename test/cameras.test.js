import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Cameras, readScene, graphicsIndexFix } from '../server/cameras.js';

// OBS lists scene items bottom first by index (0 = bottom). Here SRT Link has just added a camera at the top.
const items = () => [
  { sceneItemId: 1, sceneItemIndex: 0, sourceName: 'Camera', inputKind: 'dshow_input', sceneItemEnabled: true },
  { sceneItemId: 2, sceneItemIndex: 1, sourceName: 'Live sound', inputKind: 'wasapi_input_capture', sceneItemEnabled: true },
  { sceneItemId: 3, sceneItemIndex: 2, sourceName: 'Match Graphics', inputKind: 'browser_source', sceneItemEnabled: true },
  { sceneItemId: 4, sceneItemIndex: 3, sourceName: 'Behind the goal', inputKind: 'srt_link_camera', sceneItemEnabled: true },
];

test('cameras: found in the scene, and the graphics go back above a camera added on top', () => {
  const { cams, graphics } = readScene(items());
  assert.deepEqual(cams.map(c => c.name), ['Camera', 'Behind the goal'], 'cameras only, bottom (first added) first');
  assert.equal(graphicsIndexFix(cams, graphics), 3);
  const fine = items().map(it => ({ ...it, sceneItemIndex: { 1: 0, 4: 1, 2: 2, 3: 3 }[it.sceneItemId] }));
  const r = readScene(fine);
  assert.equal(graphicsIndexFix(r.cams, r.graphics), null, 'already on top: left alone');
});

test('cameras: a cut shows the camera and hides the others; pictures only while a dock is open', async () => {
  const calls = [];
  let scene = items();
  const obs = Object.assign(new EventEmitter(), {
    status: { connected: true }, config: { mainScene: 'Main' },
    async call(type, d) {
      calls.push([type, d]);
      if (type === 'GetSceneItemList') return { sceneItems: scene };
      if (type === 'SetSceneItemEnabled') scene = scene.map(it => (it.sceneItemId === d.sceneItemId ? { ...it, sceneItemEnabled: d.sceneItemEnabled } : it));
      if (type === 'SetSceneItemIndex') scene = scene.map(it => (it.sceneItemId === d.sceneItemId ? { ...it, sceneItemIndex: d.sceneItemIndex } : it.sceneItemIndex > 2 && it.sceneItemIndex <= d.sceneItemIndex ? { ...it, sceneItemIndex: it.sceneItemIndex - 1 } : it));
      if (type === 'GetInputSettings') return { inputSettings: { latency_ms: 1500 } };
      if (type === 'GetSourceScreenshot') return { imageData: `data:image/jpeg;base64,${d.sourceName}` };
      return {};
    },
  });
  let open = false;
  const c = new Cameras({ obs, wanted: () => open });
  await c.poll();
  assert.ok(calls.some(([t, d]) => t === 'SetSceneItemIndex' && d.sceneItemId === 3), 'graphics moved back on top');
  assert.deepEqual(c.list.map(x => [x.name, x.label, x.delaySec]), [['Camera', 'Camera', null], ['Behind the goal', 'SRT Link', 1.5]]);
  assert.ok(!calls.some(([t]) => t === 'GetSourceScreenshot'), 'no pictures with no dock open');
  open = true;
  await c.poll();
  assert.equal(c.pictures.Camera, 'data:image/jpeg;base64,Camera');
  await c.cut('Behind the goal');
  const on = Object.fromEntries(scene.map(it => [it.sourceName, it.sceneItemEnabled]));
  assert.equal(on['Behind the goal'], true);
  assert.equal(on.Camera, false);
  assert.equal(on['Live sound'], true, 'only cameras are hidden');
  await assert.rejects(c.cut('Nope'), /isn't in the Main scene/);
});
