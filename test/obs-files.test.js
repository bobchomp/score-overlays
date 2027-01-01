import { test } from 'node:test';
import assert from 'node:assert/strict';
import { websocketPlan, iniGet, iniSet, replayProfile, pickEncoder, mainProfilePlan, applyProfileChanges, pointMissingClips } from '../scripts/obs-files.js';

test('WebSocket: an OBS that already has it on is left alone, and .env follows OBS', () => {
  const p = websocketPlan({ server_enabled: true, server_port: 4460, auth_required: true, server_password: 'fromObs' }, { port: 4455, password: 'old' });
  assert.deepEqual(p, { needsWrite: false, port: 4460, password: 'fromObs' });
});

test("WebSocket: off or never set up -> turned on with .env's password, or a new one (and no first-load reset)", () => {
  const p = websocketPlan({ first_load: true, server_enabled: false, alerts_enabled: true }, { port: 4456, password: 'envpw' });
  assert.equal(p.needsWrite, true);
  assert.deepEqual(p.config, { first_load: false, server_enabled: true, server_port: 4456, auth_required: true, server_password: 'envpw', alerts_enabled: true });
  const fresh = websocketPlan(null, { port: 4456 });
  assert.ok(fresh.password.length >= 12, 'a new password is made');
  assert.equal(fresh.config.server_password, fresh.password);
});

test('ini: keys are changed in place, others kept, missing sections added, Windows line endings and BOM kept', () => {
  const src = '\uFEFF[General]\r\nName=Untitled\r\n\r\n[SimpleOutput]\r\nFilePath=D:\\Clips\r\nRecRB=false\r\n';
  let out = iniSet(src, 'SimpleOutput', 'RecRB', 'true');
  out = iniSet(out, 'SimpleOutput', 'RecRBTime', '20');
  out = iniSet(out, 'Video', 'FPSInt', '25');
  assert.equal(out, '\uFEFF[General]\r\nName=Untitled\r\n\r\n[SimpleOutput]\r\nFilePath=D:\\Clips\r\nRecRB=true\r\nRecRBTime=20\r\n\r\n[Video]\r\nFPSInt=25\r\n');
  assert.equal(iniGet(out, 'SimpleOutput', 'FilePath'), 'D:\\Clips');
  assert.equal(iniGet(out, 'General', 'RecRB'), null);
});

test('Replay OBS profile: Replay Buffer on, saving to the Recordings folder; already right means untouched', () => {
  const fresh = replayProfile('', 'C:\\Score Overlays\\Recordings');
  assert.equal(fresh.changed, true);
  assert.equal(iniGet(fresh.text, 'Output', 'Mode'), 'Simple');
  assert.equal(iniGet(fresh.text, 'SimpleOutput', 'RecRB'), 'true');
  assert.equal(iniGet(fresh.text, 'SimpleOutput', 'RecRBTime'), '20');
  assert.equal(iniGet(fresh.text, 'SimpleOutput', 'FilePath'), 'C:\\Score Overlays\\Recordings');

  const right = '[Output]\nMode=Advanced\n[AdvOut]\nRecRB=true\nRecRBTime=30\nRecFilePath=c:\\score overlays\\recordings\\\n';
  assert.deepEqual(replayProfile(right, 'C:\\Score Overlays\\Recordings'), { text: right, changed: false }, 'case and trailing slash ignored');
  const elsewhere = replayProfile('[Output]\nMode=Advanced\n[AdvOut]\nRecRB=true\nRecRBTime=10\nRecFilePath=E:\\Replays\n', 'C:\\Score Overlays\\Recordings');
  assert.equal(iniGet(elsewhere.text, 'AdvOut', 'RecRBTime'), '20');
  assert.equal(iniGet(elsewhere.text, 'AdvOut', 'RecFilePath'), 'C:\\Score Overlays\\Recordings', 'moved to the Recordings folder');
});

test('encoder: the graphics card decides, and laptop chips without a video encoder are skipped', () => {
  assert.deepEqual(pickEncoder(['Intel(R) UHD Graphics', 'NVIDIA GeForce RTX 4060 Laptop GPU']).encoder, 'nvenc');
  assert.equal(pickEncoder(['NVIDIA GeForce RTX 4060 Laptop GPU']).hq, true, 'NVIDIA: a separate high-quality recording');
  assert.equal(pickEncoder(['NVIDIA GeForce MX450', 'Intel(R) Iris(R) Xe Graphics']).encoder, 'qsv', 'MX chips have no NVENC');
  assert.equal(pickEncoder(['NVIDIA GeForce GT 1030']).encoder, 'x264');
  assert.deepEqual(pickEncoder(['AMD Radeon(TM) Graphics']), { encoder: 'amd', hq: false, gpu: 'AMD Radeon(TM) Graphics' });
  assert.equal(pickEncoder([]).encoder, 'x264');
});

