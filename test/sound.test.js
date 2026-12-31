import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Sound, soundWarnings, percentToDb, ALWAYS_SCENE, DIP_FILTER } from '../server/sound.js';

/** A stand-in main OBS: a live scene with two cameras, a mic and the graphics, plus Desktop Audio and the replay player. */
function rig() {
  const inputs = {
    Camera: { kind: 'dshow_input', db: 0, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: true },
    Pi: { kind: 'srt_link_camera', db: -6, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: false },
    'Pitch mic': { kind: 'wasapi_input_capture', db: -3, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: true },
    'Match Graphics': { kind: 'browser_source', db: 0, muted: false, active: true },
    'Desktop Audio': { kind: 'wasapi_output_capture', db: 0, muted: true, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: false },
    'Replay Player': { kind: 'ffmpeg_source', db: -6, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: false },
    'Old clip': { kind: 'ffmpeg_source', db: 0, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: false },
  };
  const scenes = { Main: ['Camera', 'Pi', 'Pitch mic', 'Match Graphics'], REPLAY: ['Replay Player'] };
  const filters = {};
  let nextId = 100;
  const items = {};
  const itemsOf = sc => (items[sc] ||= scenes[sc].map((n, i) => ({ sceneItemId: nextId++, sourceName: n, sceneItemIndex: i, sceneItemEnabled: true })));
  const log = [];
  const ws = new EventEmitter();
  const obs = Object.assign(new EventEmitter(), {
    obs: ws, status: { connected: true }, config: { mainScene: 'Main' }, log, inputs, filters, items, scenes,
    async call(type, d = {}) {
      log.push([type, d]);
      const inp = inputs[d.inputName || d.sourceName];
      switch (type) {
        case 'GetInputList': return { inputs: Object.entries(inputs).map(([inputName, v]) => ({ inputName, inputKind: v.kind })) };
        case 'GetSpecialInputs': return { desktop1: 'Desktop Audio', mic1: null };
        case 'GetSceneList': return { scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
        case 'GetSceneItemList': if (!scenes[d.sceneName]) throw new Error('no scene'); return { sceneItems: itemsOf(d.sceneName) };
        case 'CreateScene': scenes[d.sceneName] = []; items[d.sceneName] = []; return {};
        case 'RemoveScene': delete scenes[d.sceneName]; delete items[d.sceneName]; for (const k of Object.keys(items)) items[k] = items[k].filter(it => it.sourceName !== d.sceneName); return {};
        case 'CreateSceneItem': { const it = { sceneItemId: nextId++, sourceName: d.sourceName, sceneItemIndex: itemsOf(d.sceneName).length, sceneItemEnabled: d.sceneItemEnabled !== false }; items[d.sceneName].push(it); return { sceneItemId: it.sceneItemId }; }
        case 'RemoveSceneItem': items[d.sceneName] = itemsOf(d.sceneName).filter(it => it.sceneItemId !== d.sceneItemId); return {};
        case 'GetSceneItemId': { const it = itemsOf(d.sceneName).find(x => x.sourceName === d.sourceName); if (!it) throw new Error('none'); return { sceneItemId: it.sceneItemId }; }
        case 'SetSceneItemTransform': { const it = itemsOf(d.sceneName).find(x => x.sceneItemId === d.sceneItemId); it.transform = d.sceneItemTransform; return {}; }
        case 'SetSceneItemEnabled': { const it = itemsOf(d.sceneName).find(x => x.sceneItemId === d.sceneItemId); it.sceneItemEnabled = d.sceneItemEnabled; return {}; }
        case 'SetSceneItemIndex': case 'SetSceneItemLocked': return {};
        case 'GetInputVolume': if (!inp || inp.kind === 'browser_source') throw new Error('no audio'); return { inputVolumeDb: inp.db, inputVolumeMul: 10 ** (inp.db / 20) };
        case 'GetInputMute': return { inputMuted: inp.muted };
        case 'GetInputAudioMonitorType': return { monitorType: inp.monitor };
        case 'GetInputAudioSyncOffset': return { inputAudioSyncOffset: inp.sync };
        case 'GetSourceActive': return { videoActive: inp.active, videoShowing: inp.active };
        case 'SetInputVolume': inp.db = d.inputVolumeDb; return {};
        case 'SetInputMute': inp.muted = d.inputMuted; return {};
        case 'SetInputAudioMonitorType': inp.monitor = d.monitorType; return {};
        case 'SetInputAudioSyncOffset': inp.sync = d.inputAudioSyncOffset; return {};
        case 'SetSourceFilterSettings': if (!filters[`${d.sourceName}/${d.filterName}`]) throw new Error('no filter'); filters[`${d.sourceName}/${d.filterName}`].settings = d.filterSettings; return {};
        case 'CreateSourceFilter': filters[`${d.sourceName}/${d.filterName}`] = { kind: d.filterKind, settings: d.filterSettings, enabled: true }; return {};
        case 'SetSourceFilterEnabled': if (!filters[`${d.sourceName}/${d.filterName}`]) throw new Error('no filter'); filters[`${d.sourceName}/${d.filterName}`].enabled = d.filterEnabled; return {};
        default: return {};
      }
    },
  });
  const cameras = Object.assign(new EventEmitter(), {
    list: [{ name: 'Camera', label: 'Camera', on: true, delaySec: null }, { name: 'Pi', label: 'SRT Link', on: false, delaySec: 1 }],
  });
  let playing = null;
  const replays = { settings: { names: { player: 'Replay Player' } }, get status() { return { playing }; } };
  const sound = new Sound({ obs, cameras, replays: () => replays, file: null });
  return { obs, sound, cameras, setPlaying: p => { playing = p; } };
}

test('sound: the sources with sound in the live scene, cameras first in their order, then mics, Desktop Audio, replays', async () => {
  const { sound } = rig();
  await sound.refresh();
  const s = sound.status().sources;
  assert.deepEqual(s.map(x => x.name), ['Camera', 'Pi', 'Pitch mic', 'Desktop Audio', 'Replay Player'], 'no graphics, no unused clip');
  const cam = s[0], pi = s[1], dt = s[3];
  assert.equal(cam.number, 1); assert.equal(cam.onAir, true); assert.equal(cam.heard, true); assert.equal(cam.mode, 'picture');
  assert.equal(pi.heard, false, 'a hidden camera is not heard'); assert.equal(pi.delaySec, 1);
  assert.equal(dt.special, true); assert.equal(dt.heard, false, 'muted'); assert.equal(dt.label, 'OBS Settings › Audio');
  assert.equal(s[4].replay, true);
});

test('sound: the advert player is listed last (it lives in the Adverts scene), and never counts as live sound', async () => {
  const { obs, sound } = rig();
  obs.inputs['Advert Player'] = { kind: 'ffmpeg_source', db: -2, muted: false, monitor: 'OBS_MONITORING_TYPE_NONE', sync: 0, active: false };
  await sound.refresh();
  const s = sound.status().sources;
  assert.equal(s.at(-1).name, 'Advert Player');
  assert.equal(s.at(-1).advert, true);
  assert.match(s.at(-1).label, /Adverts/);
});

test('sound: volume, mute, headphones and delay go to OBS', async () => {
  const { obs, sound } = rig();
  await sound.refresh();
  await sound.command({ op: 'volume', name: 'Pitch mic', db: -12.5 });
  await sound.command({ op: 'mute', name: 'Camera', on: true });
  await sound.command({ op: 'monitor', name: 'Pi', on: true });
  await sound.command({ op: 'sync', name: 'Pitch mic', ms: 1000 });
  assert.equal(obs.inputs['Pitch mic'].db, -12.5);
  assert.equal(obs.inputs.Camera.muted, true);
  assert.equal(obs.inputs.Pi.monitor, 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT');
  assert.equal(obs.inputs['Pitch mic'].sync, 1000);
  assert.equal(sound.status().sources.find(x => x.name === 'Camera').muted, true, 'read back');
  await assert.rejects(sound.command({ op: 'mute', name: 'Nope', on: true }), /isn't a sound source/);
});

test('sound: Always on puts the camera in its own scene, far outside the live picture; With picture takes it out', async () => {
  const { obs, sound } = rig();
  await sound.refresh();
  await sound.command({ op: 'mode', name: 'Pi', mode: 'always' });
  assert.deepEqual(obs.items[ALWAYS_SCENE].map(it => it.sourceName), ['Pi']);
  const holder = obs.items.Main.find(it => it.sourceName === ALWAYS_SCENE);
  assert.ok(holder, 'the Always-on scene is in the live scene');
  assert.ok(holder.transform.positionX <= -10000, 'outside the picture');
  assert.equal(holder.sceneItemEnabled, true, 'shown (so OBS plays it)');
  assert.equal(sound.status().sources.find(x => x.name === 'Pi').mode, 'always');
  assert.deepEqual(obs.items.Main.filter(it => it.sourceName === 'Pi').length, 1, 'the camera itself is untouched');
  await sound.command({ op: 'mode', name: 'Pi', mode: 'picture' });
  assert.equal(obs.scenes[ALWAYS_SCENE], undefined, 'nothing Always on: the scene goes');
  assert.ok(!obs.items.Main.some(it => it.sourceName === ALWAYS_SCENE));
  // Off mutes it; back to With picture unmutes it
  await sound.command({ op: 'mode', name: 'Camera', mode: 'off' });
  assert.equal(obs.inputs.Camera.muted, true);
  await sound.command({ op: 'mode', name: 'Camera', mode: 'picture' });
  assert.equal(obs.inputs.Camera.muted, false);
  await assert.rejects(sound.command({ op: 'mode', name: 'Pitch mic', mode: 'always' }), /Only cameras/);
});

test('sound: the live sound goes down while a replay plays (when turned on), and back up after', async () => {
  const { obs, sound, setPlaying } = rig();
  await sound.refresh();
  await sound.replayPlaying(true);
  assert.equal(obs.filters[`Camera/${DIP_FILTER}`], undefined, 'off by default: nothing changes');
  await sound.command({ op: 'settings', duck: { on: true, level: 30 } });
  setPlaying({ index: 0 });
  await sound.replayPlaying(true);
  const f = obs.filters[`Pitch mic/${DIP_FILTER}`];
  assert.equal(f.kind, 'gain_filter'); assert.equal(f.enabled, true); assert.equal(f.settings.db, percentToDb(30));
  assert.equal(obs.filters[`Replay Player/${DIP_FILTER}`], undefined, 'the replay itself is not lowered');
  await sound.command({ op: 'settings', duck: { level: 10 } });
  assert.equal(obs.filters[`Pitch mic/${DIP_FILTER}`].settings.db, percentToDb(10), 'a new level applies straight away');
  setPlaying(null);
  await sound.replayPlaying(false);
  assert.equal(obs.filters[`Pitch mic/${DIP_FILTER}`].enabled, false, 'back up after');
  // a dip left on when the app stopped is turned off when OBS connects again
  obs.filters[`Camera/${DIP_FILTER}`] = { enabled: true };
  await sound.undipAll();
  assert.equal(obs.filters[`Camera/${DIP_FILTER}`].enabled, false);
});

test('sound: meters, clipping and silence warnings', () => {
  const now = 100000;
  const sources = [{ name: 'Mic', muted: false }, { name: 'Replay Player', muted: false, replay: true }];
  const base = { live: true, liveSince: now - 60000, now, sources, clips: new Map(), settings: { warnings: { silence: true, clipping: true, muted: true } } };
  assert.deepEqual(soundWarnings({ ...base, lastLoud: now - 2000 }), [], 'sound going out: no warning');
  assert.match(soundWarnings({ ...base, lastLoud: now - 12000 })[0].text, /No sound going out for 12 seconds/);
  assert.deepEqual(soundWarnings({ ...base, live: false, lastLoud: 0 }), [], 'not live: no silence warning');
  assert.equal(soundWarnings({ ...base, lastLoud: now, sources: [{ name: 'Mic', muted: true }] })[0].id, 'muted');
  const clips = new Map([['Mic', [now - 5000, now - 3000, now - 1000]]]);
  const c = soundWarnings({ ...base, lastLoud: now, clips });
  assert.equal(c[0].id, 'clip'); assert.equal(c[0].count, 3); assert.match(c[0].text, /Mic is clipping/);
  assert.deepEqual(soundWarnings({ ...base, lastLoud: now, clips, settings: { warnings: { clipping: false } } }), [], 'turned off');
  assert.deepEqual(soundWarnings({ ...base, lastLoud: now, clips: new Map([['Mic', [now - 30000]]]) }), [], 'an old clip is forgotten');
});

test('sound: OBS meter levels become dB for the dock, and a 0 dB peak counts as a clip', async () => {
  const { sound } = rig();
  await sound.refresh();
  let sent = null;
  sound.on('meters', l => { sent = l; });
  sound.onMeters([{ inputName: 'Pitch mic', inputLevelsMul: [[0.1, 1, 1], [0.05, 0.5, 0.5]] }, { inputName: 'Camera', inputLevelsMul: [[0.01, 0.1, 0.1]] }]);
  await new Promise(r => setTimeout(r, 150));
  assert.deepEqual(sent['Pitch mic'], [0, -20]);
  assert.deepEqual(sent.Camera, [-20, -40]);
  assert.equal(sound.clips.get('Pitch mic').length, 1);
  assert.ok(sound.lastLoud > 0, 'heard sound counts as sound going out');
});

test('sound: Always on, except while chosen cameras are on air (hidden in the Always-on scene then)', async () => {
  const { obs, sound, cameras } = rig();
  await sound.refresh();
  await sound.command({ op: 'mode', name: 'Pi', mode: 'always' });
  await sound.command({ op: 'except', name: 'Pi', cameras: ['Camera', 'Pi', 'Nope'] });
  assert.deepEqual(sound.status().settings.except.Pi, ['Camera'], 'only other cameras that exist');
  const item = () => obs.items[ALWAYS_SCENE].find(it => it.sourceName === 'Pi');
  assert.equal(item().sceneItemEnabled, false, 'camera 1 is on air: Pi is silent');
  cameras.list = cameras.list.map(c => ({ ...c, on: false }));
  await sound.refresh();
  assert.equal(item().sceneItemEnabled, true, 'camera 1 off air: Pi is heard again');
  await sound.command({ op: 'except', name: 'Pi', cameras: [] });
  assert.equal(sound.status().settings.except.Pi, undefined);
  await assert.rejects(sound.command({ op: 'except', name: 'Pitch mic', cameras: ['Camera'] }), /Only cameras/);
});
