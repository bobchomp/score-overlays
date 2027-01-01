// Sound (the dock's Sound tab, and the Sound box on the Live tab): every source with sound in the main OBS, with
// its level meter, volume, mute, headphones (monitoring) and delay; warnings (silence while live, clipping, all
// muted); "Always on" camera sound; and lowering the live sound while a replay plays.
//
// "Always on": a camera's sound normally goes when the camera is hidden (OBS only plays what's in the picture).
// Cameras set to Always on are put in a scene of their own ("Always-on sound"), which sits in the live scene far
// outside the picture: OBS keeps playing their sound, and the live scene's cameras aren't touched. A source's sound
// plays once however many scenes it's in, so nothing doubles up.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';
import { ADVERT_PLAYER } from './adverts.js';

export const ALWAYS_SCENE = 'Always-on sound';
export const DIP_FILTER = 'Replay dip'; // a Gain filter on the live sound, on while a replay plays
const OFF_X = -20000;                  // where the Always-on scene sits in the live scene (far outside the picture)
const POLL_MS = 2000;
const METER_MS = 100;                  // meters to the dock: 10 a second
const SILENT_DB = -50;                 // quieter than this counts as silence
const SILENCE_MS = 10000;
const CLIP_SHOW_MS = 15000;            // a clip keeps its warning up this long
const NO_SOUND_KINDS = new Set([
  'browser_source', 'image_source', 'color_source', 'color_source_v2', 'color_source_v3', 'slideshow', 'slideshow_v2',
  'text_gdiplus', 'text_gdiplus_v2', 'text_gdiplus_v3', 'text_ft2_source', 'text_ft2_source_v2', 'monitor_capture',
  'display_capture', 'xshm_input', 'screen_capture',
]);
const KIND_LABELS = {
  wasapi_input_capture: 'Mic', wasapi_output_capture: 'Desktop sound', wasapi_process_output_capture: 'App sound',
  coreaudio_input_capture: 'Mic', coreaudio_output_capture: 'Desktop sound', pulse_input_capture: 'Mic', pulse_output_capture: 'Desktop sound',
  ffmpeg_source: 'Media', vlc_source: 'Media', dshow_input: 'Camera', srt_link_camera: 'SRT Link', ndi_source: 'NDI', 'decklink-input': 'DeckLink',
};
export const MODES = ['picture', 'always', 'off'];
export const DEFAULT_SETTINGS = {
  modes: {},                                            // camera name → 'picture' | 'always' | 'off'
  except: {},                                           // Always-on camera → cameras that silence it while they're on air
  warnings: { silence: true, clipping: true, muted: true },
  duck: { on: false, level: 30 },                       // live sound while a replay plays, in %
};

const toDb = mul => (mul > 0 ? Math.max(-100, 20 * Math.log10(mul)) : -100);
const round1 = n => Math.round(n * 10) / 10;
/** OBS's "% of full" (as the Replays volume uses) → the Gain filter's dB. 0% → -60 dB (as good as silent). */
export const percentToDb = p => (p <= 0 ? -60 : Math.max(-60, round1(20 * Math.log10(p / 100))));

/**
 * The warnings, from what's known now (pure, for tests).
 * s: { live, liveSince, lastLoud, now, sources:[{name, muted, replay}], clips: Map(name → [times]), warnings settings }
 */
export function soundWarnings({ live, liveSince, lastLoud, now, sources, clips, settings }) {
  const out = [];
  const w = settings?.warnings || {};
  if (w.silence !== false && live && sources.length) {
    const quietFor = now - Math.max(lastLoud || 0, liveSince || 0);
    if (quietFor > SILENCE_MS) out.push({ id: 'silence', text: `No sound going out for ${Math.round(quietFor / 1000)} seconds` });
  }
  if (w.muted !== false && live) {
    const live_ = sources.filter(s => !s.replay && !s.advert);
    if (live_.length && live_.every(s => s.muted)) out.push({ id: 'muted', text: 'All your live sound is muted' });
  }
  if (w.clipping !== false) {
    for (const [name, times] of clips) {
      const recent = times.filter(t => now - t < 60000);
      if (recent.length && now - recent[recent.length - 1] < CLIP_SHOW_MS) {
        out.push({ id: 'clip', source: name, count: recent.length, text: `${name} is clipping (too loud, it distorts): turn it down a little` });
      }
    }
  }
  return out;
}

