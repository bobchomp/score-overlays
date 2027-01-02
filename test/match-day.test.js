// start.bat's match-day checks: reading Windows' answers, and the upload → bitrate sums.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePowerStatus, parsePowercfgList, parseActiveHours, activeHoursCover, findCompeting, parseWlan, signalRating,
  bitrateFor, measureUpload, mbps, pickApps,
} from '../scripts/match-day.js';
import { mainProfilePlan, nvencTestResult, usableEncoder, nvencFromLog, nvidiaDriver, NVENC_MIN_DRIVER } from '../scripts/obs-files.js';

test('charger: on battery, plugged in, and a PC without a battery', () => {
  assert.deepEqual(parsePowerStatus('Offline|Low|23'), { battery: true, plugged: false, percent: 23 });
  assert.deepEqual(parsePowerStatus('Online|Charging|80\r\n'), { battery: true, plugged: true, percent: 80 });
  assert.equal(parsePowerStatus('Online|NoSystemBattery|25500').battery, false);
});

test('power plans from powercfg /list', () => {
  const out = `Existing Power Schemes (* Active)
-----------------------------------
Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *
Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance)`;
  assert.deepEqual(parsePowercfgList(out), [
    { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', name: 'Balanced', active: true },
    { guid: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', name: 'High performance', active: false },
  ]);
});

test('Windows Update active hours: must cover 8am to 11pm, set by hand', () => {
  const reg = `HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings
    ActiveHoursEnd    REG_DWORD    0x17
    ActiveHoursStart    REG_DWORD    0x8
    SmartActiveHoursState    REG_DWORD    0x0`;
  assert.deepEqual(parseActiveHours(reg), { start: 8, end: 23, smart: 0 });
  assert.equal(activeHoursCover({ start: 8, end: 23, smart: 0 }), true);
  assert.equal(activeHoursCover({ start: 7, end: 1, smart: 0 }), true, 'past midnight');
  assert.equal(activeHoursCover({ start: 8, end: 17, smart: 0 }), false, "Windows' default 8 to 5");
  assert.equal(activeHoursCover({ start: 8, end: 23, smart: 1 }), false, '"adjust automatically" can move them');
  assert.equal(activeHoursCover({}), false);
});

test('apps competing with the stream, from tasklist (each named once)', () => {
  const csv = `"System","4","Services","0","144 K"
"OneDrive.exe","9120","Console","1","80,000 K"
"ms-teams.exe","100","Console","1","1 K"
"ms-teams.exe","101","Console","1","1 K"
"Teams.exe","102","Console","1","1 K"
"obs64.exe","200","Console","1","1 K"`;
  assert.deepEqual(findCompeting(csv).map(a => a.name), ['OneDrive', 'Microsoft Teams']);
});

test('Wi-Fi from netsh', () => {
  const out = `There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Intel(R) Wi-Fi 6 AX201 160MHz
    State                  : connected
    SSID                   : Clubhouse
    BSSID                  : aa:bb:cc:dd:ee:ff
    Signal                 : 46%`;
  assert.deepEqual(parseWlan(out), { connected: true, ssid: 'Clubhouse', signal: 46 });
  assert.equal(parseWlan('    State                  : disconnected').connected, false);
  assert.deepEqual([80, 60, 30, null].map(signalRating), ['good', 'weak', 'poor', 'unknown']);
});

test('the bitrate for an upload: three-quarters of it, less the audio, in 500s, at most 6000', () => {
  assert.equal(bitrateFor(20000), 6000);
  assert.equal(bitrateFor(8000), 5500);
  assert.equal(bitrateFor(4000), 2500);
  assert.equal(bitrateFor(1000), 500);
  assert.equal(bitrateFor(null), null);
  assert.equal(mbps(4130), 4.1);
  assert.equal(mbps(23456), 23);
});

test('upload test: counts only confirmed data, sends grow while quick, and a failure is reported', async () => {
  let t = 0;
  const sizes = [];
  // a fake 8 Mbps line: each send takes its size / 1 MB per second, one connection
  const post = async body => { sizes.push(body.length); t += (body.length * 8) / 8000; };
  const r = await measureUpload({ seconds: 8, streams: 1, post, now: () => t });
  assert.ok(Math.abs(r.kbps - 8000) < 50, `about 8000 kbps (got ${r.kbps})`);
  assert.ok(sizes.at(-1) > sizes[0], 'sends grew');
  await assert.rejects(measureUpload({ seconds: 1, streams: 1, post: async () => { throw new Error('offline'); } }), /offline/);
});

test("main OBS profile: the stream bitrate follows the day's upload, and is left alone when not known", () => {
  const folder = 'C:\\Rec';
  const plan = b => mainProfilePlan('[SimpleOutput]\nVBitrate=6000\n', { encoder: 'x264', hq: false, folder, bitrate: b }).changes.find(c => c.key === 'SimpleOutput.VBitrate');
  assert.equal(plan(3000).to, '3000 kbps');
  assert.equal(plan(6000), undefined);
  assert.equal(plan(null), undefined);
});

test('choosing which competing apps to close: all, none, or some by number', () => {
  assert.deepEqual(pickApps('', 3), [0, 1, 2], 'Enter closes them all');
  assert.deepEqual(pickApps('y', 3), [0, 1, 2]);
  assert.deepEqual(pickApps('n', 3), []);
  assert.deepEqual(pickApps('1 3', 3), [0, 2]);
  assert.deepEqual(pickApps('3,1, 1', 3), [0, 2]);
  assert.equal(pickApps('4', 3), null, 'not in the list: asked again');
  assert.equal(pickApps('one', 3), null);
});

test("NVENC only recommended when OBS's own check says it works (e.g. not with a fresh Windows' old driver)", () => {
  assert.deepEqual(nvencTestResult('[general]\nok=true\nnvenc_ver=13.0\n'), { usable: true, reason: '' });
  assert.deepEqual(nvencTestResult('[general]\r\nok=false\r\nreason=Driver version too old\r\n'), { usable: false, reason: 'Driver version too old' });
  assert.deepEqual(nvencTestResult(''), { usable: null, reason: '' });
  const gtx = { encoder: 'nvenc', hq: true, gpu: 'NVIDIA GeForce GTX 1060 6GB' };
  assert.equal(usableEncoder(gtx, false).encoder, 'x264');
  assert.equal(usableEncoder(gtx, false).hq, false);
  assert.equal(usableEncoder(gtx, false, ['NVIDIA GeForce GTX 1060 6GB', 'Intel(R) UHD Graphics 630']).encoder, 'qsv', "the Intel chip's encoder next");
  assert.equal(nvidiaDriver('27.21.14.5751'), 457.51);
  assert.equal(nvidiaDriver('32.0.15.6094'), 560.94);
  assert.equal(nvidiaDriver(''), null);
  assert.ok(nvidiaDriver('27.21.14.5751') < NVENC_MIN_DRIVER, "a fresh Windows' 2020 driver is too old");
  assert.equal(nvencFromLog('[obs-nvenc] Current driver version does not support this NVENC version, please upgrade your driver'), false);
  assert.equal(nvencFromLog('[obs-nvenc] NVENC version: 12.2 (compiled) / 13.0 (driver), CUDA'), true);
  assert.equal(nvencFromLog('nothing'), null);
  assert.equal(usableEncoder(gtx, true).encoder, 'nvenc');
  assert.equal(usableEncoder(gtx, null).encoder, 'nvenc', "can't tell: NVIDIA's encoder as before");
  assert.equal(usableEncoder({ encoder: 'qsv', hq: false }, false).encoder, 'qsv');
});

test('lid: reads the AC and DC lid settings from powercfg', async () => {
  const { parseLidQuery } = await import('../scripts/match-day.js');
  const out = `Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)
      Possible Setting Index: 000
      Possible Setting Friendly Name: Do nothing
    Current AC Power Setting Index: 0x00000001
    Current DC Power Setting Index: 0x00000002`;
  assert.deepEqual(parseLidQuery(out), { ac: 1, dc: 2 });
  assert.deepEqual(parseLidQuery('nothing here'), { ac: undefined, dc: undefined });
});
