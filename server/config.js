// Loading and saving of everything in config/ plus a few paths.
import fs from 'node:fs';
import { FORMATIONS } from '../public/shared/formations.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_DIR = path.join(ROOT, 'config');
export const TEAMS_DIR = path.join(CONFIG_DIR, 'teams');
export const DATA_DIR = path.join(ROOT, 'data');
// start.bat asks each time whether to use remote access (the Cloudflare tunnel) and saves the answer here
export const REMOTE_FILE = path.join(DATA_DIR, 'remote.json');
// what start.bat found last time (problems and warnings), shown in the dock's pre-match check
export const START_RESULTS_FILE = path.join(DATA_DIR, 'start-results.json');
/** Remote access wanted this time? (true unless start.bat was told no) */
export const remoteWanted = (file = REMOTE_FILE) => readJson(file, {})?.use !== false;
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const FONTS_DIR = path.join(PUBLIC_DIR, 'assets', 'fonts');
export const LOGOS_DIR = path.join(PUBLIC_DIR, 'assets', 'logos');

for (const d of [DATA_DIR, TEAMS_DIR, LOGOS_DIR]) fs.mkdirSync(d, { recursive: true });

// ---------- .env ----------
export function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file)) {
    try { process.loadEnvFile(file); } catch (err) { console.warn('[config] could not read .env:', err.message); }
  }
  let pin = String(process.env.CONTROL_PIN || '').trim();
  let generatedPin = false;
  if (!pin) {
    pin = String(crypto.randomInt(100000, 999999));
    generatedPin = true;
  }
  return {
    port: Number(process.env.PORT) || 3000,
    pin,
    generatedPin,
    // Remote access (optional): a Cloudflare Tunnel token, and the address it was given in Cloudflare.
    tunnel: {
      token: String(process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim(),
      publicUrl: String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
      binary: String(process.env.CLOUDFLARED_PATH || '').trim(),
    },
    obs: {
      host: process.env.OBS_HOST || '127.0.0.1',
      port: Number(process.env.OBS_PORT) || 4455,
      password: process.env.OBS_PASSWORD || undefined,
    },
    // The portable Replay OBS (clean camera, Replay Buffer)
    replayObs: {
      host: process.env.REPLAY_OBS_HOST || '127.0.0.1',
      port: Number(process.env.REPLAY_OBS_PORT) || 4456,
      password: process.env.REPLAY_OBS_PASSWORD || undefined,
    },
  };
}

/**
 * Set lines in .env (e.g. the remote-access key from an imported settings file). Other lines and comments are kept;
 * a key that's already there is changed in place, a new one goes at the end.
 */
export function setEnvValues(values) {
  const file = path.join(ROOT, '.env');
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  for (const [key, raw] of Object.entries(values)) {
    const value = String(raw ?? '').replace(/[\r\n]/g, '');
    const re = new RegExp(`^[ \\t]*${key}[ \\t]*=.*$`, 'm');
    if (re.test(text)) text = text.replace(re, `${key}=${value}`);
    else text += `${text && !text.endsWith('\n') ? nl : ''}${key}=${value}${nl}`;
    process.env[key] = value;
  }
  fs.writeFileSync(file, text);
}

// ---------- JSON helpers ----------
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`[config] could not parse ${path.relative(ROOT, file)}: ${err.message}`);
    return fallback;
  }
}

/** Write JSON atomically (temp file + rename), retrying briefly for Windows file locks. */
export function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  const text = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, text);
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (i === 4) { fs.writeFileSync(file, text); try { fs.unlinkSync(tmp); } catch {} return; }
      const until = Date.now() + 20; while (Date.now() < until) { /* brief spin for AV/indexer locks */ }
    }
  }
}

