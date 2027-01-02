// Entry point: HTTP server (pages + API) and WebSocket hub.
import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { loadEnv, loadTheme, loadObsConfig, themeCss, PUBLIC_DIR, DATA_DIR, setEnvValues, remoteWanted, REMOTE_FILE, START_RESULTS_FILE, readJson, writeJsonAtomic } from './config.js';
import { Store } from './store.js';
import { ObsLink } from './obs.js';
import { Demo } from './demo.js';
import { createAuth, clientIp, viaTunnel } from './auth.js';
import { Tunnel, tunnelPidFile } from './tunnel.js';
import { CameraKeys, ADVERTS_SLOT } from './camera-keys.js';
import { legacyScripts } from './legacy.js';
import { Scores } from './scores.js';
import { Tables } from './tables.js';
import { createApi } from './api.js';
import { score, eventMinute, timerMinute, PLAYING_PERIODS } from '../public/shared/match.js';
import { Replays, disabledReplays, moveObsSettingsToEnv } from './replays.js';
import { computeBuild, gitCommit } from './build.js';
import { runHealth, groupHealth, refreshOverlayInObs, addLiveAudioToReplay } from './health.js';
import { createObsSetup } from './obs-setup.js';
import { StreamHealth } from './stream-health.js';
import { Cameras } from './cameras.js';
import { Sound } from './sound.js';
import { TestVideo } from './test-video.js';
import { Adverts } from './adverts.js';
import { readVcamScene } from '../scripts/obs-files.js';
import { offlinePage, serviceWorker } from './offline.js';

loadEnv();
// One-off: OBS addresses/passwords typed into older versions of the dock move into .env.
try {
  const moved = moveObsSettingsToEnv(setEnvValues);
  if (moved.length) console.log(`[replays] Moved the OBS connection settings into .env (${moved.join(', ')}).`);
} catch (err) { console.warn('[replays] could not move OBS settings into .env:', err.message); }
const env = loadEnv();
const BUILD = computeBuild();   // fingerprint of the page files; pages reload when it changes
const COMMIT = gitCommit();
const STARTED_AT = Date.now();
let theme = loadTheme();
let themeRev = Date.now();

const store = new Store({ getTheme: () => theme });
const auth = createAuth(env.pin);
const obs = new ObsLink(env.obs, loadObsConfig(), 'Main OBS', { meters: true }); // meters: the Sound tab's level meters
const demo = new Demo(store);
const streamHealth = new StreamHealth({ obs }); // live / recording / dropped frames, for the strip at the top of the dock
// The cameras in the live scene, for the dock's Cameras card (pictures only while a dock is open)
const isDock = ws => ws.hello && ws.role === 'control' && ws.authed;
const cameras = new Cameras({
  obs, wanted: () => [...wss.clients].some(isDock),
  transition: () => store.state.settings.camTransition || 'cut',
  fadeMs: () => store.state.settings.camFadeMs || 1000, // Fade speed (dock)
  wipeMs: () => replays?.settings?.stinger?.durationMs ?? 1300, // the same swipe as replays
});
const testVideo = new TestVideo({ obs, cameras, getReplayObs: () => (replays?.settings?.enabled !== false ? replays?.replayObs : null) }); // Settings: a looping video in place of the camera, for testing

// Replays are isolated: if the module can't start, graphics carry on and the dock shows why.
let replays;
try {
  replays = new Replays({
    mainObs: obs,
    replayAddress: env.replayObs,
    getMinute: () => (PLAYING_PERIODS.includes(store.state.clock.period) ? eventMinute(store.state.clock, store.state.match, Date.now()) : null),
    getTimerMinute: () => timerMinute(store.state.clock, store.state.match, Date.now()),
    getMatch: () => ({ home: store.state.teams.home.name, away: store.state.teams.away.name }),
    getState: () => store.state, getTheme: () => theme, getPeriod: () => store.state.clock.period,
  });
} catch (err) {
  console.error('[replays] disabled:', err);
  replays = disabledReplays(err.message);
}
testVideo.watchReplay(replays.replayObs); // the test video goes into the Replay OBS too, so replays show it

// The Sound tab: every source with sound in the main OBS, warnings, Always-on camera sound, quieter live sound in replays
const sound = new Sound({ obs, cameras, replays: () => replays, streamLive: () => !!streamHealth.status?.stream?.active });
replays.on?.('change', () => { sound.replayPlaying(!!replays.status?.playing).catch?.(() => {}); });

