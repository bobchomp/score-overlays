// Settings backup: export on one device, import on another.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../server/store.js';
import { exportBackup, importBackup, describeBackup, lockBackup, unlockBackup } from '../server/backup.js';
import { Sound } from '../server/sound.js';
import { EventEmitter } from 'node:events';
import { LOGOS_DIR, DATA_DIR, TEAMS_DIR, saveTeam, loadTeam, deleteTeam, listTeams, loadTheme } from '../server/config.js';

// This test uses the app's real teams/badges/theme folders, so it cleans up after itself.
const THEME = path.join(DATA_DIR, 'theme.json');
const themeBefore = fs.existsSync(THEME) ? fs.readFileSync(THEME) : null;
const made = [];
const teamFilesBefore = new Map(fs.readdirSync(TEAMS_DIR).map(f => [f, fs.readFileSync(path.join(TEAMS_DIR, f))]));
after(() => {
  for (const f of fs.readdirSync(TEAMS_DIR)) if (!teamFilesBefore.has(f)) fs.rmSync(path.join(TEAMS_DIR, f), { force: true });
  for (const [f, buf] of teamFilesBefore) fs.writeFileSync(path.join(TEAMS_DIR, f), buf); // exactly as they were
  for (const id of ['zz-backup-a', 'zz-backup-b', 'zz-backup-local']) { try { deleteTeam(id); } catch {} }
  for (const f of made) fs.rmSync(path.join(LOGOS_DIR, f), { force: true });
  if (themeBefore) fs.writeFileSync(THEME, themeBefore); else fs.rmSync(THEME, { force: true });
});

const fakeReplays = () => ({
  settings: { main: { url: '', password: 'secret-main' }, replay: { url: 'ws://127.0.0.1:4456', password: 'secret-replay' }, lengthSec: 12, shortcuts: { replay: 'q', replaySlow: 't', mark: 'm', abort: 'b' } },
  updateSettings(p) { this.applied = p; },
});

test('export → import round trip: teams, badges, theme, options, replay settings and the match; no passwords', () => {
  fs.writeFileSync(path.join(LOGOS_DIR, 'zz-backup-badge.png'), 'device A badge'); made.push('zz-backup-badge.png');
  saveTeam({ id: 'zz-backup-a', name: 'Backup Athletic', short: 'BKA', logo: '/assets/logos/zz-backup-badge.png', manager: 'Sam Boss', formation: '4-3-3',
    squad: [{ id: 'g', number: 1, name: 'Keeper One', position: 'GK' }] });
  saveTeam({ id: 'zz-backup-b', name: 'Backup Rovers', short: 'BKR', squad: [] });
  const store = new Store({ persist: false, getTheme: () => ({ timings: { lowerThirdSec: 6 } }) });
  store.dispatch('match.setup', { newMatch: true, home: { teamId: 'zz-backup-a' }, away: { teamId: 'zz-backup-b' }, competition: 'Backup Cup' });
  store.dispatch('goal.add', { team: 'home' });
  store.dispatch('settings.set', { stingAway: true });
  const replays = fakeReplays();

  const file = JSON.parse(JSON.stringify(exportBackup({ store, replays, remote: { token: 'tunnel-key', publicUrl: 'https://score.example.co.uk' } })));
  const text = JSON.stringify(file);
  assert.ok(!text.includes('secret-main') && !text.includes('secret-replay'), 'no passwords in the file');
  const d = describeBackup(file);
  assert.ok(d.teams.includes('Backup Athletic'));
  assert.equal(d.match, 'Backup Athletic 1–0 Backup Rovers');
  assert.equal(d.remote, 'https://score.example.co.uk', 'remote access is in the file');

  // "Another device": a different picture under the same badge name, a team of its own, and an empty match.
  fs.writeFileSync(path.join(LOGOS_DIR, 'zz-backup-badge.png'), 'device B has a different picture here');
  saveTeam({ id: 'zz-backup-local', name: 'Backup Local', short: 'BKL', squad: [] });
  deleteTeam('zz-backup-a');
  const store2 = new Store({ persist: false, getTheme: () => ({}) });
  const replays2 = fakeReplays();
  let themeChanged = false;
  let remoteSet = null;
  const r = importBackup(file, { store: store2, replays: replays2, onThemeChange: () => { themeChanged = true; }, onRemote: x => { remoteSet = x; }, teamsMode: 'merge', includeMatch: true });
  assert.deepEqual(remoteSet, { token: 'tunnel-key', publicUrl: 'https://score.example.co.uk' }, 'remote access set up on this device');
  made.push('zz-backup-badge-2.png');
  assert.ok(r.imported.length >= 4);

  const a = loadTeam('zz-backup-a');
  assert.equal(a.manager, 'Sam Boss');
  assert.equal(a.formation, '4-3-3');
  assert.equal(a.logo, '/assets/logos/zz-backup-badge-2.png', "device B's own badge kept; the imported one gets a new name");
  assert.equal(fs.readFileSync(path.join(LOGOS_DIR, 'zz-backup-badge-2.png'), 'utf8'), 'device A badge');
  assert.ok(loadTeam('zz-backup-local'), 'add and update keeps teams that are only on this device');
  assert.ok(themeChanged && loadTheme());
  assert.equal(store2.state.settings.stingAway, true, 'options');
  assert.equal(replays2.applied.lengthSec, 12, 'replay settings');
  assert.equal(replays2.applied.main, undefined, "OBS addresses and passwords aren't in the file");
  assert.equal(replays2.applied.replay, undefined);
  assert.equal(store2.state.match.competition, 'Backup Cup', 'the match came across');
  assert.equal(store2.state.events.length, 1);
  assert.equal(store2.state.teams.home.logo, '/assets/logos/zz-backup-badge-2.png');
  assert.equal(store2.state.graphics.lowerThird.visible, false, 'nothing left on air');
  assert.equal(store2.undoInfo().label, 'Import settings', 'Undo can take the import back');
  store2.dispatch('undo');
  assert.equal(store2.state.events.length, 0, 'the match that was there before is back');
  assert.equal(store2.state.match.competition, '');

  // Replace all teams: the device ends up with exactly the file's teams.
  const before = listTeams().map(t => t.id);
  let remoteAgain = null;
  importBackup(file, { store: store2, replays: replays2, onRemote: x => { remoteAgain = x; }, teamsMode: 'replace', includeMatch: false, includeRemote: false });
  assert.equal(remoteAgain, null, 'unticked: remote access left alone');
  const ids = listTeams().map(t => t.id).sort();
  assert.deepEqual(ids, file.teams.map(t => t.id).sort());
  assert.ok(before.includes('zz-backup-local') && !ids.includes('zz-backup-local'));
});