test('main OBS profile: lists what differs, applies it, then has nothing left to change', () => {
  const folder = 'C:\\Score Overlays\\Recordings\\Full matches';
  const fresh = mainProfilePlan('', { encoder: 'nvenc', hq: true, folder });
  assert.deepEqual(fresh.changes.map(c => c.key), ['SimpleOutput.StreamEncoder', 'SimpleOutput.VBitrate', 'SimpleOutput.RecQuality',
    'SimpleOutput.RecFormat2', 'Video.AutoRemux', 'SimpleOutput.FilePath']);
  const text = applyProfileChanges('', fresh.changes);
  assert.equal(iniGet(text, 'SimpleOutput', 'RecEncoder'), 'nvenc', 'the high-quality recording uses the graphics card too');
  assert.equal(iniGet(text, 'SimpleOutput', 'RecFormat'), 'mkv');
  assert.deepEqual(mainProfilePlan(text, { encoder: 'nvenc', hq: true, folder }).changes, []);

  // a "no" is remembered for that exact setting, so it isn't asked again
  const declined = { 'SimpleOutput.VBitrate': '6000' };
  assert.ok(!mainProfilePlan('', { encoder: 'x264', hq: false, folder }, declined).changes.some(c => c.key === 'SimpleOutput.VBitrate'));
  // Advanced output mode was set up by hand: left alone
  assert.deepEqual(mainProfilePlan('[Output]\nMode=Advanced\n', { encoder: 'nvenc', hq: true, folder }), { advanced: true, changes: [] });
});

test('Replay OBS profile: the buffer goes on the graphics card', () => {
  const p = replayProfile('', 'C:\\Score Overlays\\Recordings', 20, 'qsv');
  assert.equal(iniGet(p.text, 'SimpleOutput', 'StreamEncoder'), 'qsv');
  assert.equal(iniGet(p.text, 'SimpleOutput', 'RecQuality'), 'Stream');
  assert.equal(replayProfile(p.text, 'C:\\Score Overlays\\Recordings', 20, 'qsv').changed, false);
});

