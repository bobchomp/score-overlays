import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createObsSetup } from '../server/obs-setup.js';
import { fakeObs } from './helpers/fake-obs.js';

const ATEM = { itemName: 'Blackmagic ATEM Mini', itemValue: 'ATEM Mini:\\\\?\\usb#vid_1edb' };
const MS2109 = { itemName: 'USB Video', itemValue: 'USB Video:\\\\?\\usb#vid_534d' };
const VCAM = { itemName: 'OBS Virtual Camera', itemValue: 'OBS Virtual Camera:' };
const MIC = { itemName: 'Microphone (Focusrite USB)', itemValue: '{0.0.1.00000000}.{focusrite}' };
const names = { scene: 'REPLAY', player: 'Replay Player' };

function rig({ main = {}, replay = {}, replaysOn = true, vcamFile = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-setup-'));
  const mainObs = fakeObs({ devices: { dshow_input: [ATEM, MS2109], wasapi_input_capture: [MIC] }, ...main });
  const replayObs = fakeObs({ devices: { dshow_input: [ATEM, MS2109] }, video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 }, ...replay });
  const setup = createObsSetup({
    mainObs, getReplayObs: () => (replaysOn ? replayObs : null), getNames: () => names, port: 3000, liveScene: 'Main',
    file: path.join(dir, 'obs-setup.json'), replayFolder: path.join(dir, 'Replays'),
    mainVcamScene: vcamFile ? () => vcamFile.scene : null,
  });
  return { mainObs, replayObs, setup, dir };
}
const byId = (r, id) => r.items.find(i => i.id === id);

test('a brand-new OBS pair: everything missing is offered, made, and a second run finds nothing to do', async () => {
  const { mainObs, replayObs, setup, dir } = rig();
  const before = await setup.inspect();
  assert.equal(before.toFix, 6);
  const live = byId(before, 'main-live');
  assert.deepEqual(live.choices.map(c => c.key), ['camera', 'sound']);
  assert.deepEqual(live.choices[0].options.map(o => o.label), ['Blackmagic ATEM Mini', 'USB Video']);
  assert.deepEqual(live.choices[1].options.map(o => o.label), ['From the camera above', 'Microphone (Focusrite USB)', 'None (Desktop Audio only)']);
  assert.ok(!mainObs.st.scenes.has('Score Overlays setup (temporary)'), 'the device probe cleans up after itself');
  assert.equal(mainObs.st.inputs.size, 0);

  const r = await setup.apply({ camera: ATEM.itemValue, sound: `mic:${MIC.itemValue}`, fps: '50', cleanCamera: MS2109.itemValue });
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  // main OBS
  assert.deepEqual(mainObs.st.video, { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 50, fpsDenominator: 1 });
  assert.equal(mainObs.st.program, 'Main');
  assert.deepEqual(mainObs.items('Main'), ['Camera', 'Live sound', 'Match Graphics'], 'graphics on top of the live scene');
  assert.equal(mainObs.st.inputs.get('Camera').settings.video_device_id, ATEM.itemValue);
  assert.equal(mainObs.st.inputs.get('Live sound').settings.device_id, MIC.itemValue);
  assert.equal(mainObs.st.inputs.get('Match Graphics').settings.url, 'http://localhost:3000/overlay');
  const replayScene = mainObs.items('REPLAY');
  assert.equal(replayScene.at(-1), 'Match Graphics', 'graphics on top of REPLAY (for the bug and the wipe)');
  assert.ok(replayScene.includes('Replay Player'));
  assert.ok(replayScene.indexOf('Live sound') < replayScene.indexOf('Replay Player'), 'live sound underneath the replay, still playing');
  // Replay OBS
  assert.equal(replayObs.st.inputs.get('Clean camera').settings.video_device_id, MS2109.itemValue);
  assert.equal(replayObs.st.video.fpsNumerator, 50, 'same frame rate as the main OBS');
  assert.equal(replayObs.st.profile['SimpleOutput.RecRB'], 'true');
  assert.equal(replayObs.st.profile['SimpleOutput.RecRBTime'], '20');
  assert.equal(replayObs.st.profile['SimpleOutput.FilePath'], path.join(dir, 'Replays'));
  assert.ok(fs.existsSync(path.join(dir, 'Replays')));
  assert.equal(r.restartReplayObs, true, 'OBS only reads the Replay Buffer setting when it starts');

  // after the Replay OBS is reopened the buffer is available; run again: nothing to do, nothing changed
  replayObs.st.bufferActive = true;
  const again = await setup.inspect();
  assert.equal(again.toFix, 0, JSON.stringify(again.items.filter(i => i.status !== 'ok')));
  const sources = () => [...mainObs.st.inputs.keys(), ...replayObs.st.inputs.keys()].sort();
  const before2 = sources();
  const r2 = await setup.apply({});
  assert.equal(r2.results.length, 0);
  assert.deepEqual(sources(), before2, 'no extra sources (the device probes are removed)');
  assert.equal(byId(again, 'main-live').detail, 'Already there');
});