// The Adverts tab: sponsor videos in their own OBS scene. No replay starts while they play (and the other way round).
const adverts = new Adverts({ obs, replays: () => replays, cameras });
// OBS hotkeys Ctrl+1-8 / Numpad 1-8: that camera, as if its tile was tapped; Ctrl+9 / Numpad 9: the adverts
new CameraKeys({
  obs,
  async onKey(n) {
    if (n === ADVERTS_SLOT) {
      if (adverts.status().active || !adverts.settings.list.some(a => a.on)) return;
      adverts.play();
      return;
    }
    const cam = (cameras.list || [])[n - 1];
    if (!cam) return;
    if (!adverts.stopTo(cam.name)) await cameras.cut(cam.name);
  },
});
replays.otherBusy = () => (adverts.playing || adverts.session ? 'The adverts are playing: stop them first' : null);

// "Set up OBS" (pre-match check): adds whatever's missing in the main OBS and the Replay OBS.
const obsSetup = createObsSetup({
  mainObs: obs,
  getReplayObs: () => (replays.replayObs && replays.settings?.enabled !== false ? replays.replayObs : null),
  getNames: () => replays.settings?.names || { scene: 'REPLAY', player: 'Replay Player' },
  port: env.port,
  liveScene: obs.config.mainScene,
  // what the main OBS's Virtual Camera sends (it shares the camera with the Replay OBS when there's only one)
  mainVcamScene: process.platform === 'win32' ? () => readVcamScene(path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'obs-studio')) : null,
});

function connectedPages() {
  return [...wss.clients].filter(c => c.hello && c.readyState === c.OPEN)
    .map(c => ({ role: c.role, page: c.info?.page || null, build: c.info?.build || null, width: c.info?.width || 0, height: c.info?.height || 0 }));
}

async function health() {
  return groupHealth(await runHealth({ env, obs, replays, clients: connectedPages, build: BUILD, commit: COMMIT, startedAt: STARTED_AT, state: store.state, tunnel: tunnel.status, startResults: readJson(START_RESULTS_FILE, null) }));
}

// Remote access (Cloudflare Tunnel): runs alongside the server when .env has CLOUDFLARE_TUNNEL_TOKEN.
// Other scores (BBC Sport feed) for the scores board. Problems here never affect the rest of the graphics.
// The league table uses the scores feed too, to know which leagues have games being played ("as it stands").
const scores = new Scores({ isOnScreen: () => !!(store.state.graphics.scores?.visible || store.state.graphics.table?.visible) });
// League tables (BBC Sport feed) for the league table board.
const tables = new Tables({ isOnScreen: () => !!store.state.graphics.table?.visible });

// Remote access can be switched on and off in the dock (Settings → General) while the app runs; the choice is kept in
// data/remote.json. Off: the tunnel isn't started (the token stays in .env).
let remoteOn = remoteWanted();
let tunnel = null;
let lastTunnelState = null;
let lastOriginWarn = 0;
function makeTunnel() {
  tunnel = new Tunnel({ ...env.tunnel, token: remoteOn ? env.tunnel.token : '', pidFile: tunnelPidFile(DATA_DIR) });
  tunnel.on('change', s => { onTunnelChange(s); broadcastState(); });
  lastTunnelState = null;
}
makeTunnel();
/** Stop the tunnel and start it again as the settings now say (off: not started). */
function applyTunnel() {
  try { tunnel.stop(); } catch {}
  makeTunnel();
  if (tunnel.token) {
    console.log(`[remote] Starting remote access${env.tunnel.publicUrl ? `: ${env.tunnel.publicUrl}/dock` : ''}`);
    try { tunnel.start(); } catch (err) { console.warn('[remote] could not start:', err.message); }
  } else if (env.tunnel.token) console.log('[remote] Remote access off (switch it on in the dock: Settings → General)');
  broadcastState();
}
/** New remote-access settings (e.g. from an imported settings file): restart the tunnel with them. */
function restartTunnel({ token, publicUrl }) {
  env.tunnel = { ...env.tunnel, token: String(token || '').trim(), publicUrl: String(publicUrl || '').trim().replace(/\/+$/, '') };
  applyTunnel();
}
/** The dock's switch. */
function setRemote(on) {
  remoteOn = !!on;
  writeJsonAtomic(REMOTE_FILE, { use: remoteOn });
  applyTunnel();
}
function remoteStatus() {
  const s = tunnel?.status || {};
  return { configured: !!env.tunnel.token, on: remoteOn, url: env.tunnel.publicUrl || '', state: env.tunnel.token && remoteOn ? s.state : 'off', error: s.error || null };
}
function onTunnelChange(s) {
  if (s.originErrorAt && s.originErrorAt - lastOriginWarn > 60000) {
    lastOriginWarn = s.originErrorAt;
    console.warn(`[remote] Cloudflare can't reach this server (visitors see "Bad gateway"). In Cloudflare, set the hostname's service to HTTP and URL 127.0.0.1:${env.port}.`);
  }
  if (s.state === lastTunnelState) return;
  lastTunnelState = s.state;
  if (s.state === 'connected') console.log(`[remote] Connected${s.url ? `: ${s.url}/dock` : ''}`);
  else if (s.state === 'error') console.warn(`[remote] ${s.error || 'tunnel problem'} (the graphics are unaffected)`);
}

