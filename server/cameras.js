// Cameras: the camera sources in the main OBS's live scene, for the dock's Cameras card. Tapping one shows it and
// hides the others (the graphics stay on top), and the card shows a still from each camera, every 2 seconds, while
// a dock is open. A camera added to the scene (e.g. by SRT Link, which puts it at the top) is moved under the
// graphics so it can't cover them.
import { EventEmitter } from 'node:events';
import { GRAPHICS_NAME } from './obs-setup.js';

const POLL_MS = 2000;
// Source kinds that are cameras: webcams and capture cards (Windows, Mac, Linux), SRT Link, NDI and DeckLink.
export const CAMERA_KINDS = new Set([
  'dshow_input', 'av_capture_input', 'av_capture_input_v2', 'macos-avcapture', 'macos-avcapture-fast', 'v4l2_input',
  'srt_link_camera', 'ndi_source', 'decklink-input',
]);
const KIND_LABELS = { srt_link_camera: 'SRT Link', ndi_source: 'NDI', 'decklink-input': 'DeckLink' };

/** From the scene's items: the cameras, bottom first (usually the order they were added, so the main camera is 1), and the graphics item. */
export function readScene(items) {
  const cams = items
    .filter(it => !it.isGroup && CAMERA_KINDS.has(it.inputKind))
    .sort((a, b) => a.sceneItemIndex - b.sceneItemIndex)
    .map(it => ({ name: it.sourceName, itemId: it.sceneItemId, index: it.sceneItemIndex, kind: it.inputKind, on: !!it.sceneItemEnabled }));
  const graphics = items.find(it => it.sourceName === GRAPHICS_NAME) || null;
  return { cams, graphics };
}

/** Where to move the graphics so no camera covers them (null: they're already above every camera). */
export function graphicsIndexFix(cams, graphics) {
  if (!graphics || !cams.length) return null;
  const top = Math.max(...cams.map(c => c.index));
  return top > graphics.sceneItemIndex ? top : null;
}

export class Cameras extends EventEmitter {
  /** @param {{obs: import('./obs.js').ObsLink, wanted: () => boolean, pollMs?: number}} o  wanted: a dock is open */
  constructor({ obs, wanted = () => true, pollMs = POLL_MS }) {
    super();
    this.obs = obs;
    this.wanted = wanted;
    this.pollMs = pollMs;
    this.list = null;        // [{name, kind, label, delaySec, on}] or null when OBS or the scene isn't there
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
          console.log(`[cameras] A camera was above the graphics in "${this.scene}": moved the graphics back on top.`);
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
      this.setList(cams.map(c => ({ name: c.name, kind: c.kind, label: KIND_LABELS[c.kind] || 'Camera', delaySec: this.delays.get(c.name) ?? null, on: c.on })));
      if (cams.length > 1 && this.wanted()) await this.grabPictures(cams);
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

  /** Show this camera and hide the other cameras in the live scene (it goes on before the others go off). */
  async cut(name) {
    if (!this.obs.status.connected) throw new Error('OBS is not connected');
    const { cams } = readScene(await this.items());
    const target = cams.find(c => c.name === name);
    if (!target) throw new Error(`"${name}" isn't in the ${this.scene} scene any more`);
    await this.obs.call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: target.itemId, sceneItemEnabled: true });
    await Promise.all(cams.filter(c => c !== target && c.on).map(c =>
      this.obs.call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: c.itemId, sceneItemEnabled: false })));
    this.setList((this.list || []).map(c => ({ ...c, on: c.name === name })));
  }
}
