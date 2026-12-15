// Stream health: is the main OBS live and recording, and is it coping? Polled every 2 seconds while OBS is
// connected, and sent to the dock (the strip at the top). Dropped frames are counted over the last 30 seconds,
// so an old hiccup doesn't keep the warning on for the rest of the match.
import { EventEmitter } from 'node:events';

const POLL_MS = 2000;
const WINDOW = 15; // samples kept: 15 × 2 s = 30 s

// When to warn (amber) and when it's bad (red)
export const LIMITS = {
  droppedWarn: 1, droppedBad: 5,  // % of frames dropped (network, encoder or render) over the last 30 s
  cpuWarn: 85,                    // % CPU used by OBS
  diskWarnMB: 10 * 1024,          // free space where recordings go, while recording
  diskBadMB: 2 * 1024,
};

const pct = (skipped, total) => (total > 0 ? (100 * skipped) / total : 0);

/** Turn two raw readings (now and ~30 s ago) into what the dock shows. Exported for the tests. */
export function summarise(now, old, targetFps) {
  const s = now.stream || {}, r = now.record || {}, st = now.stats || {};
  const os = old?.stream || {}, ost = old?.stats || {};
  const secs = old ? (now.at - old.at) / 1000 : 0;
  const delta = (a, b, k) => Math.max(0, (a?.[k] || 0) - (b?.[k] || 0));
  // Counters reset when a stream starts again: only compare within one run
  const sameRun = old && os.outputActive && s.outputActive && (s.outputTotalFrames || 0) >= (os.outputTotalFrames || 0);
  const network = sameRun ? pct(delta(s, os, 'outputSkippedFrames'), delta(s, os, 'outputTotalFrames')) : 0;
  const encoder = old ? pct(delta(st, ost, 'outputSkippedFrames'), delta(st, ost, 'outputTotalFrames')) : 0;
  const render = old ? pct(delta(st, ost, 'renderSkippedFrames'), delta(st, ost, 'renderTotalFrames')) : 0;
  const kbps = sameRun && secs > 0 ? Math.round((delta(s, os, 'outputBytes') * 8) / 1000 / secs) : null;

  const health = {
    stream: { active: !!s.outputActive, reconnecting: !!s.outputReconnecting, timecode: s.outputActive ? s.outputTimecode || null : null, kbps, dropped: round(network) },
    record: { active: !!r.outputActive, paused: !!r.outputPaused, timecode: r.outputActive ? r.outputTimecode || null : null },
    cpu: st.cpuUsage != null ? Math.round(st.cpuUsage) : null,
    fps: st.activeFps != null ? Math.round(st.activeFps * 10) / 10 : null,
    targetFps: targetFps || null,
    encoderDropped: round(encoder),
    renderDropped: round(render),
    diskMB: st.availableDiskSpace != null ? Math.round(st.availableDiskSpace) : null,
    problems: [],
    level: 'ok',
  };

  const flag = (bad, text) => { health.problems.push({ bad, text }); };
  if (health.stream.reconnecting) flag(true, 'Stream reconnecting: the internet connection dropped');
  for (const [v, what] of [[network, 'by the internet connection'], [encoder, 'by the encoder (PC too busy)'], [render, 'while drawing the picture (graphics card too busy)']]) {
    if (v >= LIMITS.droppedWarn) flag(v >= LIMITS.droppedBad, `${round(v)}% of frames dropped ${what}`);
  }
  if (health.cpu != null && health.cpu >= LIMITS.cpuWarn) flag(false, `OBS is using ${health.cpu}% of the CPU`);
  if (targetFps && health.fps != null && (s.outputActive || r.outputActive) && health.fps < targetFps * 0.9) flag(false, `Running at ${health.fps} fps instead of ${targetFps}`);
  if (r.outputActive && health.diskMB != null && health.diskMB < LIMITS.diskWarnMB) flag(health.diskMB < LIMITS.diskBadMB, `Only ${gb(health.diskMB)} free for the recording`);
  health.level = health.problems.some(p => p.bad) ? 'bad' : health.problems.length ? 'warn' : 'ok';
  return health;
}
const round = v => Math.round(v * 10) / 10;
const gb = mb => (mb >= 10240 ? `${Math.round(mb / 1024)} GB` : `${(mb / 1024).toFixed(1)} GB`);

export class StreamHealth extends EventEmitter {
  /** @param {{obs: import('./obs.js').ObsLink, pollMs?: number}} o */
  constructor({ obs, pollMs = POLL_MS }) {
    super();
    this.obs = obs;
    this.pollMs = pollMs;
    this.samples = [];
    this.targetFps = null;
    this.status = null; // null until OBS answers
    this.timer = null;
    obs.on('connected', () => { this.samples = []; this.targetFps = null; });
    obs.on('disconnected', () => this.set(null));
  }

  start() { if (!this.timer) this.timer = setInterval(() => this.poll().catch(() => {}), this.pollMs); }
  stop() { clearInterval(this.timer); this.timer = null; }

  set(status) {
    if (JSON.stringify(status) === JSON.stringify(this.status)) return;
    this.status = status;
    this.emit('change', status);
  }

  async poll() {
    if (!this.obs.status.connected) { this.set(null); return; }
    if (this.targetFps == null) {
      try { const v = await this.obs.call('GetVideoSettings'); this.targetFps = v.fpsDenominator ? Math.round((v.fpsNumerator / v.fpsDenominator) * 100) / 100 : 0; } catch {}
    }
    const get = r => this.obs.call(r).catch(() => ({}));
    const [stream, record, stats] = await Promise.all([get('GetStreamStatus'), get('GetRecordStatus'), get('GetStats')]);
    const sample = { at: Date.now(), stream, record, stats };
    this.samples.push(sample);
    if (this.samples.length > WINDOW + 1) this.samples.shift();
    this.set(summarise(sample, this.samples.length > 1 ? this.samples[0] : null, this.targetFps));
  }
}
