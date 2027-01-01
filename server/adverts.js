// Adverts: sponsor videos played full-screen before the match and at half time (the dock's Adverts tab).
// The videos are uploaded in the dock and kept in data/adverts on this PC. They play in their own OBS scene,
// "Adverts" (a Media Source "Advert Player" under the graphics), so they're never in the Clean feed and never
// end up in a replay. Play goes in with the replay swipe (or the OBS transition), plays the ticked adverts in
// order (once through, or round and round until Stop), then goes back to the scene that was on.
// While they play the graphics overlay hides the match graphics (and can show a sponsor tag), and the live mics
// (Mic/Aux, Desktop Audio: they play in every scene) can be silenced. The cameras' own sound stops anyway, as
// their scene isn't on.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { wipeTiming } from './replays.js';

export const ADVERT_SCENE = 'Adverts';
export const ADVERT_PLAYER = 'Advert Player';
export const MAX_BYTES = 2 * 1024 ** 3; // 2 GB a video
const VIDEO_EXT = /^\.(mp4|m4v|mov|mkv|webm|avi|ts|mts|m2ts|flv|wmv|mpg|mpeg)$/i;
const MEDIA_STOP = 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const DEFAULT_SETTINGS = {
  list: [],          // [{ id, name, file, size, durationMs, on, thumb }]: file is in the adverts folder
  loop: false,       // false: once through, then back; true: round and round until Stop
  swipe: true,       // in and out with the replay swipe (else the OBS transition that's set)
  quietLive: true,   // silence Mic/Aux and Desktop Audio while they play
  volume: 80,        // advert sound, %
  tag: false,        // "In partnership with <name>" on each advert
  muted: [],         // live mics this app muted for the adverts (put back on the next connect if the app stopped)
};

/** The next advert to play after index i (ticked ones only, files that exist); -1 at the end unless looping. */
export function nextIndex(list, i, loop) {
  const n = list.length;
  for (let k = 1; k <= n; k++) {
    const j = i + k;
    if (j >= n && !loop) return -1;
    if (list[j % n].on) return j % n;
  }
  return -1;
}

export class Adverts extends EventEmitter {
  /** @param {{obs: import('./obs.js').ObsLink, replays?: () => any, dir?: string, thumbDelayMs?: number}} o */
  constructor({ obs, replays = () => null, cameras = null, dir = path.join(DATA_DIR, 'adverts'), thumbDelayMs = 1500 }) {
    super();
    this.obs = obs;
    this.replays = replays;
    this.cameras = cameras; // a camera tapped while the adverts play: they stop and that camera comes back on
    this.thumbDelayMs = thumbDelayMs; // a picture is taken this long into an advert that has none
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    const saved = readJson(this.file, {}) || {};
    this.settings = { ...DEFAULT_SETTINGS, ...saved, list: (saved.list || []).filter(a => a && fs.existsSync(path.join(dir, a.file))) };
    this.playing = null;   // { id, name, index, total, startedAt, durationMs, loop }
    this.wipe = null;      // the swipe the overlay is playing: { id, at, totalMs, switchAtMs }
    this.session = null;
    this.onAir = false;     // the Adverts scene is on (changes at the cut, under the swipe)
    this.error = null;
    obs.on('connected', () => this.restoreMics().catch(() => {}));
    // (an end straight after loading is the last video's, as the file changed)
    obs.obs?.on?.('InputVolumeChanged', d => {
      if (d?.inputName !== ADVERT_PLAYER || d.inputVolumeMul == null) return;
      const v = Math.max(0, Math.min(100, Math.round(d.inputVolumeMul * 100)));
      if (v !== this.settings.volume) { this.settings.volume = v; this.save(); }
    });
    obs.obs?.on?.('MediaInputPlaybackEnded', d => { if (d?.inputName === ADVERT_PLAYER && Date.now() - (this.loadedAt || 0) > 500) this.session?.ended?.(); });
  }

  get mainScene() { return this.obs.config?.mainScene || 'Main'; }
  path(a) { return path.join(this.dir, a.file); }

