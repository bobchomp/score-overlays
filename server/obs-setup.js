// "Set up OBS": checks the main OBS and the Replay OBS for everything the app needs, and adds only what's
// missing. Nothing that's already there is changed or removed, so it's safe to run any time.
// Used by the dock (Settings → General → pre-match check → Set up OBS…) and by start.bat.
//
// The camera / sound choices need answers from the person (device names differ on every laptop): inspect()
// returns each check with any choices it needs, apply() fixes what's missing using those answers.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { liveAudioMissingFromReplay } from './health.js';

export const OBS_SETUP_FILE = path.join(DATA_DIR, 'obs-setup.json');
export const FPS_OPTIONS = [25, 30, 50];
export const GRAPHICS_NAME = 'Match Graphics';
const LIVE_SCENE = 'Main';
const CAMERA_NAME = 'Camera';
const LIVE_SOUND_NAME = 'Live sound';
const CLEAN_NAME = 'Clean camera';
/** The main OBS scene its Virtual Camera sends to the Replay OBS when there's only one camera (just the camera). */
export const SHARED_SCENE = 'Clean feed';
const PROBE_SCENE = 'Score Overlays setup (temporary)';
const BUFFER_SEC = 20;
const VCAM_WAIT_MS = 1500; // for a Virtual Camera that's just started to show up as a camera

// Video / audio capture kinds by platform, and the property that lists their devices.
const VIDEO_KINDS = [['dshow_input', 'video_device_id'], ['av_capture_input_v2', 'device'], ['av_capture_input', 'device'], ['v4l2_input', 'device_id']];
const AUDIO_KINDS = [['wasapi_input_capture', 'device_id'], ['coreaudio_input_capture', 'device_id'], ['pulse_input_capture', 'device_id']];

/** Where the Replay OBS saves clips: the Recordings folder in the Score Overlays folder. */
export function defaultReplayFolder() {
  return path.join(ROOT, 'Recordings');
}

