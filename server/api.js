// REST API: used by the Lineups / Teams / Theme pages and the dock (uploads, exports, backup).
import express from 'express';
import {
  listTeams, saveTeam, deleteTeam, loadTheme, saveTheme, listFonts, saveLogo, listLogos, loadTeam,
} from './config.js';
import { pinFromRequest, clientIp, viaTunnel } from './auth.js';
import { sampleState, PREVIEW_SCENES } from './preview.js';
import { exportJson, exportCsv } from './export.js';
import { exportBackup, importBackup, describeBackup, lockBackup, unlockBackup } from './backup.js';
import { listAutoBackups, readAutoBackup } from './auto-backup.js';

export function createApi({ store, auth, demo, onThemeChange, snapshot, replays, health, commit = null, remote = null, testVideo = null, adverts = null, sound = null }) {
  const api = express.Router();
  // A settings backup carries badge images, so it may be bigger than everything else the API receives.
  const smallJson = express.json({ limit: '1mb' });
  const bigJson = express.json({ limit: '50mb' });
  api.use((req, res, next) => (req.path.startsWith('/backup/') ? bigJson : smallJson)(req, res, next));

  const requirePin = (req, res, next) => {
    const r = auth.check(pinFromRequest(req), clientIp(req));
    if (!r.ok) return res.status(401).json({ ok: false, error: r.error });
    next();
  };

  const run = (res, action, payload) => {
    const r = store.dispatch(action, payload, { source: 'http' });
    res.status(r.ok ? 200 : 400).json(r);
  };

  // ---------- reads: open on this PC and the Wi-Fi, PIN needed through the tunnel ----------
  api.use((req, res, next) => (viaTunnel(req) && req.path !== '/auth' ? requirePin(req, res, next) : next()));
  api.get('/state', (req, res) => res.json(snapshot()));
  api.get('/teams', (req, res) => res.json(listTeams()));
  api.get('/theme', (req, res) => res.json(loadTheme()));
  // the Theme tab's live preview: sample graphics on a copy of the match (the real one is never touched)
  api.get('/preview-state', (req, res) => {
    const scene = PREVIEW_SCENES.includes(req.query.scene) ? req.query.scene : 'goal';
    try { res.json({ ok: true, state: sampleState({ state: store.state, theme: loadTheme(), scene }) }); }
    catch (err) { res.status(500).json({ ok: false, error: err.message }); }
  });
  api.get('/fonts', (req, res) => res.json(listFonts().map(f => f.family)));
  api.get('/logos', (req, res) => res.json(listLogos()));

  api.post('/auth', (req, res) => {
    const r = auth.check(req.body?.pin, clientIp(req));
    res.status(r.ok ? 200 : 401).json(r);
  });

  // Everything below needs the PIN.
  api.use(requirePin);

  // ---------- remote access on/off (Settings → General): starts or stops the Cloudflare tunnel straight away ----------
  api.post('/remote', (req, res) => {
    if (!remote?.toggle) return res.status(404).json({ ok: false, error: 'Not available' });
    if (!remote.get().token) return res.status(400).json({ ok: false, error: 'Remote access isn\'t set up on this PC (see SETUP.md)' });
    try { remote.toggle(!!req.body?.on); res.json({ ok: true }); } catch (err) { res.status(500).json({ ok: false, error: err.message }); }
  });

  // ---------- pre-match health check ----------
  api.get('/health', async (req, res) => {
    try { res.json(await health()); } catch (err) { res.status(500).json({ ok: false, error: err.message }); }
  });

  // ---------- match actions (the Lineups / Teams pages) ----------
  api.post('/action', (req, res) => run(res, req.body?.action, req.body?.payload));

  // ---------- config editing ----------
  api.post('/teams', (req, res) => {
    try {
      const team = saveTeam(req.body || {});
      store.dispatch('team.refresh', { teamId: team.id });
      res.json({ ok: true, team });
    } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });
  api.delete('/teams/:id', (req, res) => {
    const s = store.state;
    if (s.teams.home.id === req.params.id || s.teams.away.id === req.params.id) {
      return res.status(400).json({ ok: false, error: 'That team is in the current match. Pick different teams first.' });
    }
    if (!loadTeam(req.params.id)) return res.status(404).json({ ok: false, error: 'Team not found' });
    deleteTeam(req.params.id);
    res.json({ ok: true });
  });
  api.put('/theme', (req, res) => {
    try { const theme = saveTheme(req.body || {}); onThemeChange(); res.json({ ok: true, theme }); } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });
  api.post('/upload', express.raw({ type: 'image/*', limit: '10mb' }), (req, res) => {
    try { res.json({ ok: true, url: saveLogo(req.query.name, req.get('content-type'), req.body) }); } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });

  // ---------- test video (Settings: a looping video in place of the camera, for testing) ----------
  const tvReply = async (res, fn) => {
    try { await fn(); res.json({ ok: true, ...testVideo.status() }); } catch (err) { res.status(400).json({ ok: false, error: err.message, ...testVideo.status() }); }
  };
  api.get('/test-video', (req, res) => res.json({ ok: true, ...testVideo.status() }));
  // the video itself is the request body (streamed to disk: it can be big)
  api.post('/test-video/file', (req, res) => tvReply(res, () => testVideo.upload(req, req.query.name, Number(req.get('content-length')) || 0)));
  api.post('/test-video', (req, res) => tvReply(res, () => testVideo.set({ on: req.body?.on, sound: req.body?.sound })));
  api.delete('/test-video', (req, res) => tvReply(res, () => testVideo.remove()));

  // ---------- adverts (the Adverts tab): videos streamed to disk, a picture for each, and the buttons ----------
  const adReply = async (res, fn) => {
    try { const r = await fn(); res.json({ ok: true, ...adverts.status(), ...(r && typeof r === 'object' && !Buffer.isBuffer(r) ? { added: r.id } : {}) }); } catch (err) { res.status(400).json({ ok: false, error: err.message, ...adverts.status() }); }
  };
  api.post('/adverts/file', (req, res) => adReply(res, () => adverts.upload(req, req.query.name, Number(req.get('content-length')) || 0, req.query.durationMs)));
  api.post('/adverts/:id/thumb', express.raw({ type: 'image/*', limit: '2mb' }), (req, res) => adReply(res, () => { adverts.setThumb(req.params.id, req.body); }));
  api.get('/adverts/:id/thumb', (req, res) => {
    try { res.set('Cache-Control', 'max-age=86400').sendFile(adverts.thumbPath(req.params.id), err => { if (err && !res.headersSent) res.status(404).end(); }); } catch { res.status(404).end(); }
  });
  api.post('/adverts', (req, res) => adReply(res, async () => {
    const b = req.body || {};
    switch (b.op) {
      case 'play': return void adverts.play(b.id || null);
      case 'skip': return void adverts.skip();
      case 'stop': return void adverts.stop();
      case 'update': return void adverts.update(b.id, { name: b.name, on: b.on });
      case 'remove': return void await adverts.remove(b.id);
      case 'order': return void adverts.order(b.ids);
      case 'options': return void adverts.options(b.options || {});
      default: throw new Error('Unknown adverts request');
    }
  }));

  // ---------- settings backup (export on one device, import on another) ----------
  // The file is locked with a password chosen at export, so a lost or forwarded copy can't be read.
  api.post('/backup/export', (req, res) => {
    try {
      const file = lockBackup(exportBackup({ store, replays, sound, commit, remote: remote?.get() }), req.body?.password);
      res.attachment(`score-overlays-settings-${dateStamp().slice(0, 8)}.json`).json(file);
    } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });
  // the automatic backups made before each update (data/backups on this PC): listed, then one is fetched and goes
  // through the same describe → import steps as a file
  api.post('/backup/auto/list', (req, res) => {
    res.json({ ok: true, backups: listAutoBackups() });
  });
  api.post('/backup/auto/get', (req, res) => {
    try { res.json({ ok: true, backup: readAutoBackup(req.body?.name) }); } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });
  api.post('/backup/describe', (req, res) => {
    try { res.json({ ok: true, ...describeBackup(unlockBackup(req.body?.backup, req.body?.password)) }); } catch (err) { res.status(400).json({ ok: false, error: err.message, locked: err.locked }); }
  });
  api.post('/backup/import', (req, res) => {
    try {
      const r = importBackup(unlockBackup(req.body?.backup, req.body?.password), {
        store, replays, sound, onThemeChange, onRemote: remote?.set,
        teamsMode: req.body?.teamsMode === 'replace' ? 'replace' : 'merge',
        includeMatch: !!req.body?.includeMatch,
        includeRemote: req.body?.includeRemote !== false,
      });
      res.json({ ok: true, ...r });
    } catch (err) { res.status(400).json({ ok: false, error: err.message }); }
  });

  // ---------- demo ----------
  api.post('/demo/start', (req, res) => { try { demo.start(); res.json({ ok: true }); } catch (err) { res.status(400).json({ ok: false, error: err.message }); } });
  api.post('/demo/stop', (req, res) => { demo.stop(); res.json({ ok: true }); });

  // ---------- export ----------
  api.get('/export.json', (req, res) => {
    res.attachment(`match-${dateStamp()}.json`).json(exportJson(store.state));
  });
  api.get('/export.csv', (req, res) => {
    res.attachment(`match-${dateStamp()}.csv`).type('text/csv').send(exportCsv(store.state));
  });

  api.use((req, res) => res.status(404).json({ ok: false, error: 'Not found' }));
  return api;
}

function dateStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