function replayStatus() {
  try { return replays.publicStatus(); } catch (err) { return { disabled: err.message, queue: [], bug: { visible: false } }; }
}

function snapshot() {
  return {
    state: store.state,
    score: score(store.state.events),
    undo: store.undoInfo(),
    obs: obs.publicStatus(),
    demo: demo.status(),
    build: BUILD,
    replay: replayStatus(),
    scores: scores.status,
    tables: tables.status,
    theme,
    themeRev,
    testVideo: testVideo.status(),
    adverts: adverts.status(),
    cameraWipe: cameras.wipe,
    remote: remoteStatus(),
    serverTime: Date.now(),
  };
}

// ---------------- HTTP ----------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);

// Lets the server check at startup that "localhost:PORT" really reaches *this* process.
const INSTANCE_ID = crypto.randomBytes(8).toString('hex');
app.get('/__instance', (req, res) => res.type('text/plain').send(INSTANCE_ID));

app.get('/theme.css', (req, res) => {
  res.type('text/css').set('Cache-Control', 'no-cache').send(themeCss(theme));
});

app.use('/api', createApi({
  store, auth, demo, snapshot, replays, health, commit: COMMIT, testVideo, adverts, sound,
  remote: { get: () => ({ token: env.tunnel.token, publicUrl: env.tunnel.publicUrl }), set: r => { setEnvValues({ CLOUDFLARE_TUNNEL_TOKEN: r.token, PUBLIC_URL: r.publicUrl }); restartTunnel(r); }, toggle: setRemote },
  onThemeChange() { theme = loadTheme(); themeRev = Date.now(); broadcastState(); },
}));

// Uploaded images can be SVG: never let them run scripts.
app.use('/assets/logos', (req, res, next) => { res.set('Content-Security-Policy', "script-src 'none'"); next(); });
// The control dock is the home page. The setup pages only run inside it (?embed=...), so the old
// /setup address opens the dock on its Lineups tab.
app.get('/', (req, res) => res.redirect('/dock'));
// The offline page, kept by the browser for when this server isn't running (server/offline.js).
let OFFLINE_HTML = '';
try { OFFLINE_HTML = offlinePage(); } catch (err) { console.warn('[offline] page not available:', err.message); }
if (OFFLINE_HTML) {
  app.get('/offline.html', (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(OFFLINE_HTML));
  app.get('/sw.js', (req, res) => res.set('Cache-Control', 'no-cache').type('js').send(serviceWorker(OFFLINE_HTML)));
}
app.get(['/setup', '/setup/', '/setup/index.html'], (req, res, next) => (req.query.embed ? next() : res.redirect('/dock/?tab=setup')));
// Older Safari (iPads on iOS 12) gets scripts translated into code it can run.
app.use(legacyScripts(PUBLIC_DIR));
app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  setHeaders(res, file) {
    // Pages and scripts must always be fresh after an update; assets can be cached briefly.
    if (/\.(html|js|css)$/.test(file)) res.set('Cache-Control', 'no-cache');
  },
}));

const server = http.createServer(app);

// ---------------- WebSocket ----------------
const wss = new WebSocketServer({ server, path: '/ws' });
// ws re-emits the HTTP server's errors (e.g. port in use); server.on('error') below handles them.
wss.on('error', () => {});

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcastState() {
  const msg = JSON.stringify({ type: 'state', ...snapshot() });
  for (const ws of wss.clients) if (ws.readyState === ws.OPEN && ws.hello) ws.send(msg);
}