test("the person's own setup is left alone; only the missing bits are added", async () => {
  const { mainObs, setup } = rig({
    main: {
      scenes: { 'Live Cam': ['ATEM', 'Scoreboard'], Other: [] }, program: 'Live Cam',
      inputs: { ATEM: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } }, Scoreboard: { kind: 'browser_source', settings: { url: 'http://localhost:3000/overlay', width: 1920, height: 1080 } } },
      video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 25, fpsDenominator: 1 },
    },
  });
  const rep = await setup.inspect();
  assert.equal(byId(rep, 'main-video').status, 'ok');
  assert.equal(byId(rep, 'main-video').choices[0].value, '25', 'shows the frame rate OBS already has');
  assert.equal(byId(rep, 'main-live').label, 'Live scene "Live Cam"', 'their live scene is used, not a new "Main"');
  assert.match(byId(rep, 'main-graphics').detail, /"REPLAY"/);
  assert.doesNotMatch(byId(rep, 'main-graphics').detail, /Live Cam/);

  // the clean camera list marks the ATEM as taken: one capture device can't be open in both OBS
  const clean = byId(rep, 'replay-camera').choices[0];
  assert.equal(clean.options.find(o => o.value === ATEM.itemValue).disabled, true);
  assert.equal(clean.value, MS2109.itemValue);

  const r = await setup.apply({});
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  assert.ok(!mainObs.calls('SetVideoSettings').length, 'video left alone');
  assert.ok(!mainObs.st.scenes.has('Main'));
  assert.deepEqual(mainObs.items('Live Cam'), ['ATEM', 'Scoreboard'], 'live scene untouched');
  assert.equal(mainObs.items('REPLAY').at(-1), 'Scoreboard', 'their existing overlay source reused in REPLAY');
  assert.ok(!mainObs.st.inputs.has('Match Graphics'));
  assert.equal(mainObs.items('REPLAY')[0], 'ATEM', 'ATEM sound kept playing during replays');

  // changing only the frame rate changes only the frame rate
  const r2 = await setup.apply({ fps: '50' });
  assert.deepEqual(r2.results.map(x => x.id), ['main-video']);
  assert.equal(mainObs.st.video.fpsNumerator, 50);
});

test('picking the main OBS camera as the clean feed is refused with the reason', async () => {
  const { replayObs, setup } = rig({
    main: { scenes: { Main: ['ATEM'] }, program: 'Main', inputs: { ATEM: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } } } },
  });
  const r = await setup.apply({ cleanCamera: ATEM.itemValue });
  const cam = r.results.find(x => x.id === 'replay-camera');
  assert.equal(cam.ok, false);
  assert.match(cam.message, /only be open in one OBS/);
  assert.ok(!replayObs.st.inputs.has('Clean camera'));
});

test('replays off: the Replay OBS is not touched and no REPLAY scene is made', async () => {
  const { mainObs, setup } = rig({ replaysOn: false });
  const rep = await setup.inspect();
  assert.ok(byId(rep, 'replay-off'));
  assert.ok(!byId(rep, 'main-replay'));
  await setup.apply({ camera: ATEM.itemValue });
  assert.ok(!mainObs.st.scenes.has('REPLAY'));
  assert.deepEqual(mainObs.items('Main'), ['Camera', 'Match Graphics']);
});