test('Virtual Camera: which scene it sends, read and written in the scene collection', async () => {
  const { vcamScene, setVcamScene, collectionFile, readVcamScene, writeVcamScene } = await import('../scripts/obs-files.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const collection = JSON.stringify({ name: 'Untitled', sources: [{ name: 'Main' }], 'virtual-camera': { type2: 3 } });
  assert.equal(vcamScene(collection), null, 'sending the programme');
  assert.equal(vcamScene('not json'), null);
  const out = setVcamScene(collection, 'Clean feed');
  assert.equal(vcamScene(out), 'Clean feed');
  assert.deepEqual(JSON.parse(out).sources, [{ name: 'Main' }], 'the rest is kept');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcam-'));
  fs.writeFileSync(path.join(dir, 'user.ini'), '[Basic]\r\nSceneCollection=Match\r\nSceneCollectionFile=Match\r\n');
  assert.equal(collectionFile(dir), path.join(dir, 'basic', 'scenes', 'Match.json'));
  assert.equal(readVcamScene(dir), undefined, 'no file yet');
  assert.equal(writeVcamScene(dir, 'Clean feed'), false);
  fs.mkdirSync(path.join(dir, 'basic', 'scenes'), { recursive: true });
  fs.writeFileSync(collectionFile(dir), collection);
  assert.equal(writeVcamScene(dir, 'Clean feed'), true);
  assert.equal(readVcamScene(dir), 'Clean feed');
});

test('a folder OBS saved with doubled backslashes counts as the same folder (not asked again)', () => {
  const folder = 'C:\\Users\\me\\Desktop\\score-overlays\\Recordings\\Full matches';
  const text = `[SimpleOutput]\r\nFilePath=${folder.replaceAll('\\', '\\\\')}\r\n`;
  const plan = mainProfilePlan(text, { encoder: 'qsv', hq: false, folder });
  assert.ok(!plan.changes.some(c => c.key === 'SimpleOutput.FilePath'), JSON.stringify(plan.changes));
  const replay = `[SimpleOutput]\r\nRecRB=true\r\nRecRBTime=20\r\nFilePath=C:\\\\Score\\\\Recordings\\\\\r\n`;
  assert.equal(replayProfile(replay, 'C:\\Score\\Recordings').changed, false);
});

test('Replay OBS copy: SRT Link is left out of a new copy and taken out of an old one', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { replayCopyFilter, removeReplaySkips } = await import('../scripts/obs-files.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-copy-'));
  const main = path.join(root, 'obs-studio'), replay = path.join(root, 'OBS-Replay');
  const put = (dir, rel) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); };
  for (const rel of ['bin/64bit/obs64.exe', 'obs-plugins/64bit/obs-ffmpeg.dll', 'obs-plugins/64bit/srt-link.dll', 'data/obs-plugins/srt-link/locale/en-US.ini']) put(main, rel);
  fs.cpSync(main, replay, { recursive: true, filter: replayCopyFilter(main) });
  assert.ok(fs.existsSync(path.join(replay, 'obs-plugins/64bit/obs-ffmpeg.dll')), 'other plugins are copied');
  assert.ok(!fs.existsSync(path.join(replay, 'obs-plugins/64bit/srt-link.dll')));
  assert.ok(!fs.existsSync(path.join(replay, 'data/obs-plugins/srt-link')));
  // a copy made before this, with SRT Link in it
  put(replay, 'obs-plugins/64bit/srt-link.dll');
  put(replay, 'data/obs-plugins/srt-link/locale/en-US.ini');
  const r = removeReplaySkips(replay);
  assert.equal(r.removed.length, 2);
  assert.ok(!fs.existsSync(path.join(replay, 'obs-plugins/64bit/srt-link.dll')));
  assert.ok(fs.existsSync(path.join(main, 'obs-plugins/64bit/srt-link.dll')), 'the main OBS keeps it');
  assert.deepEqual(removeReplaySkips(replay).removed, [], 'nothing to do the second time');
  fs.rmSync(root, { recursive: true, force: true });
});

test('missing clips: the Replay Player (and Recordings clips) that are gone point at placeholder.mp4; others are left', () => {
  const col = JSON.stringify({ name: 'Untitled', sources: [
    { id: 'ffmpeg_source', name: 'Replay Player', settings: { is_local_file: true, local_file: 'C:/Users/me/score-overlays/Recordings/Replay 2026-12-30 21-10-04.mp4' } },
    { id: 'ffmpeg_source', name: 'Old clip', settings: { local_file: 'c:/users/me/score-overlays/recordings/old.mp4' } },
    { id: 'ffmpeg_source', name: 'Intro', settings: { local_file: 'D:/Videos/intro.mp4' } },
    { id: 'ffmpeg_source', name: 'Here', settings: { local_file: 'C:/Users/me/score-overlays/Recordings/kept.mp4' } },
    { id: 'browser_source', name: 'Match Graphics', settings: { url: 'http://localhost:3000/overlay' } },
  ] });
  const o = { players: ['Replay Player'], folder: 'C:\\Users\\me\\score-overlays\\Recordings', placeholder: 'C:\\Users\\me\\score-overlays\\Recordings\\placeholder.mp4', exists: f => f.endsWith('kept.mp4') };
  const r = pointMissingClips(col, o);
  assert.deepEqual(r.changed, ['Replay Player', 'Old clip'], 'a missing video elsewhere (Intro) is not ours to change');
  const src = JSON.parse(r.text).sources;
  assert.equal(src[0].settings.local_file, 'C:/Users/me/score-overlays/Recordings/placeholder.mp4');
  assert.equal(src[2].settings.local_file, 'D:/Videos/intro.mp4');
  assert.equal(src[3].settings.local_file, 'C:/Users/me/score-overlays/Recordings/kept.mp4');
  // the Advert Player is ours wherever its file was (the app's adverts folder)
  const ad = JSON.stringify({ sources: [{ id: 'ffmpeg_source', name: 'Advert Player', settings: { local_file: 'C:/score-overlays/data/adverts/542b3530b1.mov' } }] });
  assert.deepEqual(pointMissingClips(ad, { ...o, players: [...o.players, 'Advert Player'] }).changed, ['Advert Player']);
  // nothing missing: left exactly as it was
  const again = pointMissingClips(r.text, { ...o, exists: f => /placeholder|kept/.test(f) });
  assert.deepEqual(again.changed, []);
  assert.equal(again.text, r.text);
});
