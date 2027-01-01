// start.bat's progress bar along the bottom of the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barLine, createProgress, canDraw } from '../scripts/progress.js';

test('the bar line: percentage, filled part and what is happening, never wider than the window', () => {
  const { plain } = barLine(50, 'Checking OBS', 80);
  assert.match(plain, /^ Progress: \[ 50%\] \[#+\.+\] Checking OBS$/);
  const [, filled, empty] = plain.match(/\[(#+)(\.+)\]/);
  assert.ok(Math.abs(filled.length - empty.length) <= 1, 'half full');
  assert.ok(barLine(100, 'x'.repeat(200), 60).plain.length < 60);
});

test('pinned to the bottom row only in a real terminal, moves forward only, and hands the window back', () => {
  let buf = '';
  const out = { isTTY: true, rows: 20, columns: 80, write: s => { buf += s; }, on() {} };
  const bar = createProgress(out, { WT_SESSION: 'test' }); // on Windows, only in Windows Terminal
  bar.set(40, 'A'); bar.set(30, 'B');
  assert.ok(buf.includes('\x1b[1;19r'), 'rows 1-19 scroll, row 20 is the bar');
  assert.ok(buf.includes('[ 40%]'), 'never goes backwards');
  bar.done();
  assert.ok(buf.endsWith('\x1b]9;4;0;0\x07') && buf.includes('\x1b[r'), 'scrolling area reset, taskbar progress cleared');
  buf = '';
  createProgress({ ...out, isTTY: false }, { WT_SESSION: 'test' }).set(50, 'x');
  createProgress(out, { WT_SESSION: 'test', SCORE_LAUNCHER: '1' }).set(50, 'x');
  assert.equal(buf, '', 'nothing when the output is a file or the Score Overlays window');
});

test('drawn on Windows 10 1809 or later, even without Windows Terminal\'s marker (a double-clicked .bat)', () => {
  assert.equal(canDraw({}, 'win32', '10.0.22631'), true, 'Windows 11');
  assert.equal(canDraw({}, 'win32', '10.0.17134'), false, 'Windows 10 1803');
  assert.equal(canDraw({ WT_SESSION: 'x' }, 'win32', '10.0.17134'), true);
  assert.equal(canDraw({ SCORE_LAUNCHER: '1' }, 'win32', '10.0.22631'), false, 'not in the Score Overlays window');
  assert.equal(canDraw({}, 'linux', '6.1'), true);
});