test('a running Replay Buffer at the wrong frame rate and folder is stopped, changed and started again', async () => {
  const { replayObs, setup, dir } = rig({
    main: { scenes: { Main: [] }, program: 'Main', video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 25, fpsDenominator: 1 } },
    replay: { inputs: { Cam: { kind: 'dshow_input', settings: {} } }, scenes: { Scene: ['Cam'] }, bufferActive: true, profile: { 'Output.Mode': 'Simple', 'SimpleOutput.RecRB': 'true', 'SimpleOutput.RecRBTime': '20', 'SimpleOutput.FilePath': 'D:\\Clips' } },
  });
  const r = await setup.apply({});
  const buf = r.results.find(x => x.id === 'replay-buffer');
  assert.ok(buf.ok, buf.message);
  assert.equal(replayObs.st.video.fpsNumerator, 25);
  assert.equal(replayObs.st.bufferActive, true, 'running again');
  assert.equal(replayObs.st.profile['SimpleOutput.FilePath'], path.join(dir, 'Replays'), 'clips go to the Recordings folder');
  assert.ok(buf.message.includes('saving to'));
  assert.equal((await setup.inspect()).items.find(i => i.id === 'replay-buffer').status, 'ok');
  assert.equal(r.restartReplayObs, false);
});

test('cameras that are already set up can still be switched to another device', async () => {
  const { mainObs, replayObs, setup } = rig({
    main: { scenes: { Main: ['Cam 1', 'Scoreboard'] }, program: 'Main', inputs: { 'Cam 1': { kind: 'dshow_input', settings: { video_device_id: MS2109.itemValue, res_type: 1 } }, Scoreboard: { kind: 'browser_source', settings: { url: 'http://localhost:3000/overlay' } } } },
    replay: { scenes: { Scene: ['Clean'] }, inputs: { Clean: { kind: 'dshow_input', settings: { video_device_id: 'Old Card:\\\\?\\usb#gone' } } } },
  });
  const rep = await setup.inspect();
  const cam = byId(rep, 'main-camera');
  assert.equal(cam.status, 'ok');
  assert.equal(cam.label, 'Camera: "Cam 1"');
  assert.equal(cam.choices[0].value, MS2109.itemValue, 'the current device is the default');
  const clean = byId(rep, 'replay-camera');
  assert.equal(clean.choices[0].options[0].label, 'Old Card (not connected now)', "the current device is kept in the list even when it's unplugged");
  assert.equal(clean.choices[0].options.find(o => o.value === MS2109.itemValue).disabled, true, 'the main camera is marked as taken');

  // keeping the defaults changes nothing
  assert.equal((await setup.apply({})).results.filter(r => /camera/i.test(r.id)).length, 0);

  // switch the live camera to the ATEM and the clean feed to the USB card
  const r = await setup.apply({ camera: ATEM.itemValue, cleanCamera: MS2109.itemValue });
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  assert.deepEqual(mainObs.st.inputs.get('Cam 1').settings, { video_device_id: ATEM.itemValue, res_type: 1 }, 'same source, other settings kept');
  assert.deepEqual(mainObs.items('Main'), ['Cam 1', 'Scoreboard'], 'no new source');
  assert.equal(replayObs.st.inputs.get('Clean').settings.video_device_id, MS2109.itemValue);
});

test('a live scene with no camera in it gets one at the bottom', async () => {
  const { mainObs, setup } = rig({ main: { scenes: { Main: ['Scoreboard'] }, program: 'Main', inputs: { Scoreboard: { kind: 'browser_source', settings: { url: 'http://localhost:3000/overlay' } } } } });
  const rep = await setup.inspect();
  assert.equal(byId(rep, 'main-camera').status, 'fix');
  await setup.apply({ camera: ATEM.itemValue });
  assert.deepEqual(mainObs.items('Main'), ['Camera', 'Scoreboard']);
});