export class Sound extends EventEmitter {
  /**
   * @param {{obs: import('./obs.js').ObsLink, cameras?: import('./cameras.js').Cameras, replays?: () => any,
   *   streamLive?: () => boolean, file?: string|null, pollMs?: number}} o
   */
  constructor({ obs, cameras = null, replays = () => null, streamLive = () => false, file = path.join(DATA_DIR, 'sound.json'), pollMs = POLL_MS }) {
    super();
    this.obs = obs;
    this.cameras = cameras;
    this.replays = replays;
    this.streamLive = streamLive;
    this.file = file;
    this.pollMs = pollMs;
    const saved = file ? readJson(file, {}) || {} : {};
    this.settings = {
      modes: { ...(saved.modes || {}) },
      except: { ...(saved.except || {}) },
      warnings: { ...DEFAULT_SETTINGS.warnings, ...(saved.warnings || {}) },
      duck: { ...DEFAULT_SETTINGS.duck, ...(saved.duck || {}) },
    };
    this.sources = null;        // [{...}] or null when OBS isn't connected
    this.levels = {};           // source name → [peak dB, level dB]
    this.clips = new Map();     // source name → clip times (last minute)
    this.warnings = [];
    this.lastLoud = 0;
    this.liveSince = 0;
    this.ducked = false;
    this.timer = null;
    this.busy = false;
    this.again = false;
    this.meterTimer = null;
    this.lastStatus = '';

    obs.on('connected', () => { this.ducked = false; this.undipAll().finally(() => this.refresh()); });
    obs.on('disconnected', () => { this.sources = null; this.levels = {}; this.changed(); });
    const soon = () => { clearTimeout(this.soonTimer); this.soonTimer = setTimeout(() => this.refresh(), 150); };
    for (const ev of ['InputVolumeChanged', 'InputMuteStateChanged', 'InputCreated', 'InputRemoved', 'InputNameChanged',
      'InputAudioSyncOffsetChanged', 'InputAudioMonitorTypeChanged', 'SceneItemCreated', 'SceneItemRemoved', 'SceneItemEnableStateChanged',
      'CurrentProgramSceneChanged']) obs.obs?.on?.(ev, soon);
    obs.obs?.on?.('InputVolumeMeters', d => this.onMeters(d?.inputs || []));
    cameras?.on?.('list', soon);
  }

  get scene() { return this.obs.config?.mainScene || 'Main'; }

  start() { if (!this.timer) this.timer = setInterval(() => { this.refresh(); this.checkWarnings(); }, this.pollMs); }
  stop() { clearInterval(this.timer); this.timer = null; clearTimeout(this.soonTimer); clearTimeout(this.meterTimer); }

  status() {
    return { connected: !!this.sources, sources: this.sources || [], settings: this.settings, warnings: this.warnings };
  }

  changed() {
    const s = JSON.stringify(this.status());
    if (s === this.lastStatus) return;
    this.lastStatus = s;
    this.emit('change', this.status());
  }

  save() {
    if (!this.file) return;
    try { writeJsonAtomic(this.file, this.settings); } catch (err) { console.warn('[sound] could not save the settings:', err.message); }
  }

  replayPlayers() {
    const n = this.replays()?.settings?.names || {};
    return new Set([n.player || 'Replay Player', n.playerB].filter(Boolean));
  }

