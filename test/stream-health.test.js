import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { summarise, StreamHealth } from '../server/stream-health.js';

const sample = (at, { stream = {}, record = {}, stats = {} } = {}) => ({ at, stream, record, stats });
const live = (frames, skipped, bytes, extra = {}) => ({ outputActive: true, outputTimecode: '01:02:03.400', outputTotalFrames: frames, outputSkippedFrames: skipped, outputBytes: bytes, ...extra });
const stats = (o = {}) => ({ cpuUsage: 12.4, activeFps: 50, availableDiskSpace: 200000, renderTotalFrames: 0, renderSkippedFrames: 0, outputTotalFrames: 0, outputSkippedFrames: 0, ...o });

test('all good: live, upload speed, nothing dropped', () => {
  const old = sample(0, { stream: live(0, 0, 0), stats: stats() });
  const now = sample(30000, { stream: live(1500, 0, 22_500_000), record: { outputActive: true, outputTimecode: '00:40:00.000' }, stats: stats({ renderTotalFrames: 1500, outputTotalFrames: 1500 }) });
  const h = summarise(now, old, 50);
  assert.equal(h.level, 'ok');
  assert.deepEqual(h.problems, []);
  assert.equal(h.stream.active, true);
  assert.equal(h.stream.timecode, '01:02:03.400');
  assert.equal(h.stream.kbps, 6000, '22.5 MB in 30 s = 6 Mb/s');
  assert.equal(h.record.active, true);
  assert.equal(h.fps, 50);
  assert.equal(h.cpu, 12);
});

test('dropped frames over the last 30 s: amber from 1%, red from 5%, and each cause is named', () => {
  const old = sample(0, { stream: live(10000, 500, 0), stats: stats({ renderTotalFrames: 10000, outputTotalFrames: 10000 }) });
  const warn = summarise(sample(30000, { stream: live(11500, 520, 0), stats: stats({ renderTotalFrames: 11500, outputTotalFrames: 11500 }) }), old, 50);
  assert.equal(warn.level, 'warn', 'the 500 dropped earlier in the match do not count');
  assert.equal(warn.stream.dropped, 1.3);
  assert.match(warn.problems[0].text, /1\.3% of frames dropped by the internet connection/);

  const bad = summarise(sample(30000, { stream: live(11500, 500, 0), stats: stats({ renderTotalFrames: 11500, renderSkippedFrames: 150, outputTotalFrames: 11500 }) }), old, 50);
  assert.equal(bad.level, 'bad');
  assert.match(bad.problems[0].text, /10% of frames dropped while drawing the picture/);
});

test('reconnecting is red; low frame rate, busy CPU and a filling disk are flagged', () => {
  const now = sample(2000, {
    stream: live(100, 0, 0, { outputReconnecting: true }),
    record: { outputActive: true },
    stats: stats({ cpuUsage: 92, activeFps: 38, availableDiskSpace: 1500 }),
  });
  const h = summarise(now, null, 50);
  assert.equal(h.level, 'bad');
  const texts = h.problems.map(p => p.text).join(' | ');
  assert.match(texts, /reconnecting/);
  assert.match(texts, /92% of the CPU/);
  assert.match(texts, /38 fps instead of 50/);
  assert.match(texts, /Only 1\.5 GB free/);
});

test('a stream started again (counters reset) is not counted as dropped frames', () => {
  const old = sample(0, { stream: live(90000, 10, 9e9), stats: stats() });
  const h = summarise(sample(30000, { stream: live(100, 0, 1000), stats: stats() }), old, 50);
  assert.equal(h.stream.dropped, 0);
  assert.equal(h.stream.kbps, null);
  assert.equal(h.level, 'ok');
});

test('polling: nothing while OBS is away, readings once it answers', async () => {
  const obs = new EventEmitter();
  obs.status = { connected: false };
  obs.call = async r => ({ GetVideoSettings: { fpsNumerator: 50, fpsDenominator: 1 }, GetStreamStatus: { outputActive: false }, GetRecordStatus: { outputActive: true, outputTimecode: '00:00:05.000' }, GetStats: stats() })[r];
  const sh = new StreamHealth({ obs });
  const seen = [];
  sh.on('change', s => seen.push(s));
  await sh.poll();
  assert.equal(sh.status, null);
  obs.status.connected = true;
  obs.emit('connected');
  await sh.poll();
  assert.equal(sh.status.record.active, true);
  assert.equal(sh.status.targetFps, 50);
  obs.status.connected = false;
  obs.emit('disconnected');
  assert.equal(sh.status, null);
  assert.equal(seen.length, 2);
});