// ---------- theme ----------
export const DEFAULT_THEME = {
  clubName: 'My Club',
  clubLogo: '',
  // a logo in the top-right corner of the picture, always on (it steps aside for replays and full-screen boards)
  cornerLogo: { url: '', height: 90, opacity: 100 },
  // camera swipe: a picture (e.g. a channel logo) in place of the badge and the words; none = badge and words
  cameraSwipeImage: { url: '', height: 300 },
  // the team colour strips beside the names on the scorebug: 'both', 'home' or 'none'
  scorebugColours: 'home',
  colors: {
    panel: '#0f1722', panelAlt: '#1b2636', panelText: '#ffffff', muted: '#9fb0c6',
    accent: '#f5c400', accentText: '#0f1722', clock: '#ffffff', clockBg: '#000000',
    yellow: '#ffd200', red: '#e3121b', green: '#20c060',
  },
  fonts: { heading: 'Norwester', body: 'Barlow' },
  labels: {
    goal: 'GOAL!', ownGoal: 'OWN GOAL', kickOff: 'KICK OFF', halfTime: 'HALF TIME', fullTime: 'FULL TIME',
    startingXI: 'STARTING XI', substitutes: 'SUBSTITUTES', manager: 'MANAGER', substitution: 'SUBSTITUTION',
    yellowCard: 'YELLOW CARD', redCard: 'RED CARD', secondYellow: 'SECOND YELLOW', versus: 'VS',
    extraTime: 'ET', penalties: 'PENS', shootout: 'PENALTIES', suddenDeath: 'SUDDEN DEATH', win: 'WIN',
    aggregate: 'AGG', replay: 'REPLAY', slowMo: 'SLOW MO', cameraSwipe: 'Ross County TV',
    advertTag: 'In partnership with',
  },
  timings: { lowerThirdSec: 6, stingMs: 2600 },
};

function mergeDeep(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? mergeDeep(base[k], v) : v;
  }
  return out;
}

// Theme edits made in the app are saved to data/theme.json (ignored by git), so pulling
// updates never clashes with them. config/theme.json is only the starting default.
const USER_THEME = path.join(DATA_DIR, 'theme.json');
const DEFAULT_THEME_FILE = path.join(CONFIG_DIR, 'theme.json');

export function loadTheme() {
  const saved = fs.existsSync(USER_THEME) ? readJson(USER_THEME, null) : null;
  // One-off: the lower-third default went from 8 s to 6 s. A saved theme still on the old default moves to 6 s
  // (once; choosing 8 again later sticks).
  if (saved && !saved.migratedLt6) {
    if (saved.timings?.lowerThirdSec === 8) saved.timings.lowerThirdSec = 6;
    saved.migratedLt6 = true;
    try { writeJsonAtomic(USER_THEME, saved); } catch {}
  }
  // One-off: the house fonts became Norwester (headings, big numbers) and Barlow (everything else). A saved theme
  // still on the old heading default moves over (once; choosing another font later sticks).
  if (saved && !saved.migratedNorwester) {
    if (!saved.fonts || saved.fonts.heading === 'Barlow Condensed') saved.fonts = { ...(saved.fonts || {}), heading: 'Norwester', body: saved.fonts?.body || 'Barlow' };
    saved.migratedNorwester = true;
    try { writeJsonAtomic(USER_THEME, saved); } catch {}
  }
  return mergeDeep(DEFAULT_THEME, saved || readJson(DEFAULT_THEME_FILE, {}));
}

export function saveTheme(theme) {
  const clean = mergeDeep(DEFAULT_THEME, theme);
  writeJsonAtomic(USER_THEME, clean);
  return clean;
}