/** Stream health goes to docks only (it changes every couple of seconds, so it isn't part of the match state). */
function sendStream(ws) { if (ws.hello && ws.role === 'control' && ws.authed) send(ws, { type: 'stream', health: streamHealth.status }); }
streamHealth.on('change', () => { for (const ws of wss.clients) sendStream(ws); });
function sendCameras(ws) { if (isDock(ws)) send(ws, { type: 'cameras', list: cameras.list, pictures: cameras.pictures }); }
cameras.on('list', () => { for (const ws of wss.clients) sendCameras(ws); });
testVideo.on('change', () => broadcastState());
adverts.on('change', () => broadcastState());
cameras.on('wipe', () => broadcastState());
function sendSound(ws) { if (isDock(ws)) send(ws, { type: 'sound', sound: sound.status() }); }
sound.on('change', () => { for (const ws of wss.clients) sendSound(ws); });
sound.on('meters', levels => {
  const msg = JSON.stringify({ type: 'sound-meters', levels });
  for (const ws of wss.clients) if (isDock(ws) && ws.readyState === ws.OPEN) ws.send(msg);
});
cameras.on('pictures', pictures => { for (const ws of wss.clients) if (isDock(ws)) send(ws, { type: 'camera-pictures', pictures }); });

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.authed = false;
  ws.ip = clientIp(req);
  ws.tunnel = viaTunnel(req);
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', async raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case 'hello': {
        ws.role = msg.role === 'control' ? 'control' : 'overlay';
        // The dock always needs the PIN. Through the tunnel, every page needs it even to see the match.
        if (ws.role === 'control' || ws.tunnel) {
          const r = auth.check(msg.pin, ws.ip);
          ws.authed = r.ok;
          send(ws, { type: 'auth', ok: r.ok, error: r.error });
          if (!r.ok && ws.tunnel) { ws.hello = false; break; }
        }
        ws.hello = true;
        send(ws, { type: 'state', ...snapshot() });
        sendStream(ws);
        sendCameras(ws);
        sendSound(ws);
        break;
      }
      case 'ping':
        send(ws, { type: 'pong', t: msg.t, server: Date.now() });
        break;
      case 'action': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        const r = store.dispatch(msg.action, msg.payload, { source: 'ws' });
        send(ws, { type: 'ack', id: msg.id, ...r });
        break;
      }
      case 'scene': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try { await obs.setScene(msg.scene); send(ws, { type: 'ack', id: msg.id, ok: true }); } catch (err) { send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message }); }
        break;
      }
      case 'camera': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        // while the adverts play, a camera tapped stops them and comes back on that camera
        try { if (!adverts.stopTo(String(msg.name || ''))) await cameras.cut(String(msg.name || '')); send(ws, { type: 'ack', id: msg.id, ok: true }); } catch (err) { send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message }); }
        break;
      }
      case 'sound': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try { await sound.command(msg); send(ws, { type: 'ack', id: msg.id, ok: true }); } catch (err) { send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message }); }
        break;
      }
      case 'camera-order': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        if (!Array.isArray(msg.names)) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'No order given' }); break; }
        cameras.setOrder(msg.names);
        send(ws, { type: 'ack', id: msg.id, ok: true });
        break;
      }
      case 'info': {
        // What kind of page this is and which version it loaded (for the health check).
        ws.info = {
          page: String(msg.page || '').slice(0, 30), build: String(msg.build || '').slice(0, 20),
          width: Number(msg.width) || 0, height: Number(msg.height) || 0,
        };
        break;
      }
      case 'health': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try {
          if (msg.fix === 'refreshOverlay') {
            const n = await refreshOverlayInObs(obs);
            send(ws, { type: 'ack', id: msg.id, ok: true, refreshed: n, message: `Overlay refreshed in OBS (${n})` });
          } else if (msg.fix === 'addLiveAudio') {
            const n = await addLiveAudioToReplay(obs, replays);
            send(ws, { type: 'ack', id: msg.id, ok: true, message: n ? `Added ${n} live sound source${n > 1 ? 's' : ''} to the replay scene` : 'Nothing needed adding' });
          } else {
            send(ws, { type: 'ack', id: msg.id, ok: true, report: await health() });
          }
        } catch (err) {
          send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message });
        }
        break;
      }
      case 'obsSetup': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try {
          const r = msg.op === 'apply' ? await obsSetup.apply(msg.choices || {}) : await obsSetup.inspect({ quick: !!msg.quick });
          send(ws, { type: 'ack', id: msg.id, ok: true, ...r });
        } catch (err) {
          send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message });
        }
        break;
      }
      case 'replay': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try {
          const r = await replays.handle(msg.op, msg.args || {});
          send(ws, { type: 'ack', id: msg.id, ok: r?.ok !== false, ...(r && typeof r === 'object' ? r : {}) });
        } catch (err) {
          send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message });
        }
        break;
      }
      case 'demo': {
        if (!ws.authed) { send(ws, { type: 'ack', id: msg.id, ok: false, error: 'PIN required', auth: false }); break; }
        try { msg.op === 'start' ? demo.start() : demo.stop(); send(ws, { type: 'ack', id: msg.id, ok: true }); } catch (err) { send(ws, { type: 'ack', id: msg.id, ok: false, error: err.message }); }
        break;
      }
    }
  });
});