test('Desktop Audio: offered muted; a "leave it on" answer is remembered', async () => {
  const desktop = { special: { desktop1: 'Desktop Audio' }, inputs: { 'Desktop Audio': { kind: 'wasapi_output_capture', settings: {} } } };
  const { mainObs, setup } = rig({ main: { scenes: { Main: ['Camera'] }, ...desktop, inputs: { ...desktop.inputs, Camera: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } } } } });
  const item = byId(await setup.inspect(), 'main-desktop-audio');
  assert.equal(item.status, 'fix');
  assert.equal(item.choices[0].value, 'mute');
  await setup.apply({});
  assert.ok(mainObs.st.muted.has('Desktop Audio'), 'muted');
  assert.equal(byId(await setup.inspect(), 'main-desktop-audio').status, 'ok');

  mainObs.st.muted.clear();
  await setup.apply({ desktopAudio: 'keep' });
  assert.ok(!mainObs.st.muted.has('Desktop Audio'), 'left on when asked');
  const kept = byId(await setup.inspect(), 'main-desktop-audio');
  assert.equal(kept.status, 'ok', 'not offered again');
  assert.match(kept.label, /on/);
});

test('both OBS on the same camera: flagged, and the clean feed is moved to a free device', async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } };
  const { replayObs, setup } = rig({
    main: { scenes: { Main: ['Video Capture Device'] }, inputs: { 'Video Capture Device': cam } },
    replay: { scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': structuredClone(cam) } },
  });
  const item = byId(await setup.inspect(), 'replay-camera');
  assert.equal(item.status, 'fix');
  assert.match(item.detail, /same device as the main OBS/);
  assert.equal(item.choices[0].value, MS2109.itemValue, 'offers the free device');
  assert.ok(item.choices[0].options.find(o => o.value === ATEM.itemValue).disabled);
  const r = await setup.apply({});
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  assert.equal(replayObs.st.inputs.get('Clean camera').settings.video_device_id, MS2109.itemValue, 'same source, other device');
  assert.equal(byId(await setup.inspect(), 'replay-camera').status, 'ok');
});

test('both OBS on the only camera there is: says so, and what to plug in', async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } };
  const { setup } = rig({
    main: { devices: { dshow_input: [ATEM] }, scenes: { Main: ['Video Capture Device'] }, inputs: { 'Video Capture Device': cam } },
    replay: { devices: { dshow_input: [ATEM] }, scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': structuredClone(cam) } },
  });
  const item = byId(await setup.inspect(), 'replay-camera');
  assert.equal(item.status, 'blocked');
  assert.match(item.detail, /Plug in the clean feed/);
});

