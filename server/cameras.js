// Cameras: the camera sources in the main OBS's live scene, for the dock's Cameras card. Tapping one shows it and
// hides the others (the graphics stay on top), and the card shows a still from each camera, every 2 seconds, while
// a dock is open. A camera added to the scene (e.g. by SRT Link, which puts it at the top) is moved under the
// graphics so it can't cover them.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import path from 'node:path';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { GRAPHICS_NAME } from './obs-setup.js';
import { wipeTiming } from './replays.js';

const POLL_MS = 2000;
export const FADE_MS = 1000;
export const FADE_FILTER = 'Camera fade'; // a Color Correction filter on a camera, used only for its opacity
const FADE_STEP_MS = 40;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Source kinds that are cameras: webcams and capture cards (Windows, Mac, Linux), SRT Link, NDI and DeckLink.
export const CAMERA_KINDS = new Set([
  'dshow_input', 'av_capture_input', 'av_capture_input_v2', 'macos-avcapture', 'macos-avcapture-fast', 'v4l2_input',
  'srt_link_camera', 'ndi_source', 'decklink-input',
]);
const KIND_LABELS = { srt_link_camera: 'SRT Link', ndi_source: 'NDI', 'decklink-input': 'DeckLink' };
/** The looping video from Settings (server/test-video.js): counted as a camera, for testing without one. */
export const TEST_NAME = 'Test video';
const isCamera = it => !it.isGroup && (CAMERA_KINDS.has(it.inputKind) || it.sourceName === TEST_NAME);

/**
 * The graphics in a scene: the source the OBS setup makes ("Match Graphics"), or else the top browser source
 * (an overlay added by hand, e.g. "Browser").
 */
export function findGraphics(items) {
  return items.find(it => it.sourceName === GRAPHICS_NAME)
    || items.filter(it => it.inputKind === 'browser_source').sort((a, b) => b.sceneItemIndex - a.sceneItemIndex)[0] || null;
}

/** From the scene's items: the cameras, bottom first (usually the order they were added, so the main camera is 1), and the graphics item. */
export function readScene(items) {
  const cams = items
    .filter(isCamera)
    .sort((a, b) => a.sceneItemIndex - b.sceneItemIndex)
    .map(it => ({ name: it.sourceName, itemId: it.sceneItemId, index: it.sceneItemIndex, kind: it.inputKind, on: !!it.sceneItemEnabled }));
  const graphics = findGraphics(items);
  return { cams, graphics };
}

/**
 * The cameras in the order chosen in the dock (dragged): names in the saved order first, then any others in
 * scene order (bottom first), with the test video always first. The order only decides the numbers in the dock;
 * nothing moves in OBS.
 */
export function applyOrder(cams, order = []) {
  // the test video (Settings) is always camera 1 while it's on; the others keep their order after it
  const rank = new Map([[TEST_NAME, -1], ...order.filter(n => n !== TEST_NAME).map((n, i) => [n, i])]);
  return cams
    .map((c, i) => ({ c, r: rank.has(c.name) ? rank.get(c.name) : order.length + i }))
    .sort((a, b) => a.r - b.r)
    .map(x => x.c);
}

/** Where to move the graphics so no camera covers them (null: they're already above every camera). */
export function graphicsIndexFix(cams, graphics) {
  if (!graphics || !cams.length) return null;
  const top = Math.max(...cams.map(c => c.index));
  return top > graphics.sceneItemIndex ? top : null;
}

