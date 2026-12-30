// Test video: for testing on a PC with no camera. A video uploaded in the dock (Settings) is looped by the main OBS
// as a Media Source called "Test video", in the live scene (over the camera, under the graphics) and in the
// "Clean feed" scene (so replays use it too). Switched on and off in Settings, with or without its sound.
// The file and the settings live in data/, so they stay on this PC. OBS must be on this PC too (it reads the file).
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { GRAPHICS_NAME, SHARED_SCENE } from './obs-setup.js';

export const TEST_NAME = 'Test video';
export const MAX_BYTES = 2 * 1024 ** 3; // 2 GB
const VIDEO_EXT = /^\.(mp4|m4v|mov|mkv|webm|avi|ts|mts|m2ts|flv|wmv|mpg|mpeg)$/i;

/** Where to put the test video in a scene's items: just under the graphics (over the cameras), else on top. */
export function testVideoIndex(items) {
  const test = items.find(it => it.sourceName === TEST_NAME);
  const g = items.find(it => it.sourceName === GRAPHICS_NAME);
  if (!test) return null;
  const want = g ? (test.sceneItemIndex > g.sceneItemIndex ? g.sceneItemIndex : g.sceneItemIndex - 1) : items.length - 1;
  return want === test.sceneItemIndex ? null : Math.max(0, want);
}

export class TestVideo extends EventEmitter {
  /** @param {{obs: import('./obs.js').ObsLink, dir?: string}} o */
  constructor({ obs, dir = path.join(DATA_DIR, 'test-video') }) {
    super();
    this.obs = obs;
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.settings = { video: null, on: false, sound: false, ...readJson(this.file, {}) };
    if (this.settings.video && !fs.existsSync(this.settings.video.path)) this.settings.video = null;
    this.error = null;
    obs.on('connected', () => this.apply().catch(() => {}));
  }

  get scene() { return this.obs.config.mainScene || 'Main'; }

  status() {
    const v = this.settings.video;
    return { video: v ? { name: v.name, size: v.size } : null, on: this.settings.on, sound: this.settings.sound, error: this.error };
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file, this.settings);
    this.emit('change', this.status());
  }

  /** A new video, streamed to disk (videos can be big). Replaces the old one. */
  async upload(stream, name, length) {
    const ext = path.extname(String(name || '')).toLowerCase();
    if (!VIDEO_EXT.test(ext)) throw new Error('That doesn\'t look like a video file (try an .mp4).');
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
    if (on !== undefined) {
      if (on && !this.settings.video) throw new Error('Choose a video first.');
      this.settings.on = !!on;
    }
    if (sound !== undefined) this.settings.sound = !!sound;
    this.save();
    await this.apply();
  }

  async remove() {
    const old = this.settings.video?.path;
    this.settings = { ...this.settings, video: null, on: false };
    this.save();
    if (this.obs.status.connected) { try { await this.obs.call('RemoveInput', { inputName: TEST_NAME }); } catch {} }
    if (old) fs.rmSync(old, { force: true });
  }

  /** Make OBS match the settings. Errors are kept for the dock to show (and thrown). */
  async apply() {
    try {
      await this.applyToObs();
      this.setError(null);
    } catch (err) {
      this.setError(err.message);
      throw err;
    }
  }

  setError(e) {
    if (e === this.error) return;
    this.error = e;
    this.emit('change', this.status());
  }

  async applyToObs() {
    const obs = this.obs;
    if (!obs.status.connected) return;
    const { video, on, sound } = this.settings;
    const exists = await obs.call('GetInputSettings', { inputName: TEST_NAME }).then(() => true, () => false);
    const scenes = [this.scene];
    const names = ((await obs.call('GetSceneList')).scenes || []).map(s => s.sceneName);
    if (!names.includes(this.scene)) {
      if (on) throw new Error(`There's no "${this.scene}" scene in OBS. Run the OBS setup first.`);
      return;
    }
    if (names.includes(SHARED_SCENE)) scenes.push(SHARED_SCENE);

    if (!video || !on) {
      // off: hide it (kept in OBS, so switching it back on is instant)
      if (exists) {
        for (const sceneName of scenes) {
          const id = await obs.call('GetSceneItemId', { sceneName, sourceName: TEST_NAME }).then(r => r.sceneItemId, () => null);
          if (id != null) await obs.call('SetSceneItemEnabled', { sceneName, sceneItemId: id, sceneItemEnabled: false });
        }
        await obs.call('SetInputMute', { inputName: TEST_NAME, inputMuted: true }).catch(() => {});
      }
      return;
    }

    const settings = { is_local_file: true, local_file: video.path, looping: true, restart_on_activate: false, close_when_inactive: false };
    if (exists) await obs.call('SetInputSettings', { inputName: TEST_NAME, inputSettings: settings, overlay: true });
    else await obs.call('CreateInput', { sceneName: this.scene, inputName: TEST_NAME, inputKind: 'ffmpeg_source', inputSettings: settings });
    const v = await obs.call('GetVideoSettings');
    for (const sceneName of scenes) {
      let id = await obs.call('GetSceneItemId', { sceneName, sourceName: TEST_NAME }).then(r => r.sceneItemId, () => null);
      if (id == null) id = (await obs.call('CreateSceneItem', { sceneName, sourceName: TEST_NAME })).sceneItemId;
      await obs.call('SetSceneItemTransform', {
        sceneName, sceneItemId: id,
        sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, rotation: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: v.baseWidth, boundsHeight: v.baseHeight },
      });
      const items = (await obs.call('GetSceneItemList', { sceneName })).sceneItems || [];
      const index = testVideoIndex(items);
      if (index != null) await obs.call('SetSceneItemIndex', { sceneName, sceneItemId: id, sceneItemIndex: index });
      await obs.call('SetSceneItemEnabled', { sceneName, sceneItemId: id, sceneItemEnabled: true });
    }
    await obs.call('SetInputMute', { inputName: TEST_NAME, inputMuted: !sound });
  }
}
