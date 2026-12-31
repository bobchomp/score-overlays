// Test video: for testing on a PC with no camera. A video uploaded in the dock (Settings) is looped by the main OBS
// as a Media Source called "Test video" (or a picture, shown as an Image source of the same name). Switched on in Settings, it's a camera in the live scene (just above the
// other cameras, so always under the graphics; listed in the dock's Cameras card) and goes on air; it's also in
// the "Clean feed" scene, and on top of the Replay OBS's camera (the same file: both OBS are on this PC), so
// replays use it whichever camera the Replay OBS records. Switched off, the first other camera goes back on air and it's
// taken out of OBS. With or without its sound.
// The file and the settings live in data/, so they stay on this PC. OBS must be on this PC too (it reads the file).
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { SHARED_SCENE } from './obs-setup.js';
import { CAMERA_KINDS, TEST_NAME } from './cameras.js';

export { TEST_NAME };

export const MAX_BYTES = 2 * 1024 ** 3; // 2 GB
const VIDEO_EXT = /^\.(mp4|m4v|mov|mkv|webm|avi|ts|mts|m2ts|flv|wmv|mpg|mpeg)$/i;
const IMAGE_EXT = /^\.(png|jpe?g|gif|bmp|webp|tga)$/i;
/** 'image' for a picture, else 'video'. */
export const fileKind = name => (IMAGE_EXT.test(path.extname(String(name || ''))) ? 'image' : 'video');

/**
 * Where to put the test video in a scene's items: just above the other cameras (so it's never over the graphics,
 * whatever they're called), or at the bottom when there are none. null: already there.
 */
export function testVideoIndex(items) {
  const test = items.find(it => it.sourceName === TEST_NAME);
  if (!test) return null;
  const cams = items.filter(it => it !== test && !it.isGroup && CAMERA_KINDS.has(it.inputKind));
  let want = 0;
  if (cams.length) {
    const top = Math.max(...cams.map(c => c.sceneItemIndex));
    want = test.sceneItemIndex > top ? top + 1 : top; // indexes shift down by one when it moves up past them
  }
  return want === test.sceneItemIndex ? null : want;
}

export class TestVideo extends EventEmitter {
  /** @param {{obs: import('./obs.js').ObsLink, cameras?: import('./cameras.js').Cameras, dir?: string}} o */
  constructor({ obs, cameras = null, getReplayObs = () => null, dir = path.join(DATA_DIR, 'test-video') }) {
    super();
    this.obs = obs;
    this.cameras = cameras; // to switch to it (and back) like any camera
    this.getReplayObs = getReplayObs; // the Replay OBS records its own camera: the test video goes on top of it there too
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.settings = { video: null, on: false, sound: false, ...readJson(this.file, {}) };
    if (this.settings.video && !fs.existsSync(this.settings.video.path)) this.settings.video = null;
    this.error = null;
    obs.on('connected', () => this.apply().catch(() => {}));
  }

  /** The Replay OBS (once replays have started): put the test video there whenever it connects. */
  watchReplay(link) {
    link?.on?.('connected', () => this.apply().catch(() => {}));
  }

  get scene() { return this.obs.config.mainScene || 'Main'; }