export class Cameras extends EventEmitter {
  /**
   * @param {{obs: import('./obs.js').ObsLink, wanted: () => boolean, pollMs?: number,
   *   transition?: () => ('cut'|'fade'|'swipe'), wipeMs?: () => number, fadeMs?: () => number}} o
   *   wanted: a dock is open. transition: how to switch (Live tab). wipeMs: the replay swipe's length (same swipe).
   */
  constructor({ obs, wanted = () => true, pollMs = POLL_MS, transition = () => 'cut', wipeMs = () => 1300, fadeMs = () => FADE_MS, orderFile = path.join(DATA_DIR, 'camera-order.json') }) {
    super();
    this.orderFile = orderFile;
    this.order = orderFile ? (readJson(orderFile, {}).order || []) : []; // camera names, chosen in the dock
    this.transition = transition;
    this.wipeMs = wipeMs;
    this.fadeMs = fadeMs;
    this.wipe = null;          // the swipe the overlay is playing: {id, at, totalMs, switchAtMs}
    this.queue = Promise.resolve(); // one switch at a time
    this.obs = obs;
    this.wanted = wanted;
    this.pollMs = pollMs;
    this.list = null;        // [{name, kind, label, delaySec, on}] or null when OBS or the scene isn't there
    this.replaced = null;    // the camera 1 the test video stands in for while it's on (left out of the list)
    this.pictures = {};      // camera name → JPEG data URL
    this.delays = new Map(); // SRT Link camera name → its delay buffer in seconds
    this.timer = null;
    this.busy = false;
    obs.on('connected', () => this.poll());
    obs.on('disconnected', () => { this.delays.clear(); this.setList(null); this.pictures = {}; });
  }

  get scene() { return this.obs.config.mainScene || 'Main'; }

  start() { if (!this.timer) this.timer = setInterval(() => this.poll(), this.pollMs); }
  stop() { clearInterval(this.timer); this.timer = null; }

  setList(list) {
    if (JSON.stringify(list) === JSON.stringify(this.list)) return;
    this.list = list;
    this.emit('list', list);
  }