// Drop dead connections so clients notice and reconnect.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 10_000);
wss.on('close', () => clearInterval(heartbeat));

store.on('change', broadcastState);
// clip names follow the match: a scorer picked, an event edited ("23' Goal - Ross County - Dan Kerr (1-0)")
store.on('change', () => { try { replays.renameFromMatch?.(); } catch (err) { console.warn('[replays] naming:', err.message); } });

// A goal taken off (− remove or ✕ in the events list) renames its replay "<team> <n> - Disallowed";
// undoing that removal puts the name back. Undo straight after logging a goal means it was pressed by
// mistake, so its replay is deleted instead. Match resets are left alone. A card or sub undone straight after
// it was logged loses its replay the same way.
const GOAL_EDITS = new Set(['goal.removeLast', 'event.delete', 'undo']);
store.on('action', ({ type, undone, before, after }) => {
  if (type === 'undo' && (undone === 'card.add' || undone === 'sub.add')) {
    const kind = undone === 'card.add' ? 'card' : 'sub';
    const now = new Set(after.events.map(e => e.id));
    for (const e of before.events) if (e.type === kind && !now.has(e.id)) replays.goalClipDiscard(e.id);
    return;
  }
  if (!GOAL_EDITS.has(type)) return;
  const ids = s => new Set(s.events.filter(e => e.type === 'goal').map(e => e.id));
  const was = ids(before), now = ids(after);
  for (const id of was) {
    if (now.has(id)) continue;
    if (type === 'undo' && undone === 'goal.add') replays.goalClipDiscard(id);
    else replays.goalDisallowed(id, true);
  }
  if (type === 'undo') for (const id of now) if (!was.has(id)) replays.goalDisallowed(id, false);
});
obs.on('status', broadcastState);
demo.on('change', broadcastState);
replays.on('change', broadcastState);
scores.on('change', broadcastState);
tables.on('change', broadcastState);
// The scores board or league table going on screen fetches fresh data straight away (then every minute while it's up).
let scoresWasUp = false, tableWasUp = false;
store.on('change', st => {
  const up = !!st.graphics.scores?.visible, tableUp = !!st.graphics.table?.visible;
  if ((up && !scoresWasUp) || (tableUp && !tableWasUp)) scores.wake();
  if (tableUp && !tableWasUp) tables.wake();
  scoresWasUp = up; tableWasUp = tableUp;
});

