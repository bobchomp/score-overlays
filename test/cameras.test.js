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
  const c = new Cameras({ obs, wanted: () => open, orderFile: null });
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

/** A stand-in OBS for switching: one scene of cameras, logging what's asked. */
function switchObs(onAir = 'Cam A') {
  const items = ['Cam A', 'Cam B', 'Cam C'].map((n, i) => ({ sourceName: n, sceneItemId: i + 1, sceneItemIndex: i, inputKind: 'dshow_input', sceneItemEnabled: n === onAir, isGroup: false }));
  const filters = {};
  const log = [];
  return {
    items, filters, log,
    status: { connected: true }, config: { mainScene: 'Main' }, on() {},
    async call(type, d) {
      if (type === 'GetSceneItemList') return { sceneItems: items.map(x => ({ ...x })) };
      if (type === 'SetSceneItemEnabled') { items.find(x => x.sceneItemId === d.sceneItemId).sceneItemEnabled = d.sceneItemEnabled; log.push(`${d.sceneItemEnabled ? 'show' : 'hide'} ${items.find(x => x.sceneItemId === d.sceneItemId).sourceName}`); return {}; }
      if (type === 'SetSourceFilterSettings') { if (!filters[d.sourceName]) throw new Error('no filter'); filters[d.sourceName].push(d.filterSettings.opacity); return {}; }
      if (type === 'CreateSourceFilter') { assert.equal(d.filterKind, 'color_filter_v2'); filters[d.sourceName] = [d.filterSettings.opacity]; return {}; }
      return {};
    },
  };
}
const onAir = obs => obs.items.filter(x => x.sceneItemEnabled).map(x => x.sourceName);

test('switching cameras: cut, crossfade both ways (order kept), swipe, and one at a time', async () => {
  const { Cameras, FADE_FILTER } = await import('../server/cameras.js');
  assert.equal(FADE_FILTER, 'Camera fade');
  let how = 'cut';
  const obs = switchObs();
  const cams = new Cameras({ obs, transition: () => how, fadeMs: () => 120, wipeMs: () => 600, orderFile: null });

  await cams.cut('Cam B');
  assert.deepEqual(onAir(obs), ['Cam B']);
  assert.deepEqual(obs.log, ['show Cam B', 'hide Cam A'], 'the new camera goes on before the old one goes off');

  // fade up to a camera above: it fades in on top, then the old one goes
  how = 'fade';
  obs.log.length = 0;
  await cams.cut('Cam C');
  assert.deepEqual(onAir(obs), ['Cam C']);
  const up = [...obs.filters['Cam C']];
  assert.equal(up[0], 0, 'starts see-through');
  assert.ok(up.length > 3 && up.every((v, i) => i === 0 || v >= up[i - 1]), 'opacity only goes up');
  assert.equal(up.at(-1), 1, 'left fully visible');
  assert.deepEqual(obs.log, ['show Cam C', 'hide Cam B']);

  // fade down to a camera below: it goes on underneath and the top one fades out
  obs.log.length = 0;
  await cams.cut('Cam A');
  assert.deepEqual(onAir(obs), ['Cam A']);
  const down = obs.filters['Cam C'].slice(up.length);
  assert.ok(down.slice(0, -1).every((v, i) => i === 0 || v <= down[i - 1]), 'fades out');
  assert.equal(down.at(-2), 0, 'fully faded before it is hidden');
  assert.equal(down.at(-1), 1, 'then put back to fully visible (it is hidden by then)');
  assert.deepEqual(obs.log, ['show Cam A', 'hide Cam C']);
  assert.deepEqual(obs.items.map(x => x.sceneItemIndex), [0, 1, 2], 'the order of the cameras never changes');

  // swipe: the overlay is told first, and the cut happens while it covers the screen
  how = 'swipe';
  obs.log.length = 0;
  const wipes = [];
  cams.on('wipe', w => wipes.push({ ...w, onAir: onAir(obs) }));
  const t0 = Date.now();
  await cams.cut('Cam B');
  assert.equal(wipes.length, 1);
  assert.deepEqual(wipes[0].onAir, ['Cam A'], 'still the old camera when the swipe starts');
  assert.equal(wipes[0].totalMs, 600);
  assert.ok(Date.now() - t0 >= wipes[0].switchAtMs - 5, 'cut at the covered point');
  assert.deepEqual(onAir(obs), ['Cam B']);

  // presses during a transition wait their turn
  how = 'fade';
  await Promise.all([cams.cut('Cam C'), cams.cut('Cam A')]);
  assert.deepEqual(onAir(obs), ['Cam A']);

  // the camera already on air: nothing happens
  obs.log.length = 0;
  await cams.cut('Cam A');
  assert.deepEqual(obs.log, []);
});

test('cameras: the order chosen in the dock decides the numbers, and is kept', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { applyOrder } = await import('../server/cameras.js');
  const cams = ['Pi', 'Camera', 'Dugout'].map(name => ({ name }));
  assert.deepEqual(applyOrder(cams, ['Camera']).map(c => c.name), ['Camera', 'Pi', 'Dugout'], 'chosen first, the rest in scene order');
  assert.deepEqual(applyOrder(cams, ['Gone', 'Dugout', 'Pi']).map(c => c.name), ['Dugout', 'Pi', 'Camera'], 'a camera no longer there is skipped');
  assert.deepEqual(applyOrder([...cams, { name: 'Test video' }], ['Camera', 'Test video']).map(c => c.name), ['Test video', 'Camera', 'Pi', 'Dugout'], 'the test video is always 1');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-order-'));
  const orderFile = path.join(dir, 'order.json');
  const obs = Object.assign(new EventEmitter(), { status: { connected: false }, config: {} });
  const a = new Cameras({ obs, orderFile });
  a.list = cams.map(c => ({ ...c, on: false }));
  let sent = null;
  a.on('list', l => { sent = l.map(c => c.name); });
  a.setOrder(['Camera', 'Pi']);
  assert.deepEqual(sent, ['Camera', 'Pi', 'Dugout'], 'the dock gets the new order straight away');
  assert.deepEqual(new Cameras({ obs, orderFile }).order, ['Camera', 'Pi'], 'and it is still there after a restart');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fade speed: kept to 0.2–3 s in tenths, and starts at 1 s', async () => {
  const { actions } = await import('../server/actions.js');
  const { defaultState } = await import('../server/store.js');
  const st = defaultState();
  assert.equal(st.settings.camFadeMs, 1000);
  const set = v => { actions['settings.set'].run(st, { camFadeMs: v }); return st.settings.camFadeMs; };
  assert.equal(set(1540), 1500);
  assert.equal(set(50), 200);
  assert.equal(set(99999), 3000);
  assert.throws(() => set('fast'));
});