/** Fonts available locally: public/assets/fonts/<Family>/<weight>.woff2 */
export function listFonts() {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(FONTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
  for (const d of dirs) {
    const files = fs.readdirSync(path.join(FONTS_DIR, d.name)).filter(f => /\.(woff2?|ttf|otf)$/i.test(f));
    const faces = files.map(f => {
      const m = f.match(/^(\d{3})(-italic)?\./i);
      return { file: f, weight: m ? Number(m[1]) : 400, italic: !!(m && m[2]) };
    });
    if (faces.length) out.push({ family: d.name, faces });
  }
  return out.sort((a, b) => a.family.localeCompare(b.family));
}

const cssStr = s => String(s).replace(/[^\w #.,()%-]/g, '');

// Fonts drawn in capitals only (their lowercase is small capitals): headings in them are always shown in capitals.
export const CAPITALS_FONTS = new Set(['Norwester']);

/** Generated stylesheet: @font-face for local fonts + CSS variables from the theme. */
export function themeCss(theme) {
  const fmt = f => ({ woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' })[f.split('.').pop().toLowerCase()];
  let css = '/* generated from config/theme.json */\n';
  for (const font of listFonts()) {
    // A font with one weight (e.g. Norwester) is used at every weight, so the browser never fakes a bold of it.
    const oneWeight = font.faces.filter(f => !f.italic).length === 1;
    for (const face of font.faces) {
      const weight = oneWeight && !face.italic ? '100 900' : face.weight;
      const url = `/assets/fonts/${encodeURIComponent(font.family)}/${encodeURIComponent(face.file)}`;
      css += `@font-face{font-family:"${cssStr(font.family)}";src:url("${url}") format("${fmt(face.file)}");font-weight:${weight};font-style:${face.italic ? 'italic' : 'normal'};font-display:block}\n`;
    }
  }
  css += ':root{\n';
  for (const [k, v] of Object.entries(theme.colors)) css += `  --c-${k.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}:${cssStr(v)};\n`;
  css += `  --font-heading:"${cssStr(theme.fonts.heading)}", "Arial Narrow", sans-serif;\n`;
  css += `  --font-body:"${cssStr(theme.fonts.body)}", Arial, sans-serif;\n`;
  css += `  --heading-case:${CAPITALS_FONTS.has(theme.fonts.heading) ? 'uppercase' : 'none'};\n`;
  css += '}\n';
  return css;
}

// ---------- OBS ----------
export function loadObsConfig() {
  return { mainScene: '', scenes: [], ...readJson(path.join(CONFIG_DIR, 'obs.json'), {}) };
}

// ---------- teams ----------
const slug = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export function normaliseTeam(raw, id) {
  const t = raw || {};
  const used = new Set();
  const squad = (Array.isArray(t.squad) ? t.squad : []).map((p, i) => {
    let pid = p.id ? String(p.id) : `p${p.number ?? i}-${slug(p.name)}`;
    while (used.has(pid)) pid += 'x';
    used.add(pid);
    return {
      id: pid,
      number: p.number === '' || p.number == null ? null : Number(p.number),
      name: String(p.name || '').trim(),
      position: ['GK', 'DEF', 'MID', 'FWD'].includes(p.position) ? p.position : 'MID',
    };
  }).filter(p => p.name);
  return {
    id,
    name: String(t.name || id),
    short: String(t.short || t.name || id).toUpperCase().slice(0, 4),
    colors: { primary: '#333333', secondary: '#ffffff', text: '#ffffff', ...(t.colors || {}) },
    logo: t.logo || '',
    manager: String(t.manager || '').trim().slice(0, 40),
    formation: FORMATIONS.includes(t.formation) ? t.formation : '', // last formation used (the Lineups tab remembers it)
    squad,
  };
}

export function listTeams() {
  const files = fs.readdirSync(TEAMS_DIR).filter(f => f.endsWith('.json'));
  return files.map(f => normaliseTeam(readJson(path.join(TEAMS_DIR, f), {}), f.replace(/\.json$/, '')))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function loadTeam(id) {
  const file = path.join(TEAMS_DIR, `${safeId(id)}.json`);
  if (!fs.existsSync(file)) return null;
  return normaliseTeam(readJson(file, {}), safeId(id));
}

export function safeId(id) {
  const s = slug(id);
  if (!s) throw new Error('Invalid team id');
  return s;
}

export function saveTeam(team) {
  const id = safeId(team.id || team.name);
  const clean = normaliseTeam(team, id);
  const { id: _omit, ...toWrite } = clean;
  writeJsonAtomic(path.join(TEAMS_DIR, `${id}.json`), toWrite);
  return clean;
}

export function deleteTeam(id) {
  fs.rmSync(path.join(TEAMS_DIR, `${safeId(id)}.json`), { force: true });
}

// ---------- uploads ----------
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp', 'image/gif': 'gif' };

export function saveLogo(nameHint, contentType, buffer) {
  const ext = IMAGE_TYPES[String(contentType).split(';')[0].trim()];
  if (!ext) throw new Error('Unsupported image type (use PNG, JPG, SVG, WebP or GIF)');
  if (!buffer?.length) throw new Error('Empty upload');
  const base = slug(String(nameHint || 'logo').replace(/\.[a-z0-9]+$/i, '')) || 'logo';
  let name = `${base}.${ext}`;
  let n = 1;
  while (fs.existsSync(path.join(LOGOS_DIR, name))) name = `${base}-${++n}.${ext}`;
  fs.writeFileSync(path.join(LOGOS_DIR, name), buffer);
  return `/assets/logos/${name}`;
}

export function listLogos() {
  return fs.readdirSync(LOGOS_DIR).filter(f => /\.(png|jpe?g|svg|webp|gif)$/i.test(f)).map(f => `/assets/logos/${f}`);
}
