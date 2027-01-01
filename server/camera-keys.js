// Camera keys: switching cameras from OBS hotkeys (Ctrl+1-8 / Numpad 1-8 for cameras 1-8, Ctrl+9 / Numpad 9 for the
// adverts), from whichever window is in front. OBS hotkeys can't reach the app directly, so the main OBS gets a scene
// "Camera keys" with nine blank items, "Camera key 1" to "Camera key 9". Each one's "Show" hotkey is the key
// (start.bat writes them into OBS's files while it's closed; they can be changed in OBS Settings -> Hotkeys).
// Pressing one shows the item; this sees that, hides it again and does what the dock's tile would.
// The scene is never on air: it only holds the keys.
export const CAMERA_KEYS_SCENE = 'Camera keys';
export const KEY_SLOTS = 9;
export const ADVERTS_SLOT = 9; // always the last key, whatever the number of cameras
export const cameraKeySource = n => `Camera key ${n}`;
const SLOT_NAME = /^Camera key ([1-9])$/;

export class CameraKeys {
  /** onKey(n): key n was pressed (1-8 a camera, 9 the adverts). */
  constructor({ obs, onKey }) {
    this.obs = obs;
    this.onKey = onKey;
    this.items = new Map(); // scene item id → slot
    obs.on('connected', () => { this.ensure().catch(err => console.warn('[camera keys]', err.message)); });
    obs.obs?.on?.('SceneItemEnableStateChanged', d => this.onShown(d));
  }

  /** The scene and its nine blank items, all hidden. */
  async ensure() {
    const obs = this.obs;
    const scenes = ((await obs.call('GetSceneList')).scenes || []).map(s => s.sceneName);
    if (!scenes.includes(CAMERA_KEYS_SCENE)) await obs.call('CreateScene', { sceneName: CAMERA_KEYS_SCENE });
    let items = (await obs.call('GetSceneItemList', { sceneName: CAMERA_KEYS_SCENE })).sceneItems || [];
    for (let n = 1; n <= KEY_SLOTS; n++) {
      const name = cameraKeySource(n);
      if (items.some(it => it.sourceName === name)) continue;
      const exists = await obs.call('GetInputSettings', { inputName: name }).then(() => true, () => false);
      if (exists) await obs.call('CreateSceneItem', { sceneName: CAMERA_KEYS_SCENE, sourceName: name, sceneItemEnabled: false });
      else await obs.call('CreateInput', { sceneName: CAMERA_KEYS_SCENE, inputName: name, inputKind: 'color_source_v3', inputSettings: { width: 8, height: 8, color: 0 }, sceneItemEnabled: false });
    }
    items = (await obs.call('GetSceneItemList', { sceneName: CAMERA_KEYS_SCENE })).sceneItems || [];
    this.items.clear();
    for (const it of items) {
      const n = SLOT_NAME.exec(it.sourceName)?.[1];
      if (!n) continue;
      this.items.set(it.sceneItemId, Number(n));
      if (it.sceneItemEnabled) await obs.call('SetSceneItemEnabled', { sceneName: CAMERA_KEYS_SCENE, sceneItemId: it.sceneItemId, sceneItemEnabled: false });
    }
  }

  async onShown(d) {
    if (d?.sceneName !== CAMERA_KEYS_SCENE || !d.sceneItemEnabled) return;
    let n = this.items.get(d.sceneItemId);
    if (!n) { await this.ensure().catch(() => {}); n = this.items.get(d.sceneItemId); }
    // hidden again straight away, so the same key works next time
    this.obs.call('SetSceneItemEnabled', { sceneName: CAMERA_KEYS_SCENE, sceneItemId: d.sceneItemId, sceneItemEnabled: false }).catch(() => {});
    if (!n) return;
    try { await this.onKey(n); } catch (err) { console.warn(`[camera keys] key ${n}:`, err.message); }
  }
}