  async items() {
    return (await this.obs.call('GetSceneItemList', { sceneName: this.scene })).sceneItems || [];
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      if (!this.obs.status.connected) return this.setList(null);
      let items;
      try { items = await this.items(); } catch { return this.setList(null); } // no such scene
      const { cams, graphics } = readScene(items);
      const fix = graphicsIndexFix(cams, graphics);
      if (fix != null) {
        try {
          await this.obs.call('SetSceneItemIndex', { sceneName: this.scene, sceneItemId: graphics.sceneItemId, sceneItemIndex: fix });
          console.log(`[cameras] A camera was above the graphics ("${graphics.sourceName}") in "${this.scene}": moved the graphics back on top.`);
        } catch {}
      }
      for (const c of cams) {
        if (c.kind === 'srt_link_camera' && !this.delays.has(c.name)) {
          try {
            const s = (await this.obs.call('GetInputSettings', { inputName: c.name })).inputSettings || {};
            this.delays.set(c.name, Math.round((Number(s.latency_ms) || 1000) / 100) / 10);
          } catch { this.delays.set(c.name, 1); }
        }
      }
      // While the test video is on it stands in for camera 1: that camera is left out of the list (and kept hidden)
      // until the test video is switched off, then it's camera 1 again.
      const ordered = applyOrder(cams, this.order);
      this.replaced = ordered.some(c => c.name === TEST_NAME) ? ordered.find(c => c.name !== TEST_NAME)?.name ?? null : null;
      const shown = ordered.filter(c => c.name !== this.replaced);
      this.setList(shown.map(c => ({ name: c.name, kind: c.kind, label: c.name === TEST_NAME ? 'Test video' : KIND_LABELS[c.kind] || 'Camera', delaySec: this.delays.get(c.name) ?? null, on: c.on })));
      if (shown.length && this.wanted()) await this.grabPictures(shown);
    } finally {
      this.busy = false;
    }
  }

  async grabPictures(cams) {
    const pics = {};
    await Promise.all(cams.map(async c => {
      try {
        const r = await this.obs.call('GetSourceScreenshot', { sourceName: c.name, imageFormat: 'jpg', imageWidth: 320, imageCompressionQuality: 60 });
        pics[c.name] = r.imageData;
      } catch {}
    }));
    this.pictures = pics;
    this.emit('pictures', pics);
  }

  /** The dock's new order (camera names, 1 first). Cameras not in this scene keep their place in the saved list. */
  setOrder(names) {
    let now = names.map(String).filter((n, i, a) => n && n !== TEST_NAME && a.indexOf(n) === i).slice(0, 50);
    if (this.replaced) now = [this.replaced, ...now.filter(n => n !== this.replaced)]; // keeps its place as camera 1
    this.order = [...now, ...this.order.filter(n => !now.includes(n))].slice(0, 50);
    if (this.orderFile) { try { writeJsonAtomic(this.orderFile, { order: this.order }); } catch (err) { console.warn('[cameras] could not save the order:', err.message); } }
    if (this.list) this.setList(applyOrder(this.list, this.order));
  }

  /**
   * Switch to this camera, with the transition chosen in the dock (or `how`: 'cut' when it isn't on screen, e.g.
   * behind the adverts). Presses during a transition wait their turn.
   */
  cut(name, { how = null } = {}) {
    const run = this.queue.then(() => this.switchTo(name, how));
    this.queue = run.catch(() => {});
    return run;
  }

  async switchTo(name, forced = null) {
    if (!this.obs.status.connected) throw new Error('OBS is not connected');
    const { cams } = readScene(await this.items());
    const target = cams.find(c => c.name === name);
    if (!target) throw new Error(`"${name}" isn't in the ${this.scene} scene any more`);
    const others = cams.filter(c => c !== target && c.on);
    if (target.on && !others.length) return; // already on air
    const how = target.on ? 'cut' : forced || this.transition();
    if (how === 'swipe') {
      // the replay swipe (drawn by the graphics overlay): cut while it covers the screen
      const t = wipeTiming(this.wipeMs());
      this.wipe = { id: crypto.randomBytes(4).toString('hex'), at: Date.now(), ...t };
      this.emit('wipe', this.wipe);
      await sleep(t.switchAtMs);
      await this.hardCut(target, others);
    } else if (how === 'fade' && others.length) {
      await this.crossfade(target, others);
    } else {
      await this.hardCut(target, others);
    }
    this.setList((this.list || []).map(c => ({ ...c, on: c.name === name })));
  }

  /** Show this camera and hide the other cameras in the live scene (it goes on before the others go off). */
  async hardCut(target, others) {
    await this.enable(target, true);
    await Promise.all(others.map(c => this.enable(c, false)));
  }

  enable(cam, on) {
    return this.obs.call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: cam.itemId, sceneItemEnabled: on });
  }

  /**
   * Crossfade without changing the order of the cameras: if the new camera is above the old one it fades in on top;
   * if it's below, it goes on underneath and the old one fades out. Uses an opacity filter on the camera that fades.
   */
  async crossfade(target, others) {
    const top = others.reduce((a, c) => (c.index > a.index ? c : a), others[0]);
    const fadeIn = target.index > top.index;
    const fader = fadeIn ? target : top;
    await this.setOpacity(fader.name, fadeIn ? 0 : 1);
    await this.enable(target, true);
    // only the top camera on air can be seen: the others under it can go now
    await Promise.all(others.filter(c => c !== top).map(c => this.enable(c, false)));
    const start = Date.now();
    try {
      for (;;) {
        const k = Math.min(1, (Date.now() - start) / Math.max(1, Number(this.fadeMs()) || FADE_MS));
        const eased = k * k * (3 - 2 * k);
        await this.setOpacity(fader.name, fadeIn ? eased : 1 - eased);
        if (k >= 1) break;
        await sleep(FADE_STEP_MS);
      }
    } finally {
      await this.enable(top, false).catch(() => {});
      await this.setOpacity(fader.name, 1).catch(() => {});
    }
  }

  /** The camera's opacity, 0–1, through its fade filter (made when first needed). */
  async setOpacity(sourceName, opacity) {
    const filterSettings = { opacity };
    try {
      await this.obs.call('SetSourceFilterSettings', { sourceName, filterName: FADE_FILTER, filterSettings, overlay: true });
    } catch {
      await this.obs.call('CreateSourceFilter', { sourceName, filterName: FADE_FILTER, filterKind: 'color_filter_v2', filterSettings });
    }
  }
}