test('one camera: the main OBS shares it with the Replay OBS through its Virtual Camera', async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } };
  const vcamFile = { scene: null }; // OBS's file: the Virtual Camera still sends the programme
  const { mainObs, replayObs, setup, dir } = rig({
    vcamFile,
    main: { devices: { dshow_input: [ATEM, VCAM] }, scenes: { Main: ['Video Capture Device'] }, inputs: { 'Video Capture Device': cam } },
    replay: { devices: { dshow_input: [ATEM, VCAM] }, scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': structuredClone(cam) } },
  });
  const before = await setup.inspect();
  assert.ok(!byId(before, 'main-camera').choices[0].options.some(o => o.value === VCAM.itemValue), "the main OBS can't use its own Virtual Camera");
  const item = byId(before, 'replay-camera');
  assert.equal(item.status, 'fix');
  assert.match(item.detail, /share it through its Virtual Camera/);
  assert.equal(item.choices[0].value, VCAM.itemValue, 'offers sharing');
  assert.equal(item.choices[0].options.find(o => o.value === VCAM.itemValue).label, 'Share the main OBS camera (OBS Virtual Camera)');

  const r = await setup.apply({});
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  assert.deepEqual(mainObs.items('Clean feed'), ['Video Capture Device'], 'a scene with just the camera');
  assert.equal(Object.values(mainObs.st.transforms)[0]?.boundsType, 'OBS_BOUNDS_SCALE_INNER', 'filling the picture');
  assert.equal(mainObs.st.vcamActive, true);
  assert.equal(mainObs.st.inputs.get('Video Capture Device').settings.video_device_id, ATEM.itemValue, 'the main OBS keeps the camera');
  assert.equal(replayObs.st.inputs.get('Clean camera').settings.video_device_id, VCAM.itemValue);
  assert.ok(mainObs.calls('SetInputSettings').some(c => c.data.inputName === 'Video Capture Device'), 'the main camera is reopened now the webcam is free');
  assert.equal(r.restartMainObs, true, 'OBS reads what its Virtual Camera sends when it starts');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'obs-setup.json'), 'utf8')).sharedCamera, true, 'remembered for start.bat');

  // until OBS is reopened with its Virtual Camera sending the scene: nothing to fix here, so no fix button that
  // comes straight back, just what to do (start.bat does it)
  const waiting = byId(await setup.inspect(), 'replay-camera');
  assert.equal(waiting.status, 'blocked');
  assert.equal(waiting.restartMainObs, true);
  assert.match(waiting.detail, /close OBS .*start\.bat/);
  vcamFile.scene = 'Clean feed';
  const after = byId(await setup.inspect(), 'replay-camera');
  assert.equal(after.status, 'ok', after.detail);
  assert.match(after.detail, /Shared from the main OBS camera/);

  // the test video (Settings) is in "Clean feed" too: still fine, and it stays there
  await mainObs.call('CreateInput', { sceneName: 'Clean feed', inputName: 'Test video', inputKind: 'ffmpeg_source', inputSettings: {} });
  assert.equal(byId(await setup.inspect(), 'replay-camera').status, 'ok', 'other things in "Clean feed" are fine');

  // OBS opened without its Virtual Camera: started again, without asking for the device again
  mainObs.st.vcamActive = false;
  const fix = byId(await setup.inspect(), 'replay-camera');
  assert.equal(fix.status, 'fix');
  assert.equal(fix.keepChoice, true, 'the device chosen before is kept: no question');
  const again = await setup.apply({});
  assert.ok(mainObs.items('Clean feed').includes('Test video'), 'the test video is left in "Clean feed"');
  assert.equal(again.failed, 0, JSON.stringify(again.results));
  assert.equal(mainObs.st.vcamActive, true);
  assert.equal(again.restartMainObs, false);
});

test('a new laptop with one camera: the clean feed is shared from the main OBS', async () => {
  const { mainObs, replayObs, setup } = rig({
    main: { devices: { dshow_input: [ATEM, VCAM], wasapi_input_capture: [MIC] } },
    replay: { devices: { dshow_input: [ATEM, VCAM] } },
  });
  const r = await setup.apply({ camera: ATEM.itemValue, sound: 'camera' });
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  assert.equal(mainObs.st.inputs.get('Camera').settings.video_device_id, ATEM.itemValue);
  assert.equal(replayObs.st.inputs.get('Clean camera').settings.video_device_id, VCAM.itemValue);
  assert.deepEqual(mainObs.items('Clean feed'), ['Camera']);
  assert.equal(r.restartMainObs, false, "not checked when OBS's files can't be read");
});

test("one camera, and the Virtual Camera only listed while it's running: it's started and offered", async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } };
  let main = null;
  const r = rig({
    main: { devices: { dshow_input: [ATEM] }, scenes: { Main: ['Video Capture Device'] }, inputs: { 'Video Capture Device': cam } },
    replay: {
      devices: { dshow_input: [ATEM] }, scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': structuredClone(cam) },
      vcamDevices: { kind: 'dshow_input', list: [VCAM], when: () => main.st.vcamActive },
    },
  });
  main = r.mainObs;
  const item = byId(await r.setup.inspect(), 'replay-camera');
  assert.equal(item.status, 'fix', item.detail);
  assert.equal(item.choices[0].value, VCAM.itemValue);
  assert.equal(main.st.vcamActive, true, 'left running: sharing needs it');
  const done = await r.setup.apply({});
  assert.equal(done.failed, 0, JSON.stringify(done.results));
  assert.equal(r.replayObs.st.inputs.get('Clean camera').settings.video_device_id, VCAM.itemValue);
});