  // ------------------------------------------------------------------ reading OBS
  async refresh() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      if (!this.obs.status.connected) { this.sources = null; return; }
      await this.ensureAlways();
      this.sources = await this.read();
      this.checkWarnings();
    } catch (err) {
      if (this.obs.status.connected) console.warn('[sound] could not read the sound sources:', err.message);
    } finally {
      this.busy = false;
      this.changed();
      if (this.again) { this.again = false; setTimeout(() => this.refresh(), 0); }
    }
  }

  async read() {
    const call = (t, d) => this.obs.call(t, d);
    const inputs = (await call('GetInputList')).inputs || [];
    let special = {};
    try { special = await call('GetSpecialInputs'); } catch {}
    const specials = new Set(Object.values(special || {}).filter(Boolean));
    let inMain = new Set();
    try { inMain = new Set(((await call('GetSceneItemList', { sceneName: this.scene })).sceneItems || []).map(it => it.sourceName)); } catch {}
    const players = this.replayPlayers();
    const camList = this.cameras?.list || [];
    const camIndex = new Map(camList.map((c, i) => [c.name, i]));
    const hiddenCam = this.cameras?.replaced; // the camera the test video stands in for: left out, like on the Cameras card

    const out = [];
    for (const i of inputs) {
      const name = i.inputName;
      if (NO_SOUND_KINDS.has(i.inputKind) || name === hiddenCam) continue;
      const isCam = camIndex.has(name), isSpecial = specials.has(name), isReplay = players.has(name), isAdvert = name === ADVERT_PLAYER;
      if (!isCam && !isSpecial && !isReplay && !isAdvert && !inMain.has(name)) continue; // not used in the live scene
      let vol;
      try { vol = await call('GetInputVolume', { inputName: name }); } catch { continue; } // no sound at all
      const [mute, mon, sync, act] = await Promise.all([
        call('GetInputMute', { inputName: name }).catch(() => ({})),
        call('GetInputAudioMonitorType', { inputName: name }).catch(() => ({})),
        call('GetInputAudioSyncOffset', { inputName: name }).catch(() => ({})),
        isSpecial ? Promise.resolve({ videoActive: true }) : call('GetSourceActive', { sourceName: name }).catch(() => ({})),
      ]);
      const cam = isCam ? camList[camIndex.get(name)] : null;
      const muted = !!mute.inputMuted;
      out.push({
        name,
        kind: i.inputKind,
        label: isReplay ? 'Replays' : isAdvert ? 'Adverts (heard while they play)' : isSpecial ? 'OBS Settings › Audio' : cam ? cam.label : KIND_LABELS[i.inputKind] || 'Sound',
        camera: isCam, number: isCam ? camIndex.get(name) + 1 : null, onAir: !!cam?.on, delaySec: cam?.delaySec ?? null,
        mode: isCam ? (MODES.includes(this.settings.modes[name]) ? this.settings.modes[name] : 'picture') : null,
        special: isSpecial, replay: isReplay, advert: isAdvert,
        muted, db: round1(Number(vol.inputVolumeDb ?? toDb(vol.inputVolumeMul ?? 1))),
        monitor: mon.monitorType && mon.monitorType !== 'OBS_MONITORING_TYPE_NONE',
        syncMs: Number(sync.inputAudioSyncOffset) || 0,
        heard: !muted && !!act.videoActive,
      });
    }
    const rank = s => (s.camera ? s.number : s.special ? 1000 : s.replay ? 2000 : s.advert ? 2500 : 500);
    return out.sort((a, b) => rank(a) - rank(b));
  }

  // ------------------------------------------------------------------ meters and warnings
  onMeters(inputs) {
    const now = Date.now();
    const heard = new Set((this.sources || []).filter(s => s.heard).map(s => s.name));
    for (const i of inputs) {
      const ch = i.inputLevelsMul || [];
      const peak = Math.max(0, ...ch.map(c => Number(c?.[1]) || 0));
      const mag = Math.max(0, ...ch.map(c => Number(c?.[0]) || 0));
      this.levels[i.inputName] = [round1(toDb(peak)), round1(toDb(mag))];
      if (heard.has(i.inputName) && toDb(peak) > SILENT_DB) this.lastLoud = now;
      if (peak >= 0.999) {
        const t = this.clips.get(i.inputName) || [];
        if (!t.length || now - t[t.length - 1] > 500) t.push(now);
        this.clips.set(i.inputName, t.filter(x => now - x < 60000));
      }
    }
    if (!this.meterTimer) {
      this.meterTimer = setTimeout(() => { this.meterTimer = null; this.emit('meters', this.levels); }, METER_MS);
    }
  }

  checkWarnings() {
    const now = Date.now();
    const live = !!this.streamLive();
    if (live && !this.liveSince) this.liveSince = now;
    if (!live) this.liveSince = 0;
    for (const [k, t] of this.clips) { const keep = t.filter(x => now - x < 60000); if (keep.length) this.clips.set(k, keep); else this.clips.delete(k); }
    this.warnings = this.sources ? soundWarnings({ live, liveSince: this.liveSince, lastLoud: this.lastLoud, now, sources: this.sources, clips: this.clips, settings: this.settings }) : [];
    this.changed();
  }

  // ------------------------------------------------------------------ Always on
  async ensureAlways() {
    const cams = new Set((this.cameras?.list || []).map(c => c.name));
    const want = [...cams].filter(n => this.settings.modes[n] === 'always');
    // "Always on, except while camera X is on air": hidden in the Always-on scene (so silent) while one of those is on
    const onAir = new Set((this.cameras?.list || []).filter(c => c.on).map(c => c.name));
    const heardNow = n => !(this.settings.except[n] || []).some(x => onAir.has(x));
    const call = (t, d) => this.obs.call(t, d);
    const scenes = ((await call('GetSceneList')).scenes || []).map(s => s.sceneName);
    if (!want.length) {
      if (scenes.includes(ALWAYS_SCENE)) await call('RemoveScene', { sceneName: ALWAYS_SCENE }).catch(() => {});
      return;
    }
    if (!scenes.includes(ALWAYS_SCENE)) await call('CreateScene', { sceneName: ALWAYS_SCENE });
    const items = (await call('GetSceneItemList', { sceneName: ALWAYS_SCENE })).sceneItems || [];
    for (const it of items) if (!want.includes(it.sourceName)) await call('RemoveSceneItem', { sceneName: ALWAYS_SCENE, sceneItemId: it.sceneItemId }).catch(() => {});
    for (const n of want) {
      const it = items.find(x => x.sourceName === n);
      if (!it) await call('CreateSceneItem', { sceneName: ALWAYS_SCENE, sourceName: n, sceneItemEnabled: heardNow(n) }).catch(() => {});
      else if (it.sceneItemEnabled !== heardNow(n)) await call('SetSceneItemEnabled', { sceneName: ALWAYS_SCENE, sceneItemId: it.sceneItemId, sceneItemEnabled: heardNow(n) }).catch(() => {});
    }
    // in the live scene, far outside the picture (added hidden, moved, then shown: it never flashes on screen)
    const id = await call('GetSceneItemId', { sceneName: this.scene, sourceName: ALWAYS_SCENE }).then(r => r.sceneItemId, () => null);
    if (id == null) {
      const { sceneItemId } = await call('CreateSceneItem', { sceneName: this.scene, sourceName: ALWAYS_SCENE, sceneItemEnabled: false });
      await call('SetSceneItemTransform', { sceneName: this.scene, sceneItemId, sceneItemTransform: { positionX: OFF_X, positionY: OFF_X } });
      await call('SetSceneItemIndex', { sceneName: this.scene, sceneItemId, sceneItemIndex: 0 });
      await call('SetSceneItemLocked', { sceneName: this.scene, sceneItemId, sceneItemLocked: true }).catch(() => {});
      await call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId, sceneItemEnabled: true });
    } else {
      await call('SetSceneItemEnabled', { sceneName: this.scene, sceneItemId: id, sceneItemEnabled: true }).catch(() => {});
    }
  }

  // ------------------------------------------------------------------ lowering the live sound during replays
  /** Called when the replay status changes: the live sound goes down while a replay plays, back up after. */
  async replayPlaying(playing, force = false) {
    const want = !!playing && !!this.settings.duck.on;
    if (want === this.ducked && !force) return;
    this.ducked = want;
    const db = percentToDb(Number(this.settings.duck.level));
    for (const s of (this.sources || []).filter(x => !x.replay)) {
      try {
        if (want) {
          await this.obs.call('SetSourceFilterSettings', { sourceName: s.name, filterName: DIP_FILTER, filterSettings: { db }, overlay: true })
            .catch(() => this.obs.call('CreateSourceFilter', { sourceName: s.name, filterName: DIP_FILTER, filterKind: 'gain_filter', filterSettings: { db } }));
        }
        await this.obs.call('SetSourceFilterEnabled', { sourceName: s.name, filterName: DIP_FILTER, filterEnabled: want });
      } catch {}
    }
  }

  /** On connecting: a dip left on (e.g. the app stopped during a replay) is turned off. */
  async undipAll() {
    try {
      const inputs = (await this.obs.call('GetInputList')).inputs || [];
      await Promise.all(inputs.map(i => this.obs.call('SetSourceFilterEnabled', { sourceName: i.inputName, filterName: DIP_FILTER, filterEnabled: false }).catch(() => {})));
    } catch {}
  }

  // ------------------------------------------------------------------ the dock's buttons
  /**
   * Sound settings from a backup. Camera settings go by OBS source name, so only sources with the same name here
   * are affected; the others keep this PC's settings.
   */
  importSettings(s = {}) {
    const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    for (const [name, mode] of Object.entries(obj(s.modes))) if (MODES.includes(mode) && mode !== 'picture') this.settings.modes[name] = mode;
    for (const [name, list] of Object.entries(obj(s.except))) if (Array.isArray(list)) this.settings.except[name] = list.map(String);
    for (const k of Object.keys(DEFAULT_SETTINGS.warnings)) if (k in obj(s.warnings)) this.settings.warnings[k] = !!s.warnings[k];
    const d = obj(s.duck);
    if ('on' in d) this.settings.duck.on = !!d.on;
    if ('level' in d) this.settings.duck.level = Math.max(0, Math.min(100, Math.round(Number(d.level) || 0)));
    this.save();
    this.refresh?.().catch?.(() => {});
  }

  async command(m = {}) {
    if (!this.obs.status.connected) throw new Error('OBS is not connected');
    const src = (this.sources || []).find(s => s.name === m.name);
    const need = () => { if (!src) throw new Error(`"${m.name}" isn't a sound source in OBS any more`); };
    switch (m.op) {
      case 'volume': {
        need();
        const db = Math.max(-100, Math.min(0, Number(m.db)));
        if (!Number.isFinite(db)) throw new Error('No volume given');
        await this.obs.call('SetInputVolume', { inputName: src.name, inputVolumeDb: db });
        break;
      }
      case 'mute':
        need();
        await this.obs.call('SetInputMute', { inputName: src.name, inputMuted: !!m.on });
        break;
      case 'monitor':
        need();
        await this.obs.call('SetInputAudioMonitorType', { inputName: src.name, monitorType: m.on ? 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' : 'OBS_MONITORING_TYPE_NONE' });
        break;
      case 'sync': {
        need();
        const ms = Math.round(Math.max(-950, Math.min(20000, Number(m.ms) || 0)));
        await this.obs.call('SetInputAudioSyncOffset', { inputName: src.name, inputAudioSyncOffset: ms });
        break;
      }
      case 'mode': {
        need();
        if (!src.camera) throw new Error('Only cameras have a sound setting');
        if (!MODES.includes(m.mode)) throw new Error('Unknown sound setting');
        const was = src.mode;
        this.settings.modes = { ...this.settings.modes, [src.name]: m.mode };
        if (m.mode === 'picture') delete this.settings.modes[src.name];
        this.save();
        if (m.mode === 'off') await this.obs.call('SetInputMute', { inputName: src.name, inputMuted: true });
        else if (was === 'off') await this.obs.call('SetInputMute', { inputName: src.name, inputMuted: false });
        break;
      }
      case 'except': {
        need();
        if (!src.camera) throw new Error('Only cameras have a sound setting');
        const cams = new Set((this.cameras?.list || []).map(c => c.name));
        const list = [...new Set((Array.isArray(m.cameras) ? m.cameras : []).map(String))].filter(n => n !== src.name && cams.has(n));
        this.settings.except = { ...this.settings.except, [src.name]: list };
        if (!list.length) delete this.settings.except[src.name];
        this.save();
        break;
      }
      case 'settings': {
        const w = m.warnings || {}, d = m.duck || {};
        for (const k of Object.keys(DEFAULT_SETTINGS.warnings)) if (k in w) this.settings.warnings[k] = !!w[k];
        if ('on' in d) this.settings.duck.on = !!d.on;
        if ('level' in d) this.settings.duck.level = Math.max(0, Math.min(100, Math.round(Number(d.level) || 0)));
        this.save();
        // a replay on air now: the new level (or on/off) applies straight away
        if (this.ducked || this.replays()?.status?.playing) await this.replayPlaying(!!this.replays()?.status?.playing, true);
        this.checkWarnings();
        break;
      }
      default: throw new Error('Unknown sound request');
    }
    await this.refresh();
    return this.status();
  }
}
