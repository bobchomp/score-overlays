// The Score Overlays window's helper (scripts/launcher.js), run without a window.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); } };

const running = new Set();
after(() => { for (const p of running) { try { p.kill('SIGKILL'); } catch {} } });

async function launch(extraArgs = [], env = {}) {
  const lport = env.SCORE_LAUNCHER_PORT || await freePort();
  const sport = await freePort();
  const p = spawn(process.execPath, [path.resolve('scripts/launcher.js'), '--no-window', ...extraArgs], {
    env: { ...process.env, SCORE_LAUNCHER_PORT: String(lport), PORT: String(sport), CONTROL_PIN: '1234', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(p);
  p.on('exit', () => running.delete(p));
  let out = '';
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { out += d; });
  const url = await until(() => (/Score Overlays window: (\S+)/.exec(out) || [])[1]);
  const token = new URL(url).searchParams.get('t');
  const exited = new Promise(r => p.on('exit', r));
  return { p, url, token, lport, sport, exited, out: () => out };
}

/** Read the window's live feed: lines and phase. */
function watch(url, token) {
  const state = { lines: [], phase: null, ctrl: new AbortController() };
  fetch(`${new URL(url).origin}/events?t=${token}`, { signal: state.ctrl.signal }).then(async r => {
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const type = /^event: (.*)$/m.exec(block)?.[1];
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] || '{}');
        if (type === 'hello') { state.lines.push(...data.lines); state.phase = data.phase; }
        if (type === 'line') state.lines.push(data);
        if (type === 'phase') state.phase = data.phase;
      }
    }
  }).catch(() => {});
  return state;
}
const post = (base, what, token) => fetch(`${base}/${what}`, { method: 'POST', headers: token ? { 'x-token': token } : {} });
const serverUp = port => fetch(`http://127.0.0.1:${port}/api/state`).then(r => r.ok, () => false);

test('starts the server, shows its output, restarts it; closing the window (after "yes") stops everything', async () => {
  const L = await launch([], { SCORE_LAUNCHER_CONFIRM: 'yes' });
  const base = new URL(L.url).origin;
  const w = watch(L.url, L.token);
  await until(() => w.phase === 'running' && w.lines.some(l => /Score Overlays running/.test(l.text)));
  assert.ok(await until(() => serverUp(L.sport)));
  assert.equal((await post(base, 'restart')).status, 403, 'no token: refused (other web pages cannot control it)');
  assert.equal((await fetch(`${base}/handover-request`, { method: 'POST' })).status, 403, 'handover needs the launcher header');
  assert.equal(L.p.exitCode, null, '...so that did not stop it');
  await post(base, 'restart', L.token);
  await until(() => w.lines.filter(l => /Score Overlays running/.test(l.text)).length >= 2);
  await post(base, 'stop', L.token);
  await until(() => w.phase === 'stopped');
  assert.equal(await serverUp(L.sport), false, 'Stop server stops it');
  assert.ok(w.lines.some(l => /Score server stopped\. The graphics are off until you press Start server/.test(l.text)));
  await post(base, 'restart', L.token); // the same button reads "Start server" when stopped
  await until(() => w.phase === 'running');
  w.ctrl.abort(); // the window is closed
  await L.exited;
  assert.equal(await serverUp(L.sport), false, 'server stopped with it');
});

test('closing the window and answering "no" keeps everything running', async () => {
  const L = await launch([], { SCORE_LAUNCHER_CONFIRM: 'no' });
  const w = watch(L.url, L.token);
  await until(() => w.phase === 'running');
  w.ctrl.abort();
  await new Promise(r => setTimeout(r, 3500));
  assert.equal(L.p.exitCode, null, 'still running');
  assert.ok(await serverUp(L.sport));
  L.p.kill('SIGTERM');
  await L.exited;
});

test('a failed update says so and offers to start anyway; a second launch takes over from the first', async () => {
  const lport = await freePort();
  const L = await launch(['--update'], { SCORE_LAUNCHER_PORT: String(lport), SCORE_LAUNCHER_UPDATE_SCRIPT: path.resolve('test/fixtures/failing-update.ps1') });
  const w = watch(L.url, L.token);
  await until(() => w.phase === 'update-failed');
  assert.ok(w.lines.some(l => /server was not started/.test(l.text)));
  await post(new URL(L.url).origin, 'start', L.token);
  await until(() => w.phase === 'running');
  // update.bat while a window is open: the new window takes over and runs the update once, not twice at once
  const L2 = await launch(['--update'], { SCORE_LAUNCHER_PORT: String(lport), SCORE_LAUNCHER_UPDATE_SCRIPT: path.resolve('test/fixtures/failing-update.ps1') });
  await L.exited; // the first one closed itself (and its server)
  const w2 = watch(L2.url, L2.token);
  await until(() => w2.phase === 'update-failed');
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(w2.lines.filter(l => /UPDATE STOPPED|Could not run the updater/.test(l.text)).length, 1, 'the update ran once');
  await post(new URL(L2.url).origin, 'start', L2.token);
  await until(() => w2.phase === 'running');
  L2.p.kill('SIGTERM');
  await L2.exited;
});

test('Windows: the close question is ready in advance, so it appears straight away', { skip: process.platform !== 'win32' }, async () => {
  const L = await launch([], { SCORE_LAUNCHER_ASKER_FAKE: 'yes' }); // the real background PowerShell; only the click is automatic
  const w = watch(L.url, L.token);
  await until(() => w.phase === 'running');
  await new Promise(r => setTimeout(r, 4000)); // give the background PowerShell time to get ready, as in real use
  const closedAt = Date.now();
  w.ctrl.abort(); // close the window
  await L.exited;
  const ms = Date.now() - closedAt;
  assert.ok(ms < 3500, `answered and stopped ${ms} ms after closing`);
});

test('Exit closes OBS and then everything, without asking again', async () => {
  const L = await launch([], { SCORE_LAUNCHER_CONFIRM: 'no' }); // "no" to the close question: Exit doesn't ask it
  const base = new URL(L.url).origin;
  const w = watch(L.url, L.token);
  await until(() => w.phase === 'running');
  assert.equal((await post(base, 'exit')).status, 403, 'no token: refused');
  await post(base, 'exit', L.token);
  await L.exited;
  assert.ok(w.lines.some(l => /Closing OBS/.test(l.text)));
  assert.equal(await serverUp(L.sport), false, 'server stopped');
});