test('one camera and no Virtual Camera at all: still says to plug in the clean feed, and stops what it started', async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } };
  const r = rig({
    main: { devices: { dshow_input: [ATEM] }, scenes: { Main: ['Video Capture Device'] }, inputs: { 'Video Capture Device': cam } },
    replay: { devices: { dshow_input: [ATEM] }, scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': structuredClone(cam) } },
  });
  assert.equal(byId(await r.setup.inspect(), 'replay-camera').status, 'blocked');
  assert.equal(r.mainObs.st.vcamActive, false);
});

test('sizes: anything not filling the picture is flagged on either OBS and sized to fit', async () => {
  const cam = { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue }, size: [1280, 720] };
  const clean = { kind: 'dshow_input', settings: { video_device_id: MS2109.itemValue }, size: [1920, 1080] };
  const { mainObs, replayObs, setup } = rig({
    main: { scenes: { Main: ['Camera'] }, inputs: { Camera: cam } },
    replay: { scenes: { Scene: ['Clean camera'] }, inputs: { 'Clean camera': clean } },
  });
  // the clean camera was sized for a smaller device: twice too big now
  replayObs.st.transforms[replayObs.st.scenes.get('Scene')[0].sceneItemId] = { scaleX: 2, scaleY: 2 };
  const before = await setup.inspect();
  assert.equal(byId(before, 'main-scaling').status, 'fix', 'a 1280×720 camera at its own size only fills part of it');
  assert.match(byId(before, 'main-scaling').detail, /"Camera" in "Main"/);
  assert.equal(byId(before, 'replay-scaling').status, 'fix');
  const r = await setup.apply({});
  assert.equal(r.failed, 0, JSON.stringify(r.results));
  const after = await setup.inspect();
  assert.equal(byId(after, 'main-scaling').status, 'ok');
  assert.equal(byId(after, 'replay-scaling').status, 'ok');
  const t = Object.values(mainObs.st.transforms).find(x => x.boundsType);
  assert.deepEqual([t.boundsWidth, t.boundsHeight, t.positionX, t.positionY], [1920, 1080, 0, 0]);
});

test("sizes: a camera that isn't open yet (no size) isn't flagged", async () => {
  const { setup } = rig({ main: { scenes: { Main: ['Camera'] }, inputs: { Camera: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } } } } });
  assert.equal(byId(await setup.inspect(), 'main-scaling').status, 'ok');
});

test('the live scene was deleted but its camera lives on in "Clean feed": the camera is reused, not made twice', async () => {
  const { mainObs, setup } = rig({
    main: {
      scenes: { Scene: [], 'Clean feed': ['Camera'] }, program: 'Scene',
      inputs: { Camera: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } } },
    },
  });
  const before = await setup.inspect();
  assert.equal(byId(before, 'main-live').status, 'fix', '"Clean feed" is not taken for the live scene');
  const r = await setup.apply({ camera: MS2109.itemValue, sound: 'camera', cleanCamera: VCAM.itemValue });
  assert.equal(r.results.find(x => x.id === 'main-live')?.ok, true, JSON.stringify(r.results));
  assert.deepEqual(mainObs.items('Main').slice(0, 1), ['Camera']);
  assert.deepEqual(mainObs.items('Clean feed'), ['Camera']);
  assert.equal(mainObs.st.inputs.get('Camera').settings.video_device_id, MS2109.itemValue, 'set to the camera picked');

  // a run that stopped half way before (an empty "Main" made): the camera is added to it the same way
  const { mainObs: m2, setup: s2 } = rig({
    main: {
      scenes: { Main: [], 'Clean feed': ['Camera'] }, program: 'Main',
      inputs: { Camera: { kind: 'dshow_input', settings: { video_device_id: ATEM.itemValue } } },
    },
  });
  await s2.inspect();
  const r2 = await s2.apply({ camera: ATEM.itemValue, cleanCamera: VCAM.itemValue });
  assert.equal(r2.results.find(x => x.id === 'main-camera')?.ok, true, JSON.stringify(r2.results));
  assert.deepEqual(m2.items('Main').slice(0, 1), ['Camera']);
});