/** Same folder? (Windows paths ignore case and a trailing slash.) */
export function sameFolder(a, b) {
  const norm = p => path.resolve(String(p || '')).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

const toDevices = items => (items || []).filter(i => i.itemValue && i.itemEnabled !== false).map(i => ({ value: String(i.itemValue), label: deviceLabel(i) }));
/** OBS's own Virtual Camera, as a capture device (how the main OBS shares one camera with the Replay OBS). */
const isVcam = value => /obs virtual cam/i.test(String(value || ''));
const sharedLabel = d => (isVcam(d.value) ? { ...d, label: 'Share the main OBS camera (OBS Virtual Camera)' } : d);
const deviceLabel = item => String(item.itemName || item.itemValue || '').replace(/:\\\\\?\\.*$/, '').trim();

/**
 * @param {object} o
 * @param {{call: Function, status: {connected: boolean}}} o.mainObs
 * @param {() => ({call: Function, status: {connected: boolean}}|null)} o.getReplayObs  null when replays are off
 * @param {() => {scene: string, player: string}} o.getNames  replay scene / media source names
 * @param {number} o.port  the graphics server's port (for the overlay URL)
 * @param {string} [o.liveScene]  preferred live scene name (config/obs.json mainScene)
 * @param {string} [o.file]  where the person's choices are remembered
 * @param {string} [o.replayFolder]
 * @param {() => (string|null|undefined)} [o.mainVcamScene]  the scene the main OBS's Virtual Camera sends, from its
 *   files (Windows; null: something else, undefined: no file yet). Left out, it isn't checked.
 */
export function createObsSetup({ mainObs, getReplayObs = () => null, getNames, port, liveScene = '', file = OBS_SETUP_FILE, replayFolder = defaultReplayFolder(), mainVcamScene = null }) {
  const saved = () => readJson(file, {}) || {};
  const remember = choices => { try { writeJsonAtomic(file, { ...saved(), ...choices }); } catch {} };
  const overlayUrl = `http://localhost:${port}/overlay`;

  async function kindsOf(obs) {
    try { return new Set((await obs.call('GetInputKindList', { unversioned: false })).inputKinds || []); } catch { return new Set(); }
  }
  const pick = (kinds, list) => list.find(([k]) => kinds.has(k)) || null;

  /** Device list for an input kind, read from a temporary input (removed straight after). */
  async function listDevices(obs, kind, prop) {
    const name = `${PROBE_SCENE} ${kind}`;
    let made = false;
    try {
      try { await obs.call('CreateScene', { sceneName: PROBE_SCENE }); } catch {}
      await obs.call('CreateInput', { sceneName: PROBE_SCENE, inputName: name, inputKind: kind, inputSettings: {}, sceneItemEnabled: false });
      made = true;
      const { propertyItems } = await obs.call('GetInputPropertiesListPropertyItems', { inputName: name, propertyName: prop });
      return toDevices(propertyItems);
    } catch { return []; } finally {
      if (made) { try { await obs.call('RemoveInput', { inputName: name }); } catch {} }
      try { await obs.call('RemoveScene', { sceneName: PROBE_SCENE }); } catch {}
    }
  }

  /**
   * Keeps a device probe open so the list can be read again and again (e.g. while someone plugs a camera in).
   * key: 'camera' (main OBS) or 'cleanCamera' (Replay OBS). Returns null if that OBS can't be asked. Close it when done.
   */
  async function deviceWatch(key) {
    const obs = key === 'cleanCamera' ? getReplayObs() : mainObs;
    if (!obs?.status.connected) return null;
    const vk = pick(await kindsOf(obs), VIDEO_KINDS);
    if (!vk) return null;
    const name = `${PROBE_SCENE} watch`;
    try { await obs.call('CreateScene', { sceneName: PROBE_SCENE }); } catch {}
    try { await obs.call('CreateInput', { sceneName: PROBE_SCENE, inputName: name, inputKind: vk[0], inputSettings: {}, sceneItemEnabled: false }); } catch {
      try { await obs.call('RemoveScene', { sceneName: PROBE_SCENE }); } catch {}
      return null;
    }
    return {
      async list() {
        try {
          const list = toDevices((await obs.call('GetInputPropertiesListPropertyItems', { inputName: name, propertyName: vk[1] })).propertyItems);
          return key === 'cleanCamera' ? list.map(sharedLabel) : list.filter(d => !isVcam(d.value));
        } catch { return null; }
      },
      async close() {
        try { await obs.call('RemoveInput', { inputName: name }); } catch {}
        try { await obs.call('RemoveScene', { sceneName: PROBE_SCENE }); } catch {}
      },
    };
  }

  async function sceneNames(obs) {
    const r = await obs.call('GetSceneList');
    return { names: (r.scenes || []).map(s => s.sceneName), program: r.currentProgramSceneName };
  }
  async function sceneItems(obs, sceneName) {
    try { return (await obs.call('GetSceneItemList', { sceneName })).sceneItems || []; } catch { return []; }
  }
  async function inputsOfKind(obs, kind) {
    try { return (await obs.call('GetInputList', { inputKind: kind })).inputs || []; } catch { return []; }
  }
  async function inputExists(obs, inputName) {
    try { await obs.call('GetInputSettings', { inputName }); return true; } catch { return false; }
  }

  /** Which scene is the live one: the configured/“Main” scene, else the current scene if it has something in it. */
  async function findLiveScene(obs, replayScene) {
    const { names, program } = await sceneNames(obs);
    const wanted = liveScene || LIVE_SCENE;
    if (names.includes(wanted)) return { name: wanted, exists: true, names };
    if (program && program !== replayScene && program !== PROBE_SCENE && (await sceneItems(obs, program)).length) return { name: program, exists: true, names };
    return { name: wanted, exists: false, names };
  }

  /** Browser Sources showing our overlay. */
  async function overlaySources(obs) {
    const out = [];
    for (const i of await inputsOfKind(obs, 'browser_source')) {
      try {
        const { inputSettings } = await obs.call('GetInputSettings', { inputName: i.inputName });
        if (/\/overlay\/?(\?|#|$)/.test(String(inputSettings?.url || '')) && !/preview=1/.test(inputSettings.url)) out.push(i.inputName);
      } catch {}
    }
    return out;
  }

  async function videoOf(obs) {
    const v = await obs.call('GetVideoSettings');
    const fps = v.fpsDenominator ? v.fpsNumerator / v.fpsDenominator : 0;
    return { ...v, fps, hd: v.baseWidth === 1920 && v.baseHeight === 1080 && v.outputWidth === 1920 && v.outputHeight === 1080 };
  }
  const fpsText = fps => (Number.isInteger(fps) ? String(fps) : fps.toFixed(2));

  async function profileParam(obs, cat, name) {
    try { return (await obs.call('GetProfileParameter', { parameterCategory: cat, parameterName: name })).parameterValue; } catch { return null; }
  }
  async function bufferInfo(obs) {
    const mode = (await profileParam(obs, 'Output', 'Mode')) || 'Simple';
    const cat = mode === 'Advanced' ? 'AdvOut' : 'SimpleOutput';
    const enabled = String(await profileParam(obs, cat, 'RecRB')).toLowerCase() === 'true';
    const seconds = Number(await profileParam(obs, cat, 'RecRBTime')) || 0;
    const folder = await profileParam(obs, cat, mode === 'Advanced' ? 'RecFilePath' : 'FilePath');
    let active = null;
    try { active = !!(await obs.call('GetReplayBufferStatus')).outputActive; } catch { active = null; }
    return { mode, cat, enabled: enabled || active !== null, seconds, folder, active };
  }

  /** OBS's own Desktop Audio (Settings → Audio), if it's turned on there. */
  async function desktopAudio(obs) {
    try {
      const name = (await obs.call('GetSpecialInputs')).desktop1;
      if (!name) return null;
      return { name, muted: !!(await obs.call('GetInputMute', { inputName: name })).inputMuted };
    } catch { return null; }
  }

  /** The first video capture source (in sceneName, or anywhere) and the device it uses. */
  async function findCamera(obs, vk, sceneName = null) {
    const all = await inputsOfKind(obs, vk[0]);
    const inScene = sceneName ? new Set((await sceneItems(obs, sceneName)).map(it => it.sourceName)) : null;
    const cam = all.find(i => !inScene || inScene.has(i.inputName));
    if (!cam) return null;
    let device = '';
    try { device = String((await obs.call('GetInputSettings', { inputName: cam.inputName })).inputSettings?.[vk[1]] || ''); } catch {}
    return { name: cam.inputName, device };
  }

  /** Device list for a choice, keeping the current device even if it isn't plugged in. */
  async function deviceOptions(obs, vk, current = '') {
    const list = (await listDevices(obs, ...vk)).filter(d => obs !== mainObs || !isVcam(d.value)).map(sharedLabel);
    if (current && !list.some(d => d.value === current)) list.unshift({ value: current, label: `${deviceLabel({ itemValue: current })} (not connected now)` });
    return list.length ? list : [{ value: '', label: 'No video devices found' }];
  }

  /** The clean feed's device list: devices the main OBS uses can't be picked (unless it's the current one and no clash). */
  async function cleanOptions(obs, vk, current, used, clash = false) {
    const get = async () => (current ? deviceOptions(obs, vk, current) : (await listDevices(obs, ...vk)).map(sharedLabel));
    let list = await get();
    // No free device and no Virtual Camera listed: on some PCs it only shows up as a camera while it's running, so
    // start the main OBS's and look again (left running if it appears: sharing needs it; stopped again if not).
    if (!list.some(c => isVcam(c.value)) && !list.some(c => c.value && !used.has(c.value)) && mainObs.status.connected) {
      let started = false;
      try {
        if (!(await mainObs.call('GetVirtualCamStatus')).outputActive) { await mainObs.call('StartVirtualCam'); started = true; }
      } catch {}
      if (started) {
        await new Promise(r => setTimeout(r, VCAM_WAIT_MS));
        list = await get();
        if (!list.some(c => isVcam(c.value))) { try { await mainObs.call('StopVirtualCam'); } catch {} }
      }
    }
    return list.map(c => (c.value && used.has(c.value) && (clash || c.value !== current) ? { ...c, label: `${c.label} (used by the main OBS)`, disabled: true } : c));
  }

  /** The main OBS's camera (in the live scene), or null. */
  async function mainCamera() {
    if (!mainObs.status.connected) return null;
    const vk = pick(await kindsOf(mainObs), VIDEO_KINDS);
    const live = await findLiveScene(mainObs, getNames().scene);
    return vk && live?.exists ? findCamera(mainObs, vk, live.name) : null;
  }

  /** What's still missing for the main OBS to share its camera with the Replay OBS (empty: all there). */
  async function sharingMissing() {
    if (!mainObs.status.connected) return ["the main OBS isn't connected"];
    const cam = await mainCamera();
    if (!cam) return ['the main OBS has no camera yet'];
    const missing = [];
    const inScene = (await sceneItems(mainObs, SHARED_SCENE)).map(it => it.sourceName);
    if (inScene.length !== 1 || inScene[0] !== cam.name) missing.push(`the "${SHARED_SCENE}" scene in the main OBS`);
    let active = false;
    try { active = !!(await mainObs.call('GetVirtualCamStatus')).outputActive; } catch {}
    if (!active) missing.push('its Virtual Camera running');
    if (mainVcamScene && mainVcamScene() !== SHARED_SCENE) missing.push(`its Virtual Camera sending "${SHARED_SCENE}" (OBS has to be reopened once)`);
    return missing;
  }

  /** Share the main OBS camera: a scene with just the camera, sent by its Virtual Camera. */
  async function shareCamera() {
    const cam = await mainCamera();
    if (!cam) throw new Error('The main OBS has no camera to share yet.');
    if (!(await sceneNames(mainObs)).names.includes(SHARED_SCENE)) await mainObs.call('CreateScene', { sceneName: SHARED_SCENE });
    const items_ = await sceneItems(mainObs, SHARED_SCENE);
    for (const it of items_) if (it.sourceName !== cam.name) await mainObs.call('RemoveSceneItem', { sceneName: SHARED_SCENE, sceneItemId: it.sceneItemId });
    if (!items_.some(it => it.sourceName === cam.name)) {
      const { sceneItemId } = await mainObs.call('CreateSceneItem', { sceneName: SHARED_SCENE, sourceName: cam.name });
      // fill the picture whatever the camera's resolution
      try {
        await mainObs.call('SetSceneItemTransform', { sceneName: SHARED_SCENE, sceneItemId, sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: 1920, boundsHeight: 1080 } });
      } catch {}
    }
    try { await mainObs.call('StartVirtualCam'); } catch (err) {
      let active = false;
      try { active = !!(await mainObs.call('GetVirtualCamStatus')).outputActive; } catch {}
      if (!active) throw new Error(`The main OBS couldn't start its Virtual Camera (${err.message}).`);
    }
    return cam.name;
  }

  /**
   * The Replay OBS has just let go of a device: if the main OBS uses it too, its source couldn't open it (black)
   * and doesn't try again by itself, so it's set again, which reopens it.
   */
  async function reopenMainCamera(device, vk) {
    if (!mainObs.status.connected) return;
    for (const i of await inputsOfKind(mainObs, vk[0])) {
      try {
        const s = (await mainObs.call('GetInputSettings', { inputName: i.inputName })).inputSettings || {};
        if (String(s[vk[1]] || '') === device) await mainObs.call('SetInputSettings', { inputName: i.inputName, inputSettings: { [vk[1]]: device }, overlay: true });
      } catch {}
    }
  }

  /** The video capture device ids already used by the main OBS (one device can't be open in both). */
  async function mainCameraIds(kind, prop) {
    const ids = new Set();
    if (!mainObs.status.connected || !kind) return ids;
    for (const i of await inputsOfKind(mainObs, kind)) {
      try { const s = (await mainObs.call('GetInputSettings', { inputName: i.inputName })).inputSettings || {}; if (s[prop]) ids.add(String(s[prop])); } catch {}
    }
    return ids;
  }

  // ------------------------------------------------------------------ inspect
  /**
   * Every check, with what's missing and the choices needed to fix it. Read-only apart from the device probe
   * (a temporary input, removed straight after). quick: skip the probe, just count what's missing.
   */
  async function inspect({ quick = false } = {}) {
    const replayObs = getReplayObs();
    const mem = saved();
    const items = [];
    const add = (obsName, id, status, label, detail = '', choices = []) => items.push({ obs: obsName, id, status, label, detail, choices });
    const names = getNames();
    const choice = (key, label, options, fallback) => {
      const remembered = options.find(o => o.value === mem[key]);
      return { key, label, options, value: (remembered || options.find(o => o.value === fallback) || options[0] || {}).value ?? '' };
    };
    const fpsOptions = FPS_OPTIONS.map(f => ({ value: String(f), label: `${f} fps` }));
    let mainFps = null;

    // ---- main OBS
    if (!mainObs.status.connected) {
      add('main', 'main-connected', 'blocked', 'Main OBS not connected', mainObs.status.error || 'Is OBS open with its WebSocket server on? start.bat opens it and turns that on.');
    } else {
      add('main', 'main-connected', 'ok', 'Connected');
      const v = await videoOf(mainObs);
      mainFps = v.fps;
      const good = v.hd && FPS_OPTIONS.includes(v.fps);
      add('main', 'main-video', good ? 'ok' : 'fix', `Video: ${good ? `1920×1080, ${fpsText(v.fps)} fps` : '1920×1080 at 25, 30 or 50 fps'}`,
        good ? 'Change the frame rate here if you need to.' : `Now ${v.baseWidth}×${v.baseHeight} → ${v.outputWidth}×${v.outputHeight}, ${fpsText(v.fps)} fps.`,
        [choice('fps', 'Frame rate', fpsOptions, good ? String(v.fps) : '25')]);
      if (good) items.at(-1).choices[0].value = String(v.fps); // shows what OBS has; picking another changes it

      const live = await findLiveScene(mainObs, names.scene);
      if (live.exists) {
        add('main', 'main-live', 'ok', `Live scene "${live.name}"`, 'Already there');
        // The camera is always offered, so a different device can be picked even when one is set up.
        const vk = pick(await kindsOf(mainObs), VIDEO_KINDS);
        if (vk) {
          const cam = await findCamera(mainObs, vk, live.name);
          const opts = quick ? [] : await deviceOptions(mainObs, vk, cam?.device);
          if (cam) {
            add('main', 'main-camera', 'ok', `Camera: "${cam.name}"`, `In "${live.name}". Pick another device to change it.`, quick ? [] : [{ ...choice('camera', 'Camera / vision mixer', opts), value: cam.device }]);
            items.at(-1).source = cam.name;
          } else {
            add('main', 'main-camera', 'fix', 'Camera', `No camera in "${live.name}" yet: it will be added at the bottom of it.`, quick ? [] : [choice('camera', 'Camera / vision mixer', opts)]);
          }
        }
      } else {
        const kinds = await kindsOf(mainObs);
        const vk = pick(kinds, VIDEO_KINDS), ak = pick(kinds, AUDIO_KINDS);
        const cams = vk && !quick ? (await listDevices(mainObs, ...vk)).filter(d => !isVcam(d.value)) : [];
        const mics = ak && !quick ? await listDevices(mainObs, ...ak) : [];
        add('main', 'main-live', 'fix', `Live scene "${live.name}"`, 'Not found: it will be made with your camera and sound.', [
          choice('camera', 'Camera / vision mixer', cams.length ? cams : [{ value: '', label: 'No video devices found' }]),
          choice('sound', 'Live sound', [{ value: 'camera', label: 'From the camera above' }, ...mics.map(m => ({ ...m, value: `mic:${m.value}` })), { value: 'none', label: 'None (Desktop Audio only)' }], 'camera'),
        ]);
      }

      const sources = await overlaySources(mainObs);
      const scenesNeeding = [];
      const replayOn = !!replayObs;
      for (const scene of [live.name, replayOn ? names.scene : null].filter(Boolean)) {
        if (!live.names.includes(scene)) { scenesNeeding.push(scene); continue; }
        const items_ = await sceneItems(mainObs, scene);
        if (!items_.some(it => sources.includes(it.sourceName))) scenesNeeding.push(scene);
      }
      add('main', 'main-graphics', scenesNeeding.length ? 'fix' : 'ok', GRAPHICS_NAME,
        scenesNeeding.length ? `Browser Source (${overlayUrl}, 1920×1080) at the top of ${scenesNeeding.map(s => `"${s}"`).join(' and ')}`
          : `"${sources[0]}" in ${[live.name, replayOn ? names.scene : null].filter(Boolean).map(s => `"${s}"`).join(' and ')}`);

      // Desktop Audio is whatever the laptop plays (Windows sounds, notifications): muted, so none of it goes out.
      const desktop = await desktopAudio(mainObs);
      if (desktop) {
        const opts = [{ value: 'mute', label: 'Mute it (no Windows sounds on the stream)' }, { value: 'keep', label: 'Leave it on' }];
        const c = choice('desktopAudio', 'Desktop Audio', opts, 'mute');
        if (desktop.muted) add('main', 'main-desktop-audio', 'ok', 'Desktop Audio muted', 'Windows sounds stay off the stream.', [{ ...c, value: 'mute' }]);
        else if (mem.desktopAudio === 'keep') add('main', 'main-desktop-audio', 'ok', 'Desktop Audio on', 'Left on, as you chose.', [{ ...c, value: 'keep' }]);
        else add('main', 'main-desktop-audio', 'fix', 'Desktop Audio', "It's on, so Windows sounds (e.g. notifications) would go out on the stream.", [c]);
      }

      if (replayOn) {
        const hasScene = live.names.includes(names.scene);
        const hasPlayer = await inputExists(mainObs, names.player);
        add('main', 'main-replay', hasScene && hasPlayer ? 'ok' : 'fix', `${names.scene} scene + ${names.player}`,
          hasScene && hasPlayer ? 'Already there' : 'Media Source for the replays, with your live sound kept playing underneath');
      }
    }

    // ---- Replay OBS
    if (!replayObs) {
      add('replay', 'replay-off', 'off', 'Replays turned off', 'Turn them on in Settings → Replays to set up the Replay OBS.');
    } else if (!replayObs.status.connected) {
      add('replay', 'replay-connected', 'blocked', 'Replay OBS not connected', replayObs.status.error || 'Is the Replay OBS open? start.bat makes it, opens it and turns its WebSocket on.');
    } else {
      add('replay', 'replay-connected', 'ok', 'Connected');
      const kinds = await kindsOf(replayObs);
      const vk = pick(kinds, VIDEO_KINDS);
      const have = vk ? await findCamera(replayObs, vk) : null;
      if (have && isVcam(have.device)) {
        // one camera, shared by the main OBS through its Virtual Camera
        const opts = quick ? [] : await cleanOptions(replayObs, vk, have.device, await mainCameraIds(...vk));
        const missing = await sharingMissing();
        add('replay', 'replay-camera', missing.length ? 'fix' : 'ok', `Clean camera: "${have.name}"`,
          missing.length ? `Shared from the main OBS camera. Still needs ${missing.join(' and ')}.` : `Shared from the main OBS camera ("${SHARED_SCENE}" scene, through its Virtual Camera). Pick another device to change it.`,
          quick ? [] : [{ ...choice('cleanCamera', 'Clean feed', opts), value: have.device }]);
        items.at(-1).source = have.name;
      } else if (have) {
        const used = await mainCameraIds(...vk);
        const clash = !!have.device && used.has(have.device);
        const opts = quick ? [] : await cleanOptions(replayObs, vk, have.device, used, clash);
        if (clash) {
          // A capture device can only be open in one program: one of the two OBS shows black. A free device is
          // best; with only one camera, the main OBS shares it.
          const free = opts.filter(o => o.value && !o.disabled);
          const best = free.find(o => !isVcam(o.value)) || free[0];
          const dev = deviceLabel({ itemValue: have.device });
          const why = `Uses the same device as the main OBS (${dev}). A camera can only be open in one OBS at a time, so one of them shows black`;
          if (quick || best) {
            add('replay', 'replay-camera', 'fix', `Clean camera: "${have.name}"`,
              `${why}: ${!best || !isVcam(best.value) ? 'pick the clean feed' : 'with one camera, the main OBS can share it through its Virtual Camera'}.`,
              quick ? [] : [choice('cleanCamera', 'Clean feed', opts, best.value)]);
          } else {
            add('replay', 'replay-camera', 'blocked', `Clean camera: "${have.name}"`, `${why}. Plug in the clean feed (a second camera or capture card), then run this again. (With one camera, the main OBS shares it through its Virtual Camera, but OBS's Virtual Camera didn't show up as a camera on this PC.)`);
          }
        } else {
          add('replay', 'replay-camera', 'ok', `Clean camera: "${have.name}"`, 'Pick another device to change it.', quick ? [] : [{ ...choice('cleanCamera', 'Clean feed', opts), value: have.device }]);
        }
        items.at(-1).source = have.name;
      } else {
        const used = vk ? await mainCameraIds(...vk) : new Set();
        const cams = vk && !quick ? await cleanOptions(replayObs, vk, '', used) : [];
        const usable = cams.filter(c => c.value && !c.disabled);
        add('replay', 'replay-camera', 'fix', 'Clean camera', 'No video source yet', [
          choice('cleanCamera', 'Clean feed', cams.length ? cams : [{ value: '', label: 'No video devices found' }], (usable.find(c => !isVcam(c.value)) || usable[0])?.value),
        ]);
      }
      const b = await bufferInfo(replayObs);
      const rv = await videoOf(replayObs);
      const wantFps = mainFps && FPS_OPTIONS.includes(mainFps) ? mainFps : rv.fps;
      const problems = [];
      if (!b.enabled) problems.push('Replay Buffer not turned on');
      else if (b.seconds && b.seconds < BUFFER_SEC) problems.push(`buffer only ${b.seconds} s`);
      if (!rv.hd || rv.fps !== wantFps) problems.push(`video ${rv.outputWidth}×${rv.outputHeight}, ${fpsText(rv.fps)} fps (main OBS: ${fpsText(wantFps)})`);
      if (b.enabled && !sameFolder(b.folder, replayFolder)) problems.push(`saving to ${b.folder || '?'}`);
      if (b.enabled && b.active === false) problems.push('not running');
      const waiting = b.enabled && b.active === null && !problems.length;
      if (waiting) add('replay', 'replay-buffer', 'blocked', `Replay Buffer: ${BUFFER_SEC} s`, 'Turned on, but OBS only starts it after a restart: close the Replay OBS and open it again.');
      else add('replay', 'replay-buffer', problems.length ? 'fix' : 'ok', `Replay Buffer: ${BUFFER_SEC} s, same frame rate as the main OBS`,
        problems.length ? `${problems.join(' · ')}. Will save to ${replayFolder}.` : `Saving to ${b.folder} · running`);
    }
    return { items, toFix: items.filter(i => i.status === 'fix').length };
  }

  // ------------------------------------------------------------------ apply
  /**
   * Fix what's missing. choices: { fps, camera, sound, cleanCamera } (anything not given uses the defaults shown
   * by inspect()). Returns one result per fix; restartReplayObs / restartMainObs are true when that OBS must be
   * reopened.
   */
  async function apply(choices = {}) {
    const replayObs = getReplayObs();
    const report = await inspect();
    const values = {};
    for (const it of report.items) for (const c of it.choices) values[c.key] = choices[c.key] ?? c.value;
    // the clean feed's default can't be the camera just picked for the main OBS: another device, or share it
    if (!choices.cleanCamera && values.camera && values.cleanCamera === values.camera) {
      const free = (report.items.find(i => i.id === 'replay-camera')?.choices[0]?.options || []).filter(o => o.value && !o.disabled && o.value !== values.camera);
      values.cleanCamera = (free.find(o => !isVcam(o.value)) || free[0])?.value || values.cleanCamera;
    }
    remember(values);
    const results = [];
    let restartReplayObs = false;
    let restartMainObs = false;
    const step = async (id, label, fn) => {
      try { const message = await fn(); results.push({ id, label, ok: true, message: message || 'Done' }); }
      catch (err) { results.push({ id, label, ok: false, message: err.message }); }
    };
    const item = id => report.items.find(i => i.id === id);
    // an item that's fine but had a different option picked (e.g. another camera)
    const changed = id => { const it = item(id); return !!it && it.status === 'ok' && it.choices.some(c => values[c.key] !== c.value); };
    const names = getNames();

    // main OBS video (also when only the frame rate was changed)
    const video = item('main-video');
    if (video) {
      const fps = Number(values.fps) || 25;
      const v = await videoOf(mainObs);
      if (video.status === 'fix' || v.fps !== fps) {
        await step('main-video', 'Main OBS video', async () => {
          await mainObs.call('SetVideoSettings', { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: fps, fpsDenominator: 1 });
          return `1920×1080, ${fps} fps`;
        });
      }
    }

    let live = null;
    if (mainObs.status.connected) live = await findLiveScene(mainObs, names.scene);

    if (item('main-live')?.status === 'fix') {
      await step('main-live', `Live scene "${live.name}"`, async () => {
        const kinds = await kindsOf(mainObs);
        const vk = pick(kinds, VIDEO_KINDS), ak = pick(kinds, AUDIO_KINDS);
        await mainObs.call('CreateScene', { sceneName: live.name });
        const made = [];
        if (vk && values.camera) {
          await mainObs.call('CreateInput', { sceneName: live.name, inputName: CAMERA_NAME, inputKind: vk[0], inputSettings: { [vk[1]]: values.camera } });
          made.push(CAMERA_NAME);
        }
        if (ak && String(values.sound || '').startsWith('mic:')) {
          await mainObs.call('CreateInput', { sceneName: live.name, inputName: LIVE_SOUND_NAME, inputKind: ak[0], inputSettings: { [ak[1]]: values.sound.slice(4) } });
          made.push(LIVE_SOUND_NAME);
        }
        await mainObs.call('SetCurrentProgramScene', { sceneName: live.name });
        live = { ...live, exists: true, names: [...live.names, live.name] };
        return made.length ? `Made, with ${made.map(m => `"${m}"`).join(' and ')}` : 'Made (add your camera to it in OBS)';
      });
    }

    if (item('main-camera')?.status === 'fix' || changed('main-camera')) {
      await step('main-camera', 'Camera', async () => {
        if (!values.camera) throw new Error('No video device chosen.');
        const vk = pick(await kindsOf(mainObs), VIDEO_KINDS);
        const cur = item('main-camera');
        if (cur.status === 'ok') {
          await mainObs.call('SetInputSettings', { inputName: cur.source, inputSettings: { [vk[1]]: values.camera }, overlay: true });
          return `"${cur.source}" now uses ${deviceLabel({ itemValue: values.camera })}`;
        }
        const { sceneItemId } = await mainObs.call('CreateInput', { sceneName: live.name, inputName: CAMERA_NAME, inputKind: vk[0], inputSettings: { [vk[1]]: values.camera } });
        await mainObs.call('SetSceneItemIndex', { sceneName: live.name, sceneItemId, sceneItemIndex: 0 });
        return `"${CAMERA_NAME}" added to "${live.name}"`;
      });
    }

    if (item('main-replay')?.status === 'fix') {
      await step('main-replay', `${names.scene} scene + ${names.player}`, async () => {
        const { names: scenes } = await sceneNames(mainObs);
        if (!scenes.includes(names.scene)) await mainObs.call('CreateScene', { sceneName: names.scene });
        if (!await inputExists(mainObs, names.player)) {
          await mainObs.call('CreateInput', {
            sceneName: names.scene, inputName: names.player, inputKind: 'ffmpeg_source',
            inputSettings: { is_local_file: true, local_file: '', restart_on_activate: true, close_when_inactive: true, clear_on_media_end: false },
          });
        }
        // live sound keeps playing during replays: add the live scene's sound sources at the bottom of REPLAY
        let added = 0;
        if (live?.exists) {
          for (const sourceName of await liveAudioMissingFromReplay(mainObs, live.name, names.scene, [names.player])) {
            const { sceneItemId } = await mainObs.call('CreateSceneItem', { sceneName: names.scene, sourceName });
            await mainObs.call('SetSceneItemIndex', { sceneName: names.scene, sceneItemId, sceneItemIndex: 0 });
            added++;
          }
        }
        return `Made${added ? `, with ${added} live sound source${added > 1 ? 's' : ''} underneath` : ''}`;
      });
    }

    if (item('main-graphics')?.status === 'fix') {
      await step('main-graphics', GRAPHICS_NAME, async () => {
        const { names: scenes } = await sceneNames(mainObs);
        let sources = await overlaySources(mainObs);
        const targets = [live?.name, item('main-replay') ? names.scene : null].filter(s => s && scenes.includes(s));
        const placed = [];
        for (const scene of targets) {
          const items_ = await sceneItems(mainObs, scene);
          if (items_.some(it => sources.includes(it.sourceName))) continue;
          let sceneItemId;
          if (!sources.length) {
            ({ sceneItemId } = await mainObs.call('CreateInput', {
              sceneName: scene, inputName: GRAPHICS_NAME, inputKind: 'browser_source',
              inputSettings: { url: overlayUrl, width: 1920, height: 1080, shutdown: false, restart_when_active: false, reroute_audio: false },
            }));
            sources = [GRAPHICS_NAME];
          } else {
            ({ sceneItemId } = await mainObs.call('CreateSceneItem', { sceneName: scene, sourceName: sources[0] }));
          }
          const count = (await sceneItems(mainObs, scene)).length;
          await mainObs.call('SetSceneItemIndex', { sceneName: scene, sceneItemId, sceneItemIndex: Math.max(0, count - 1) });
          placed.push(`"${scene}"`);
        }
        return placed.length ? `Added at the top of ${placed.join(' and ')}` : 'Nothing needed adding';
      });
    }

    const da = item('main-desktop-audio');
    if (da && (da.status === 'fix' || changed('main-desktop-audio'))) {
      await step('main-desktop-audio', 'Desktop Audio', async () => {
        const d = await desktopAudio(mainObs);
        if (!d) return 'Turned off in OBS already';
        const mute = values.desktopAudio !== 'keep';
        await mainObs.call('SetInputMute', { inputName: d.name, inputMuted: mute });
        return mute ? 'Muted' : 'Left on';
      });
    }

    if (replayObs && (item('replay-camera')?.status === 'fix' || changed('replay-camera'))) {
      await step('replay-camera', 'Clean camera', async () => {
        if (!values.cleanCamera) throw new Error('No video device chosen.');
        const vk = pick(await kindsOf(replayObs), VIDEO_KINDS);
        if (!vk) throw new Error('This OBS has no video capture source type.');
        if ((await mainCameraIds(...vk)).has(values.cleanCamera)) throw new Error('That device is already used by the main OBS. A capture device can only be open in one OBS at a time: pick the clean feed.');
        const shared = isVcam(values.cleanCamera);
        let note = '';
        if (shared) {
          const cam = await shareCamera();
          note = `, shared from the main OBS ("${cam}" in the "${SHARED_SCENE}" scene, through its Virtual Camera)`;
          if (mainVcamScene && mainVcamScene() !== SHARED_SCENE) {
            restartMainObs = true;
            note += '. Close OBS and open start.bat to finish: OBS only picks up what its Virtual Camera sends when it starts';
          }
        }
        remember({ sharedCamera: shared });
        const what = shared ? 'the main OBS camera' : deviceLabel({ itemValue: values.cleanCamera });
        const cur = item('replay-camera');
        if (cur.source) {
          let old = '';
          try { old = String((await replayObs.call('GetInputSettings', { inputName: cur.source })).inputSettings?.[vk[1]] || ''); } catch {}
          await replayObs.call('SetInputSettings', { inputName: cur.source, inputSettings: { [vk[1]]: values.cleanCamera }, overlay: true });
          if (old && old !== values.cleanCamera) await reopenMainCamera(old, vk);
          return `"${cur.source}" now uses ${what}${note}`;
        }
        const { program } = await sceneNames(replayObs);
        await replayObs.call('CreateInput', { sceneName: program, inputName: CLEAN_NAME, inputKind: vk[0], inputSettings: { [vk[1]]: values.cleanCamera } });
        return `Added to "${program}"${shared ? '' : ` (${what})`}${note}`;
      });
    }

    if (replayObs && item('replay-buffer')?.status === 'fix') {
      await step('replay-buffer', 'Replay Buffer', async () => {
        const done = [];
        const b = await bufferInfo(replayObs);
        const rv = await videoOf(replayObs);
        const main = mainObs.status.connected ? await videoOf(mainObs) : null;
        const fps = main && FPS_OPTIONS.includes(main.fps) ? main.fps : (FPS_OPTIONS.includes(rv.fps) ? rv.fps : Number(values.fps) || 25);
        const videoWrong = !rv.hd || rv.fps !== fps;
        const folderWrong = !sameFolder(b.folder, replayFolder);
        // video settings and the save folder only change while the buffer is stopped
        if ((videoWrong || folderWrong) && b.active) {
          await replayObs.call('StopReplayBuffer');
          await waitFor(async () => !(await bufferInfo(replayObs)).active, 5000);
        }
        if (folderWrong) {
          try { fs.mkdirSync(replayFolder, { recursive: true }); } catch {}
          await replayObs.call('SetProfileParameter', { parameterCategory: b.cat, parameterName: b.mode === 'Advanced' ? 'RecFilePath' : 'FilePath', parameterValue: replayFolder });
          done.push(`saving to ${replayFolder}`);
        }
        if (videoWrong) {
          await replayObs.call('SetVideoSettings', { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: fps, fpsDenominator: 1 });
          done.push(`video 1920×1080, ${fps} fps`);
        }
        if (!b.enabled || (b.seconds && b.seconds < BUFFER_SEC)) {
          await replayObs.call('SetProfileParameter', { parameterCategory: b.cat, parameterName: 'RecRB', parameterValue: 'true' });
          await replayObs.call('SetProfileParameter', { parameterCategory: b.cat, parameterName: 'RecRBTime', parameterValue: String(BUFFER_SEC) });
          // OBS only reads these when it starts, so a buffer that wasn't on needs the Replay OBS reopened.
          if (!b.enabled) restartReplayObs = true;
          done.push(`buffer ${BUFFER_SEC} s`);
        }
        if (!restartReplayObs) {
          try { await replayObs.call('StartReplayBuffer'); done.push('started'); } catch (err) { if (!/active|already/i.test(err.message)) throw err; }
        }
        return done.join(', ') + (restartReplayObs ? '. Close and reopen the Replay OBS to finish.' : '');
      });
    }

    return { results, restartReplayObs, restartMainObs, fixed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length };
  }

  return { inspect, apply, deviceWatch };
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); }
  return false;
}