// A live show must keep going: log unexpected errors (e.g. from an OBS callback) instead of exiting.
process.on('unhandledRejection', err => console.error('[server] unhandled rejection (ignored):', err));
process.on('uncaughtException', err => {
  // A port problem at startup is fatal: say so plainly and stop, rather than sit there doing nothing.
  if (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') return onListenError(err);
  console.error('[server] unexpected error (ignored):', err);
});

// ---------------- start ----------------
/**
 * On Windows another program can listen on 127.0.0.1:PORT alongside us on 0.0.0.0:PORT, and it
 * then receives every "localhost" request (OBS, the dock) while we sit unused. Detect that loudly.
 */
function checkLocalhostReachesUs() {
  const req = http.get({ host: '127.0.0.1', port: env.port, path: '/__instance', timeout: 3000 }, res => {
    let body = '';
    res.on('data', c => { body += c; });
    res.on('end', () => { if (body.trim() !== INSTANCE_ID) warnPortClash(); });
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => warnPortClash());
}

function warnPortClash() {
  const line = '!'.repeat(72);
  console.error(`\n${line}`);
  console.error(` ANOTHER PROGRAM IS USING PORT ${env.port} ON THIS PC.`);
  console.error(` http://localhost:${env.port} goes to that program, not to the score server,`);
  console.error(' so OBS and the dock will not work.');
  console.error(` Fix: close the other program, or set PORT=3080 (any free number) in .env,`);
  console.error(' restart, and update the URLs in OBS. To see what it is, run:');
  console.error(`   netstat -ano | findstr :${env.port}     then   tasklist /FI "PID eq <number>"`);
  console.error(`${line}\n`);
}

server.listen(env.port, '0.0.0.0', () => {
  setTimeout(checkLocalhostReachesUs, 500);
  const lan = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  const line = '-'.repeat(60);
  console.log(line);
  console.log(' Score Overlays running');
  console.log(`  Overlay (OBS Browser Source):  http://localhost:${env.port}/overlay`);
  console.log(`  Control dock (browser):        http://localhost:${env.port}/dock`);
  for (const ip of lan) console.log(`  From your phone:               http://${ip}:${env.port}/dock`);
  if (env.generatedPin) {
    console.log('');
    console.log(`  !! CONTROL_PIN is not set in .env. Temporary PIN for this run: ${env.pin}`);
  }
  console.log(line);
  if (env.tunnel.token && !remoteOn) console.log('  Remote (Cloudflare tunnel):     off (switch it on in the dock: Settings → General)');
  else if (env.tunnel.token) console.log(`  Remote (Cloudflare tunnel):     ${env.tunnel.publicUrl ? `${env.tunnel.publicUrl}/dock` : 'starting (set PUBLIC_URL in .env to show the address here)'}`);
  obs.start();
  streamHealth.start();
  cameras.start();
  sound.start();
  try { tunnel.start(); } catch (err) { console.warn('[remote] could not start:', err.message); }
  try { scores.start(); } catch (err) { console.warn('[scores] could not start:', err.message); }
  try { tables.start(); } catch (err) { console.warn('[tables] could not start:', err.message); }
  try { replays.start(); } catch (err) { console.error('[replays] could not start:', err.message); }
  if (process.argv.includes('--demo')) {
    try { demo.start(); } catch (err) { console.warn('[demo]', err.message); }
  }
});

function onListenError(err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${env.port} is already in use: the score server may already be running in another window,`);
    console.error('or another program is using it. Close the other window, or set a different PORT in .env.');
    console.error(`To see what's using it:  netstat -ano | findstr :${env.port}   then   tasklist /FI "PID eq <number>"\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
}
server.on('error', onListenError);

/**
 * Exit in the Score Overlays window closes both OBS. OBS stops to ask "are you sure?" when it's still streaming,
 * recording, keeping a replay buffer or running its Virtual Camera (and the Replay OBS is hidden by the clock,
 * so nobody would see it ask), so those are stopped first. Errors (e.g. "not running") don't matter here.
 */
async function stopObsOutputs() {
  const links = [obs, replays?.replayObs].filter(l => l?.status?.connected);
  const stops = ['StopStream', 'StopRecord', 'StopReplayBuffer', 'StopVirtualCam'];
  await Promise.all(links.flatMap(l => stops.map(r => l.call(r).catch(() => {}))));
  // Stopping takes a moment (a recording has to finish its file): wait until nothing is running, up to 15 s.
  const statuses = ['GetStreamStatus', 'GetRecordStatus', 'GetReplayBufferStatus', 'GetVirtualCamStatus'];
  const busy = async () => (await Promise.all(links.flatMap(l => statuses.map(r => l.call(r).then(x => !!x?.outputActive, () => false))))).some(Boolean);
  for (const end = Date.now() + 15000; Date.now() < end && await busy();) await new Promise(r => setTimeout(r, 300));
  if (links.length) console.log(`Stopped streaming, recording, the replay buffer and the Virtual Camera in ${links.map(l => l.label).join(' and ')}.`);
}

function shutdown() {
  console.log('\nSaving and shutting down…');
  store.save();
  obs.stop();
  streamHealth.stop();
  cameras.stop();
  sound.stop();
  try { replays.stop(); } catch {}
  try { tunnel.stop(); } catch {}
  try { scores.stop(); } catch {}
  try { tables.stop(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Started by the Score Overlays window (scripts/launcher.js): it asks us to stop, and if the window's helper
// goes away we stop too (as closing the old terminal window did).
if (process.send) {
  process.on('message', m => {
    if (m === 'shutdown') shutdown();
    else if (m === 'stop-obs-outputs') stopObsOutputs().finally(() => { try { process.send('obs-outputs-stopped'); } catch {} });
  });
  process.on('disconnect', shutdown);
}
