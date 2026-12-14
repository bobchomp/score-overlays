import { test } from 'node:test';
import assert from 'node:assert/strict';
import { websocketPlan, iniGet, iniSet, replayProfile } from '../scripts/obs-files.js';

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
