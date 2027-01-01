import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { Adverts, nextIndex, ADVERT_SCENE, ADVERT_PLAYER } from '../server/adverts.js';

/** A stand-in main OBS: Main (camera + graphics), Mic/Aux on, Desktop Audio already muted, and a media player. */
function rig() {
  const ws = new EventEmitter();
  const scenes = { Main: ['Camera', 'Match Graphics'] };
  const muted = { 'Mic/Aux': false, 'Desktop Audio': true };
  const log = [];
  let program = 'Main';
  let transition = 'Fade';
  const inputs = { 'Match Graphics': { url: 'http://localhost:3000/overlay/' } };
  const obs = Object.assign(new EventEmitter(), {
    obs: ws, status: { connected: true }, config: { mainScene: 'Main' }, log, muted, scenes, inputs,
    async call(type, d = {}) {
      log.push([type, d]);
      switch (type) {
        case 'GetSceneList': return { scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
        case 'CreateScene': scenes[d.sceneName] = []; return {};
        case 'GetInputSettings': if (!inputs[d.inputName]) throw new Error('No source'); return { inputSettings: inputs[d.inputName] };
        case 'CreateInput': inputs[d.inputName] = d.inputSettings; scenes[d.sceneName].push(d.inputName); return { sceneItemId: scenes[d.sceneName].length };
        case 'GetSceneItemId': { const i = scenes[d.sceneName].indexOf(d.sourceName); if (i < 0) throw new Error('none'); return { sceneItemId: i + 1 }; }
        case 'CreateSceneItem': scenes[d.sceneName].push(d.sourceName); return { sceneItemId: scenes[d.sceneName].length };
        case 'GetSceneItemList': return { sceneItems: scenes[d.sceneName].map((sourceName, i) => ({ sourceName, sceneItemId: i + 1, sceneItemIndex: i })) };
        case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
        case 'GetInputList': return { inputs: Object.keys(inputs).map(inputName => ({ inputName })) };
        case 'GetCurrentProgramScene': return { currentProgramSceneName: program };
        case 'SetCurrentProgramScene': program = d.sceneName; return {};
        case 'GetCurrentSceneTransition': return { transitionName: transition };
        case 'SetCurrentSceneTransition': transition = d.transitionName; return {};
        case 'GetSpecialInputs': return { desktop1: 'Desktop Audio', mic1: 'Mic/Aux', mic2: null };
        case 'GetInputMute': return { inputMuted: muted[d.inputName] };
        case 'SetInputMute': if (d.inputName in muted) muted[d.inputName] = d.inputMuted; return {};
        case 'GetMediaInputStatus': return { mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaDuration: 4000, mediaCursor: 0 };
        case 'SetInputSettings': if (inputs[d.inputName]) Object.assign(inputs[d.inputName], d.inputSettings); return {};
        case 'GetSourceScreenshot': return { imageData: `data:image/jpg;base64,${Buffer.from('jpeg').toString('base64')}` };
        default: return {};
      }
    },
  });
  Object.defineProperty(obs, 'program', { get: () => program }); // (Object.assign would copy a getter's value)
  return obs;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'adverts-'));
const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)); }
};
const ended = obs => setTimeout(() => obs.obs.emit('MediaInputPlaybackEnded', { inputName: ADVERT_PLAYER }), 600);
const loaded = obs => obs.log.filter(([t, d]) => t === 'SetInputSettings' && d.inputName === ADVERT_PLAYER).map(([, d]) => path.basename(d.inputSettings.local_file));

async function withAds(names, o = {}) {
  const obs = rig();
  const ads = new Adverts({ obs, dir: tmp(), thumbDelayMs: 100, ...o });
  for (const n of names) await ads.upload(Readable.from([Buffer.from(`video ${n}`)]), `${n}.mp4`, 10, 30000);
  ads.options({ swipe: false });
  return { obs, ads };
}

test('the next advert skips unticked ones, and wraps round only when looping', () => {
  const list = [{ on: true }, { on: false }, { on: true }];
  assert.equal(nextIndex(list, -1, false), 0);
  assert.equal(nextIndex(list, 0, false), 2);
  assert.equal(nextIndex(list, 2, false), -1);
  assert.equal(nextIndex(list, 2, true), 0);
  assert.equal(nextIndex([{ on: false }], -1, true), -1);
});