  status() {
    const v = this.settings.video;
    return { video: v ? { name: v.name, size: v.size, kind: fileKind(v.path) } : null, on: this.settings.on, sound: this.settings.sound, error: this.error };
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file, this.settings);
    this.emit('change', this.status());
  }

  /** A new video, streamed to disk (videos can be big). Replaces the old one. */
  async upload(stream, name, length) {
    const ext = path.extname(String(name || '')).toLowerCase();
    if (!VIDEO_EXT.test(ext) && !IMAGE_EXT.test(ext)) throw new Error('That doesn\'t look like a video or a picture (try an .mp4, .png or .jpg).');
    if (length > MAX_BYTES) throw new Error('That video is over 2 GB. Pick a shorter one.');
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, `upload${ext}.part`);
    let size = 0;
    stream.on('data', chunk => { size += chunk.length; if (size > MAX_BYTES) stream.destroy(new Error('That video is over 2 GB. Pick a shorter one.')); });
    try {
      await pipeline(stream, fs.createWriteStream(tmp));
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
    if (!size) { fs.rmSync(tmp, { force: true }); throw new Error('The upload was empty.'); }
    // a new file name each time, so OBS notices it changed
    const dest = path.join(this.dir, `test-${Date.now()}${ext}`);
    fs.renameSync(tmp, dest);
    const old = this.settings.video?.path;
    this.settings.video = { name: path.basename(String(name)).slice(0, 120), size, path: dest };
    this.save();
    await this.apply();
    if (old && old !== dest) fs.rmSync(old, { force: true });
  }

  async set({ on, sound }) {
    const was = this.settings.on;
    if (on !== undefined) {
      if (on && !this.settings.video) throw new Error('Choose a video or a picture first.');
      this.settings.on = !!on;
    }
    if (sound !== undefined) this.settings.sound = !!sound;
    this.save();
    if (was && !this.settings.on) return this.takeOff();
    await this.apply({ goLive: !was && this.settings.on });
  }

  /** Switched off: put another camera on air if the test video was, then take it out of OBS. */
  async takeOff() {
    if (!this.obs.status.connected) return;
    try {
      const items = (await this.obs.call('GetSceneItemList', { sceneName: this.scene })).sceneItems || [];
      const me = items.find(it => it.sourceName === TEST_NAME);
      const others = items.filter(it => !it.isGroup && CAMERA_KINDS.has(it.inputKind));
      if (me?.sceneItemEnabled && others.length && !others.some(o => o.sceneItemEnabled)) {
        // camera 1, which the test video stood in for (else the first in the dock's order, else the bottom one)
        const order = [this.cameras?.replaced, ...(this.cameras?.list?.map(c => c.name) || [])].filter(n => n && n !== TEST_NAME);
        const back = others.find(o => o.sourceName === order[0]) || others.sort((x, y) => x.sceneItemIndex - y.sceneItemIndex)[0];
        await this.obs.call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: back.sceneItemId, sceneItemEnabled: true });
      }
    } catch {}
    try { await this.obs.call('RemoveInput', { inputName: TEST_NAME }); } catch {}
    const ro = this.replayLink();
    if (ro) { try { await ro.call('RemoveInput', { inputName: TEST_NAME }); } catch {} }
    this.setError(null);
    this.cameras?.poll();
  }

  async remove() {
    const old = this.settings.video?.path;
    this.settings = { ...this.settings, video: null, on: false };
    this.save();
    await this.takeOff();
    if (old) fs.rmSync(old, { force: true });
  }

  /** Make OBS match the settings. Errors are kept for the dock to show (and thrown). */
  async apply({ goLive = false } = {}) {
    try {
      const fresh = await this.applyToObs(goLive);
      let replayFresh = false;
      try { replayFresh = await this.applyToReplay(); } catch (err) {
        throw new Error(`The test video couldn't go into the Replay OBS (replays will show its camera): ${err.message}`);
      }
      // just made in either OBS: start both from the beginning, so a replay shows what was on air
      if ((fresh || replayFresh) && this.settings.on && fileKind(this.settings.video?.path) === 'video') {
        for (const link of [this.obs, this.replayLink()]) {
          if (link?.status?.connected) await link.call('TriggerMediaInputAction', { inputName: TEST_NAME, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' }).catch(() => {});
        }
      }
      this.setError(null);
    } catch (err) {
      this.setError(err.message);
      throw err;
    }
  }

  replayLink() {
    const ro = this.getReplayObs?.();
    return ro?.status?.connected ? ro : null;
  }

  /**
   * The Replay OBS: the same file on top of everything in the scene it records, filling the picture, so its clips
   * show the test video. Returns true if it was just made there.
   */
  async applyToReplay() {
    const ro = this.replayLink();
    if (!ro) return false;
    const { video, on, sound } = this.settings;
    if (!video || !on) { await ro.call('RemoveInput', { inputName: TEST_NAME }).catch(() => {}); return false; }
    const image = fileKind(video.path) === 'image';
    const inputKind = image ? 'image_source' : 'ffmpeg_source';
    const settings = image ? { file: video.path, unload: false }
      : { is_local_file: true, local_file: video.path, looping: true, restart_on_activate: false, close_when_inactive: false };
    const p = await ro.call('GetCurrentProgramScene');
    const sceneName = p.currentProgramSceneName || p.sceneName;
    const had = await ro.call('GetInputSettings', { inputName: TEST_NAME }).catch(() => null);
    if (had && had.inputKind && had.inputKind !== inputKind) await ro.call('RemoveInput', { inputName: TEST_NAME });
    const exists = !!had && !(had.inputKind && had.inputKind !== inputKind);
    if (exists) await ro.call('SetInputSettings', { inputName: TEST_NAME, inputSettings: settings, overlay: true });
    else await ro.call('CreateInput', { sceneName, inputName: TEST_NAME, inputKind, inputSettings: settings, sceneItemEnabled: true });
    let id = await ro.call('GetSceneItemId', { sceneName, sourceName: TEST_NAME }).then(r => r.sceneItemId, () => null);
    const added = id == null;
    if (added) id = (await ro.call('CreateSceneItem', { sceneName, sourceName: TEST_NAME, sceneItemEnabled: true })).sceneItemId;
    if (added || !exists) {
      const v = await ro.call('GetVideoSettings');
      await ro.call('SetSceneItemTransform', {
        sceneName, sceneItemId: id,
        sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, rotation: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: v.baseWidth, boundsHeight: v.baseHeight },
      });
    }
    const items = (await ro.call('GetSceneItemList', { sceneName })).sceneItems || [];
    const me = items.find(it => it.sourceName === TEST_NAME);
    if (me && me.sceneItemIndex !== items.length - 1) await ro.call('SetSceneItemIndex', { sceneName, sceneItemId: id, sceneItemIndex: items.length - 1 });
    await ro.call('SetSceneItemEnabled', { sceneName, sceneItemId: id, sceneItemEnabled: true });
    if (!image) await ro.call('SetInputMute', { inputName: TEST_NAME, inputMuted: !sound });
    return !exists;
  }

  setError(e) {
    if (e === this.error) return;
    this.error = e;
    this.emit('change', this.status());
  }

  async applyToObs(goLive) {
    const obs = this.obs;
    if (!obs.status.connected) return false;
    const { video, on, sound } = this.settings;
    if (!video || !on) {
      // off: no "Test video" in OBS (e.g. one left hidden by an older version)
      if (await obs.call('GetInputSettings', { inputName: TEST_NAME }).then(() => true, () => false)) await this.takeOff();
      return false;
    }
    const names = ((await obs.call('GetSceneList')).scenes || []).map(s => s.sceneName);
    if (!names.includes(this.scene)) throw new Error(`There's no "${this.scene}" scene in OBS. Run the OBS setup first.`);
    const scenes = [this.scene, ...(names.includes(SHARED_SCENE) ? [SHARED_SCENE] : [])];

    const image = fileKind(video.path) === 'image';
    const inputKind = image ? 'image_source' : 'ffmpeg_source';
    const had = await obs.call('GetInputSettings', { inputName: TEST_NAME }).catch(() => null);
    // a video swapped for a picture (or back) needs a new source of the other kind; it stays on air if it was
    let wasOn = false;
    if (had && had.inputKind && had.inputKind !== inputKind) {
      wasOn = await obs.call('GetSceneItemId', { sceneName: this.scene, sourceName: TEST_NAME })
        .then(r => obs.call('GetSceneItemEnabled', { sceneName: this.scene, sceneItemId: r.sceneItemId })).then(r => !!r.sceneItemEnabled, () => false);
      await obs.call('RemoveInput', { inputName: TEST_NAME });
    }
    const exists = !!had && !(had.inputKind && had.inputKind !== inputKind);
    if (wasOn) goLive = true;
    const settings = image ? { file: video.path, unload: false }
      : { is_local_file: true, local_file: video.path, looping: true, restart_on_activate: false, close_when_inactive: false };
    if (exists) await obs.call('SetInputSettings', { inputName: TEST_NAME, inputSettings: settings, overlay: true });
    else await obs.call('CreateInput', { sceneName: this.scene, inputName: TEST_NAME, inputKind, inputSettings: settings, sceneItemEnabled: false });
    const v = await obs.call('GetVideoSettings');
    for (const sceneName of scenes) {
      let id = await obs.call('GetSceneItemId', { sceneName, sourceName: TEST_NAME }).then(r => r.sceneItemId, () => null);
      const added = id == null;
      if (added) id = (await obs.call('CreateSceneItem', { sceneName, sourceName: TEST_NAME, sceneItemEnabled: sceneName !== this.scene })).sceneItemId;
      if (added || !exists) {
        await obs.call('SetSceneItemTransform', {
          sceneName, sceneItemId: id,
          sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, rotation: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: v.baseWidth, boundsHeight: v.baseHeight },
        });
      }
      const items = (await obs.call('GetSceneItemList', { sceneName })).sceneItems || [];
      // in the live scene: just above the cameras (under the graphics); in the clean feed: on top, always showing
      const index = sceneName === this.scene ? testVideoIndex(items) : items.length - 1;
      const me = items.find(it => it.sourceName === TEST_NAME);
      if (index != null && me && me.sceneItemIndex !== index) await obs.call('SetSceneItemIndex', { sceneName, sceneItemId: id, sceneItemIndex: index });
      if (sceneName !== this.scene) await obs.call('SetSceneItemEnabled', { sceneName, sceneItemId: id, sceneItemEnabled: true });
    }
    if (!image) await obs.call('SetInputMute', { inputName: TEST_NAME, inputMuted: !sound }); // a picture has no sound
    // just switched on (or just made, or remade as the other kind): on air, like tapping it in the Cameras card
    if (goLive || !exists) {
      if (this.cameras) await this.cameras.cut(TEST_NAME);
      else {
        const id = (await obs.call('GetSceneItemId', { sceneName: this.scene, sourceName: TEST_NAME })).sceneItemId;
        await obs.call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: id, sceneItemEnabled: true });
      }
    }
    this.cameras?.poll();
    return !exists;
  }
}
