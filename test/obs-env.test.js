import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { moveObsSettingsToEnv } from '../server/replays.js';

const tmpFile = settings => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'obs-env-')), 'replays.json');
  fs.writeFileSync(file, JSON.stringify({ settings, queue: [{ id: 'a', path: 'x.mkv' }] }));
  return file;
};

test('OBS addresses and passwords saved by older versions move into .env once', () => {
  const file = tmpFile({
    lengthSec: 9,
    main: { url: 'ws://192.168.1.20:4460', password: 'main-pw' },
    replay: { url: 'ws://127.0.0.1:4457', password: 'replay-pw' },
  });
  let written = null;
  const moved = moveObsSettingsToEnv(v => { written = v; }, file);
  assert.deepEqual(written, {
    OBS_HOST: '192.168.1.20', OBS_PORT: '4460', OBS_PASSWORD: 'main-pw',
    REPLAY_OBS_HOST: '127.0.0.1', REPLAY_OBS_PORT: '4457', REPLAY_OBS_PASSWORD: 'replay-pw',
  });
  assert.equal(moved.length, 6);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.settings.main, undefined, 'gone from replays.json');
  assert.equal(after.settings.replay, undefined);
  assert.equal(after.settings.lengthSec, 9, 'other settings kept');
  assert.equal(after.queue.length, 1, 'clip queue kept');
  assert.deepEqual(moveObsSettingsToEnv(() => assert.fail('nothing left to move'), file), []);
});

test('defaults and blanks leave .env alone', () => {
  const file = tmpFile({ main: { url: '', password: '' }, replay: { url: 'ws://127.0.0.1:4456', password: '' } });
  assert.deepEqual(moveObsSettingsToEnv(() => assert.fail('.env should not change'), file), []);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).settings.main, undefined);
});