  status() {
    const s = this.settings;
    return {
      list: s.list.map(({ id, name, file, original, size, durationMs, on, thumb }) => ({ id, name, file: original || file, size, durationMs, on, thumb: thumb ? `/api/adverts/${id}/thumb?v=${thumb}` : null })),
      loop: s.loop, swipe: s.swipe, quietLive: s.quietLive, volume: s.volume, tag: s.tag,
      playing: this.playing, onAir: this.onAir, active: !!this.session, wipe: this.wipe, error: this.error,
    };
  }

  changed() { this.emit('change', this.status()); }
  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file, this.settings);
    this.changed();
  }
  find(id) {
    const a = this.settings.list.find(x => x.id === id);
    if (!a) throw new Error('That advert isn\'t in the list any more');
    return a;
  }

  // ------------------------------------------------------------------ the list
  /** A new advert, streamed to disk (videos can be big). durationMs comes from the dock (it reads the video). */
  async upload(stream, name, length, durationMs) {
    const ext = path.extname(String(name || '')).toLowerCase();
    if (!VIDEO_EXT.test(ext)) throw new Error('That doesn\'t look like a video file (try an .mp4).');
    if (length > MAX_BYTES) throw new Error('That video is over 2 GB.');
    fs.mkdirSync(this.dir, { recursive: true });
    const id = crypto.randomBytes(5).toString('hex');
    const file = `${id}${ext}`;
    const tmp = path.join(this.dir, `${file}.part`);
    let size = 0;
    stream.on('data', chunk => { size += chunk.length; if (size > MAX_BYTES) stream.destroy(new Error('That video is over 2 GB.')); });
    try {
      await pipeline(stream, fs.createWriteStream(tmp));
    } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
    if (!size) { fs.rmSync(tmp, { force: true }); throw new Error('The upload was empty.'); }
    fs.renameSync(tmp, path.join(this.dir, file));
    const base = path.basename(String(name), ext).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Advert';
    const dur = Math.round(Number(durationMs));
    const a = { id, name: base, file, original: path.basename(String(name)).slice(0, 120), size, durationMs: dur > 0 ? dur : null, on: true, thumb: null };
    this.settings.list.push(a);
    this.save();
    return a;
  }

  /** A small picture for the list (a JPEG the dock takes from the video). */
  setThumb(id, buffer) {
    const a = this.find(id);
    if (!buffer?.length || buffer.length > 2 * 1024 ** 2) throw new Error('Bad picture');
    fs.writeFileSync(path.join(this.dir, `${id}.jpg`), buffer);
    a.thumb = Date.now();
    this.save();
  }
  /** No picture yet (the dock couldn't read that video): take one from OBS while it plays. */
  grabThumb(a) {
    setTimeout(async () => {
      try {
        if (this.playing?.id !== a.id || a.thumb) return;
        const { imageData } = await this.obs.call('GetSourceScreenshot', { sourceName: ADVERT_PLAYER, imageFormat: 'jpg', imageWidth: 320, imageCompressionQuality: 75 });
        const m = /^data:image\/[a-z]+;base64,(.+)$/.exec(imageData || '');
        if (m && this.settings.list.includes(a)) this.setThumb(a.id, Buffer.from(m[1], 'base64'));
      } catch {}
    }, this.thumbDelayMs);
  }

  thumbPath(id) { return path.join(this.dir, `${this.find(id).id}.jpg`); }

  update(id, { name, on }) {
    const a = this.find(id);
    if (name !== undefined) a.name = String(name).trim().slice(0, 60) || a.name;
    if (on !== undefined) a.on = !!on;
    this.save();
  }

  async remove(id) {
    const a = this.find(id);
    if (this.playing?.id === id) await this.skip();
    this.settings.list = this.settings.list.filter(x => x !== a);
    this.save();
    const file = this.path(a);
    for (const f of [file, path.join(this.dir, `${id}.jpg`)]) { try { fs.rmSync(f, { force: true }); } catch {} }
    await this.forgetFile(file);
  }

  /**
   * The Advert Player keeps the last advert it played. If that file is deleted, OBS asks about a missing file every
   * time it opens, so the player lets go of it (start.bat also points it at placeholder.mp4 if OBS was closed).
   */
  async forgetFile(file) {
    if (!this.obs.status.connected) return;
    const norm = p => String(p || '').replace(/\\/g, '/').toLowerCase();
    try {
      const { inputSettings } = await this.obs.call('GetInputSettings', { inputName: ADVERT_PLAYER });
      if (inputSettings?.local_file && norm(inputSettings.local_file) === norm(file)) {
        await this.obs.call('SetInputSettings', { inputName: ADVERT_PLAYER, inputSettings: { local_file: '' }, overlay: true });
      }
    } catch {}
  }

  /** The dock's new order (ids, first to play first). */
  order(ids) {
    const byId = new Map(this.settings.list.map(a => [a.id, a]));
    const now = (Array.isArray(ids) ? ids : []).map(i => byId.get(i)).filter(Boolean);
    this.settings.list = [...new Set([...now, ...this.settings.list])];
    this.save();
  }

  options(o = {}) {
    for (const k of ['loop', 'swipe', 'quietLive', 'tag']) if (k in o) this.settings[k] = !!o[k];
    if ('volume' in o) this.settings.volume = Math.max(0, Math.min(100, Math.round(Number(o.volume) || 0)));
    this.save();
    if ('volume' in o && this.obs.status.connected) this.obs.call('SetInputVolume', { inputName: ADVERT_PLAYER, inputVolumeMul: this.settings.volume / 100 }).catch(() => {});
    if (this.playing && 'loop' in o) { this.playing = { ...this.playing, loop: this.settings.loop }; this.changed(); }
  }

  // ------------------------------------------------------------------ OBS: the Adverts scene
  /** The Adverts scene with the player (full screen) and the graphics overlay on top. */
  async ensureScene() {
    const obs = this.obs;
    const scenes = ((await obs.call('GetSceneList')).scenes || []).map(s => s.sceneName);
    if (!scenes.includes(ADVERT_SCENE)) await obs.call('CreateScene', { sceneName: ADVERT_SCENE });
    const has = await obs.call('GetInputSettings', { inputName: ADVERT_PLAYER }).then(() => true, () => false);
    const settings = { is_local_file: true, looping: false, restart_on_activate: true, close_when_inactive: true, clear_on_media_end: false };
    if (!has) await obs.call('CreateInput', { sceneName: ADVERT_SCENE, inputName: ADVERT_PLAYER, inputKind: 'ffmpeg_source', inputSettings: settings });
    let id = await obs.call('GetSceneItemId', { sceneName: ADVERT_SCENE, sourceName: ADVERT_PLAYER }).then(r => r.sceneItemId, () => null);
    if (id == null) id = (await obs.call('CreateSceneItem', { sceneName: ADVERT_SCENE, sourceName: ADVERT_PLAYER })).sceneItemId;
    const v = await obs.call('GetVideoSettings');
    await obs.call('SetSceneItemTransform', {
      sceneName: ADVERT_SCENE, sceneItemId: id,
      sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, rotation: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: v.baseWidth, boundsHeight: v.baseHeight },
    });
    // the graphics (for the swipe and the sponsor tag): the same Browser Source as the live scene, on top
    const items = (await obs.call('GetSceneItemList', { sceneName: ADVERT_SCENE })).sceneItems || [];
    const overlays = await this.overlaySources();
    let gfx = items.find(it => overlays.includes(it.sourceName));
    if (!gfx && overlays.length) {
      const r = await obs.call('CreateSceneItem', { sceneName: ADVERT_SCENE, sourceName: overlays[0] });
      gfx = { sceneItemId: r.sceneItemId };
    }
    if (gfx) {
      const count = ((await obs.call('GetSceneItemList', { sceneName: ADVERT_SCENE })).sceneItems || []).length;
      await obs.call('SetSceneItemIndex', { sceneName: ADVERT_SCENE, sceneItemId: gfx.sceneItemId, sceneItemIndex: count - 1 }).catch(() => {});
      await obs.call('SetSceneItemEnabled', { sceneName: ADVERT_SCENE, sceneItemId: gfx.sceneItemId, sceneItemEnabled: true }).catch(() => {});
    }
    await obs.call('SetInputVolume', { inputName: ADVERT_PLAYER, inputVolumeMul: this.settings.volume / 100 }).catch(() => {});
    await obs.call('SetInputMute', { inputName: ADVERT_PLAYER, inputMuted: false }).catch(() => {});
  }

  /** Browser Sources showing the graphics overlay. */
  async overlaySources() {
    const out = [];
    const { inputs } = await this.obs.call('GetInputList', { inputKind: 'browser_source' });
    for (const i of inputs || []) {
      try {
        const { inputSettings } = await this.obs.call('GetInputSettings', { inputName: i.inputName });
        const url = String(inputSettings?.url || '');
        if (/\/overlay\/?(\?|#|$)/.test(url) && !/preview=1/.test(url)) out.push(i.inputName);
      } catch {}
    }
    return out;
  }

  // ------------------------------------------------------------------ live mics
  async quietMics() {
    if (!this.settings.quietLive) return;
    let special = {};
    try { special = await this.obs.call('GetSpecialInputs'); } catch {}
    const muted = [];
    for (const name of Object.values(special || {}).filter(Boolean)) {
      try {
        if ((await this.obs.call('GetInputMute', { inputName: name })).inputMuted) continue;
        await this.obs.call('SetInputMute', { inputName: name, inputMuted: true });
        muted.push(name);
      } catch {}
    }
    this.settings.muted = muted;
    this.save();
  }

  /** The mics this app muted for the adverts are unmuted (also on connecting, if the app stopped mid-adverts). */
  async restoreMics() {
    const names = this.settings.muted || [];
    if (!names.length || !this.obs.status.connected) return;
    for (const name of names) await this.obs.call('SetInputMute', { inputName: name, inputMuted: false }).catch(() => {});
    this.settings.muted = [];
    this.save();
  }

  // ------------------------------------------------------------------ playing
  playBlockedReason() {
    if (!this.obs.status.connected) return 'The main OBS isn\'t connected';
    if (this.replays()?.status?.playing) return 'A replay is on air: wait for it to finish';
    if (!this.settings.list.some(a => a.on)) return this.settings.list.length ? 'Every advert is unticked' : 'Add an advert first';
    return null;
  }

  /** Play from the first ticked advert (or the one given). Returns at once; the adverts play in the background. */
  play(fromId = null) {
    if (this.playing) throw new Error('The adverts are already playing');
    const blocked = this.playBlockedReason();
    if (blocked) throw new Error(blocked);
    const list = this.settings.list;
    let start = fromId ? list.findIndex(a => a.id === fromId && a.on) : -1;
    if (start < 0) start = nextIndex(list, -1, false);
    this.run(start).catch(err => console.warn('[adverts]', err.message));
  }

  skip() { this.session?.next?.('skip'); }
  stop() { if (this.session) { this.session.stopped = true; this.session.next?.('stop'); } }

  /** A camera tapped while the adverts play: stop them and come back on that camera (in the live scene). */
  stopTo(camera) {
    if (!this.session) return false;
    this.session.backCamera = camera;
    this.stop();
    return true;
  }

  async swipe(whileCovered) {
    const t = wipeTiming(this.replays()?.settings?.stinger?.durationMs ?? 1300);
    this.wipe = { id: crypto.randomBytes(4).toString('hex'), at: Date.now(), ...t };
    this.changed();
    await sleep(t.switchAtMs);
    await whileCovered();
    await sleep(t.totalMs - t.switchAtMs);
  }

  async cutTo(sceneName, onAir) {
    await this.obs.call('SetCurrentProgramScene', { sceneName });
    this.onAir = onAir;
    this.changed();
  }

  async load(a) {
    this.loadedAt = Date.now();
    await this.obs.call('SetInputSettings', { inputName: ADVERT_PLAYER, inputSettings: { is_local_file: true, local_file: this.path(a), looping: false, restart_on_activate: true, close_when_inactive: true, clear_on_media_end: false }, overlay: true });
    await this.obs.call('TriggerMediaInputAction', { inputName: ADVERT_PLAYER, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' }).catch(() => {});
  }

  /** How long the loaded video is (asks OBS once it has opened it); remembered for the list. */
  async learnDuration(a) {
    for (let k = 0; k < 30; k++) {
      try {
        const st = await this.obs.call('GetMediaInputStatus', { inputName: ADVERT_PLAYER });
        if (st.mediaDuration > 0 && st.mediaState !== 'OBS_MEDIA_STATE_OPENING') {
          if (a.durationMs !== st.mediaDuration) { a.durationMs = st.mediaDuration; this.save(); }
          return st.mediaDuration;
        }
      } catch {}
      await sleep(100);
    }
    return a.durationMs || null;
  }

  async run(start) {
    const obs = this.obs;
    const session = { stopped: false, next: null, ended: null };
    this.session = session;
    this.error = null;
    let prevScene = null, prevTransition = null, onAdverts = false;
    const cut = this.replays()?.settings?.stinger?.cutTransition || 'Cut';
    try {
      await this.ensureScene();
      prevScene = (await obs.call('GetCurrentProgramScene')).currentProgramSceneName;
      if (prevScene === ADVERT_SCENE) prevScene = this.mainScene;
      prevTransition = (await obs.call('GetCurrentSceneTransition')).transitionName;
      let i = start;
      let first = true;
      while (i >= 0 && !session.stopped) {
        const a = this.settings.list[i];
        if (!a || !fs.existsSync(this.path(a))) { i = nextIndex(this.settings.list, i, this.settings.loop); continue; }
        const total = this.settings.list.filter(x => x.on).length;
        const pos = this.settings.list.filter(x => x.on).indexOf(a) + 1;
        await this.load(a);
        if (first) {
          await this.quietMics();
          if (this.settings.swipe) {
            await obs.call('SetCurrentSceneTransition', { transitionName: cut }).catch(() => {});
            await this.swipe(() => this.cutTo(ADVERT_SCENE, true));
          } else await this.cutTo(ADVERT_SCENE, true);
          onAdverts = true;
          first = false;
        }
        const dur = await this.learnDuration(a);
        if (!a.thumb) this.grabThumb(a);
        this.playing = { id: a.id, name: a.name, index: pos, total, startedAt: Date.now(), durationMs: dur, loop: this.settings.loop };
        this.changed();
        // the end of the video, Skip / Stop, or (length unknown / no end event) a safety limit
        const why = await new Promise(resolve => {
          const t = setTimeout(() => resolve('timeout'), (dur || 10 * 60000) + 4000);
          session.ended = () => { clearTimeout(t); resolve('ended'); };
          session.next = r => { clearTimeout(t); resolve(r); };
        });
        session.ended = session.next = null;
        if (why === 'stop' || session.stopped) break;
        i = nextIndex(this.settings.list, i, this.settings.loop);
      }
    } catch (err) {
      this.error = `Adverts stopped: ${err.message}`;
      console.warn('[adverts]', err.message);
    } finally {
      this.playing = null;
      this.changed();
      try {
        if (session.backCamera && this.cameras) {
          // that camera on in the live scene first (it isn't on screen, so a plain cut), then back to the live scene
          try { await this.cameras.cut(session.backCamera, { how: 'cut' }); prevScene = this.mainScene; } catch (err) { console.warn('[adverts]', err.message); }
        }
        if (onAdverts && prevScene) {
          if (this.settings.swipe) {
            await obs.call('SetCurrentSceneTransition', { transitionName: cut }).catch(() => {});
            await this.swipe(() => this.cutTo(prevScene, false));
          } else await this.cutTo(prevScene, false);
        }
        if (prevTransition) await obs.call('SetCurrentSceneTransition', { transitionName: prevTransition }).catch(() => {});
        await obs.call('TriggerMediaInputAction', { inputName: ADVERT_PLAYER, mediaAction: MEDIA_STOP }).catch(() => {});
      } catch (err) {
        this.error = `Couldn't go back to "${prevScene}": ${err.message}. Switch back in OBS.`;
      }
      await this.restoreMics().catch(() => {});
      this.onAir = false;
      if (this.session === session) this.session = null;
      this.changed();
    }
  }
}