test('a file that isn\'t a settings backup is refused', () => {
  assert.throws(() => describeBackup({ hello: 1 }), /isn't a Score Overlays settings file/);
  assert.throws(() => describeBackup({ kind: 'score-overlays-backup', version: 9 }), /newer version/);
});

test('the exported file is locked: no names or keys readable without the password', () => {
  const backup = { kind: 'score-overlays-backup', version: 1, exportedAt: '2026-12-14T10:00:00Z',
    teams: [{ name: 'Backup Athletic', squad: [{ name: 'Sam Striker' }] }], remote: { tunnelToken: 'tunnel-secret' } };
  const file = lockBackup(backup, 'kickoff1');
  const text = JSON.stringify(file);
  for (const s of ['Backup Athletic', 'Sam Striker', 'tunnel-secret']) assert.ok(!text.includes(s), `${s} is hidden`);
  assert.deepEqual(unlockBackup(file, 'kickoff1'), backup);
  assert.throws(() => unlockBackup(file, 'wrong-one'), /Wrong password/);
  assert.throws(() => unlockBackup(file, ''), /locked/);
  assert.throws(() => lockBackup(backup, '12345'), /at least 6/);
  // Files exported before backups were locked still import.
  assert.equal(unlockBackup(backup, ''), backup);
});

test('the Sound tab settings and the replay shortcuts come across (sound settings by OBS source name)', () => {
  const store = new Store({ persist: false, getTheme: () => ({}) });
  const obs = Object.assign(new EventEmitter(), { status: { connected: false }, config: {}, call: async () => ({}) });
  const sound = new Sound({ obs, file: null });
  sound.settings.modes = { 'USB Camera': 'always', 'SRT Pi': 'off' };
  sound.settings.except = { 'USB Camera': ['SRT Pi'] };
  sound.settings.duck = { on: true, level: 20 };
  sound.settings.warnings.clipping = false;
  const file = exportBackup({ store, replays: fakeReplays(), sound });
  assert.equal(file.replaySettings.shortcuts.replay, 'q', 'the replay shortcuts are in the file');
  assert.equal(describeBackup(file).hasSound, true);

  const other = new Sound({ obs, file: null });
  other.settings.modes = { 'Mic/Aux': 'always' }; // this PC's own source, not in the file: kept
  const replays2 = fakeReplays();
  const r = importBackup(file, { store: new Store({ persist: false, getTheme: () => ({}) }), replays: replays2, sound: other });
  assert.ok(r.imported.includes('sound settings'));
  assert.deepEqual(other.settings.modes, { 'Mic/Aux': 'always', 'USB Camera': 'always', 'SRT Pi': 'off' });
  assert.deepEqual(other.settings.except, { 'USB Camera': ['SRT Pi'] });
  assert.deepEqual(other.settings.duck, { on: true, level: 20 });
  assert.equal(other.settings.warnings.clipping, false);
  assert.equal(replays2.applied.shortcuts.replay, 'q', 'shortcuts imported');
});