test('uploads are named from the file, can be renamed, reordered, unticked and removed', async () => {
  const { obs, ads } = await withAds(['Ross_Motors', 'acme-bakery']);
  const [a, b] = ads.settings.list;
  assert.deepEqual([a.name, b.name], ['Ross Motors', 'acme bakery']);
  assert.equal(a.durationMs, 30000);
  await assert.rejects(ads.upload(Readable.from([Buffer.from('x')]), 'notes.txt', 1), /video file/);
  ads.update(b.id, { name: 'Acme Bakery', on: false });
  ads.order([b.id, a.id]);
  assert.deepEqual(ads.status().list.map(x => [x.name, x.on, x.file]), [['Acme Bakery', false, 'acme-bakery.mp4'], ['Ross Motors', true, 'Ross_Motors.mp4']]);
  // the Advert Player last played this one: deleting it makes the player let go, so OBS won't ask about a missing file
  obs.inputs[ADVERT_PLAYER] = { local_file: ads.path(b).replace(/\\/g, '/') };
  await ads.remove(b.id);
  assert.equal(obs.inputs[ADVERT_PLAYER].local_file, '');
  assert.equal(ads.settings.list.length, 1);
  assert.ok(!fs.existsSync(path.join(ads.dir, b.file)), 'the video is deleted');
  // kept on disk: a new start reads the list back
  assert.deepEqual(new Adverts({ obs: rig(), dir: ads.dir }).settings.list.map(x => x.name), ['Ross Motors']);
});

test('once through: plays the ticked adverts in order in their own scene, quiet mics, then back to where it was', async () => {
  const { obs, ads } = await withAds(['one', 'two', 'three']);
  ads.update(ads.settings.list[1].id, { on: false });
  const files = ads.settings.list.map(a => a.file);
  ads.play();
  await until(() => ads.playing?.index === 1);
  assert.equal(obs.program, ADVERT_SCENE);
  assert.ok(obs.scenes[ADVERT_SCENE].includes(ADVERT_PLAYER) && obs.scenes[ADVERT_SCENE].at(-1) === 'Match Graphics', 'player, with the graphics on top');
  assert.equal(obs.muted['Mic/Aux'], true, 'live mic silenced');
  assert.equal(ads.status().onAir, true);
  assert.equal(ads.playing.total, 2);
  ended(obs);
  await until(() => ads.playing?.index === 2);
  ended(obs);
  await until(() => !ads.session);
  assert.deepEqual(loaded(obs), [files[0], files[2]]);
  assert.equal(obs.program, 'Main');
  assert.equal(obs.muted['Mic/Aux'], false, 'mic back on');
  assert.equal(obs.muted['Desktop Audio'], true, 'Desktop Audio was muted before, so it stays muted');
  assert.equal(ads.status().onAir, false);
  assert.ok(ads.settings.list[0].thumb, 'a picture taken from OBS for a video without one');
});

test('loop until stopped goes round again; Skip moves on; Stop goes back at once', async () => {
  const { obs, ads } = await withAds(['one', 'two']);
  ads.options({ loop: true });
  ads.play();
  await until(() => ads.playing?.index === 1);
  ads.skip();
  await until(() => ads.playing?.index === 2);
  ended(obs);
  await until(() => loaded(obs).length === 3);
  assert.equal(ads.playing.index, 1, 'back to the first');
  assert.throws(() => ads.play(), /already playing/);
  ads.stop();
  await until(() => !ads.session);
  assert.equal(obs.program, 'Main');
  assert.equal(loaded(obs).length, 3);
});

test('no adverts while a replay is on air; the reason is given', async () => {
  let replay = { status: { playing: { index: 0 } } };
  const { ads } = await withAds(['one'], { replays: () => replay });
  assert.throws(() => ads.play(), /replay is on air/);
  replay = null;
  ads.update(ads.settings.list[0].id, { on: false });
  assert.throws(() => ads.play(), /unticked/);
});

test('mics muted for adverts are put back on the next connect if the app stopped mid-way', async () => {
  const obs = rig();
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ muted: ['Mic/Aux'] }));
  obs.muted['Mic/Aux'] = true;
  const ads = new Adverts({ obs, dir });
  obs.emit('connected');
  await until(() => !ads.settings.muted.length);
  assert.equal(obs.muted['Mic/Aux'], false);
});

test('a camera tapped while the adverts play stops them and comes back on that camera, in the live scene', async () => {
  const cuts = [];
  const cameras = { cut: async (name, o) => { cuts.push([name, o?.how]); } };
  const { obs, ads } = await withAds(['one', 'two'], { cameras });
  ads.options({ loop: true });
  assert.equal(ads.stopTo('Camera 2'), false, 'not playing: nothing to stop');
  ads.play();
  await until(() => ads.playing?.index === 1);
  assert.equal(ads.stopTo('Camera 2'), true);
  await until(() => !ads.session);
  assert.deepEqual(cuts, [['Camera 2', 'cut']], 'switched behind the adverts, so a plain cut');
  assert.equal(obs.program, 'Main');
});
