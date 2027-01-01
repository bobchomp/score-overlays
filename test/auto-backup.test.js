// Backups before updates, and start.bat's results in the pre-match check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveAutoBackup, listAutoBackups, readAutoBackup, backupFromDisk, KEEP } from '../server/auto-backup.js';
import { describeBackup } from '../server/backup.js';
import { startBatChecks, groupHealth } from '../server/health.js';

test('a backup from the files on disk has what Export settings has, and opens without a password', () => {
  const b = backupFromDisk();
  const d = describeBackup(b);
  assert.ok(d.teams.length > 0 && d.hasTheme && d.hasOptions);
});

test('backups before updates: newest first, only the last 5 kept, and only their own files can be read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-backup-'));
  const backup = backupFromDisk();
  const t0 = Date.parse('2027-01-01T10:00:00');
  for (let i = 0; i <= KEEP + 2; i++) saveAutoBackup(`before update (c${i})`, { dir, backup, at: new Date(t0 + i * 60000) });
  const list = listAutoBackups({ dir });
  assert.equal(list.length, KEEP);
  assert.equal(list[0].reason, `before update (c${KEEP + 2})`, 'newest first');
  assert.equal(list.at(-1).reason, 'before update (c3)', 'the oldest ones went');
  assert.deepEqual(readAutoBackup(list[0].name, { dir }).kind, 'score-overlays-backup');
  assert.throws(() => readAutoBackup('../state.json', { dir }), /not found/);
  assert.throws(() => readAutoBackup('2027-01-01 10.00.00 nope.json', { dir }), /not found/);
});

test("start.bat's results in the pre-match check: problems, warnings, all set, and nothing when old", () => {
  const now = Date.parse('2027-01-01T14:10:00');
  const at = new Date('2027-01-01T14:02:00').toISOString();
  const checks = startBatChecks({ at, problems: ['Main OBS: couldn\'t connect'], warnings: ['Carrying on, on battery'] }, now);
  assert.deepEqual(checks.map(c => c.status), ['bad', 'warn']);
  assert.match(checks[0].detail, /couldn't connect \(at 14:02\)/);
  assert.equal(startBatChecks({ at, problems: [], warnings: [] }, now)[0].detail, 'All set at 14:02');
  assert.deepEqual(startBatChecks({ at: '2026-12-31T08:00:00', problems: ['x'] }, now), [], 'a day old: not shown');
  assert.deepEqual(startBatChecks(null, now), []);
  const g = groupHealth({ items: checks }).items;
  assert.equal(g.length, 1, 'one start.bat line');
  assert.equal(g[0].label, 'start.bat');
  assert.equal(g[0].problems.length, 2);
});
