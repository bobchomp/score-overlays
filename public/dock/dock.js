import { MatchSocket, esc } from '/shared/socket.js';
import {
  displayMs, formatClock, findPlayer, otherSide, onPitch, yellowCount, isSentOff, PLAYING_PERIODS, shootoutSummary, aggregate,
} from '/shared/match.js';
import { getPin, setPin, clearPin } from '/shared/pin.js';
import { initReplays } from '/dock/replays.js';
import { initSound } from '/dock/sound.js';
import { initAdverts } from '/dock/adverts.js';
import { initHealth } from '/dock/health.js';
import { initObsSetup } from '/dock/obs-setup.js';
import { initBackup } from '/dock/backup.js';
import { TABLE_LEAGUES, tablePages, tickedLeagues } from '/shared/tables.js';

window.__appReady = true; // the code started (see /shared/legacy.js)
// The real visible height: on iPad Safari 100vh includes the part hidden behind the toolbar.
const setAppHeight = () => document.documentElement.style.setProperty('--app-h', `${window.innerHeight}px`);
setAppHeight();
window.addEventListener('resize', setAppHeight);
window.addEventListener('orientationchange', () => setTimeout(setAppHeight, 300));
const $ = id => document.getElementById(id);

// On this PC, keep the "Match Control is offline" page for when the server isn't running (server/offline.js).
// Remotely, the Cloudflare Worker does that (and a phone with no signal shouldn't blame the PC).
if ('serviceWorker' in navigator && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
let snap = null;
let streamHealth = null; // from the main OBS, every 2 s (server/stream-health.js); null when OBS isn't connected
let replaysUi = null; // Replays tab (isolated: errors there never stop match control)
let soundUi = null;   // Sound tab and the Live tab's Sound box (isolated the same way)
let advertsUi = null; // Adverts tab (isolated the same way)

// ------------------------------------------------------------------ socket + PIN
const sock = new MatchSocket({
  role: 'control',
  page: 'dock',
  pin: getPin(),
  onState(msg) {
    snap = msg;
    if (!$('loading-screen').hidden) { $('loading-screen').hidden = true; clearTimeout(loadingSlow); }
    render();
    try { replaysUi?.render(msg); } catch (err) { console.warn('replays tab:', err); }
    try { soundUi?.snap(); } catch (err) { console.warn('sound tab:', err); }
    try { advertsUi?.render(msg); } catch (err) { console.warn('adverts tab:', err); }
  },
  onStatus(connected) {
    $('banner-offline').hidden = connected;
    $('dot-server').classList.toggle('on', connected);
    document.body.classList.toggle('offline', !connected);
    // still loading and the server can't be reached: say so now (the cover hides the offline banner)
    if (!connected && !$('loading-screen').hidden) $('loading-slow').hidden = false;
  },
  onMessage(msg) {
    if (msg.type === 'stream') { streamHealth = msg.health; renderStream(); checkStreamAlert(streamHealth); }
    else if (msg.type === 'cameras') { cams.list = msg.list; cams.pictures = msg.pictures || {}; renderCameras(); soundUi?.pictures(cams.pictures); }
    else if (msg.type === 'camera-pictures') { cams.pictures = msg.pictures || {}; showCameraPictures(); soundUi?.pictures(cams.pictures); }
    else if (msg.type === 'sound') { try { soundUi?.status(msg.sound); } catch (err) { console.warn('sound tab:', err); } }
    else if (msg.type === 'sound-meters') { try { soundUi?.meters(msg.levels); } catch {} }
  },
  onAuth(msg) {
    if (msg.ok) { $('pin-screen').hidden = true; return; }
    $('pin-screen').hidden = false;
    $('pin-error').textContent = getPin() ? msg.error || 'Wrong PIN' : '';
    $('pin-input').focus();
  },
});

if (!getPin()) $('pin-screen').hidden = false;
// "Loading data…" covers the dock until the first data arrives; after 12 s it offers a reload
const loadingSlow = setTimeout(() => { $('loading-slow').hidden = false; }, 12000);
$('loading-reload').addEventListener('click', () => location.reload());
// clicks and keys do nothing while it's up (the PIN screen, above it, still works)
for (const t of ['keydown', 'keyup']) document.addEventListener(t, e => { if (!$('loading-screen').hidden && $('pin-screen').hidden && !e.target.closest?.('#loading-screen')) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
try { replaysUi = initReplays({ sock, toast, promptSheet, openSheet, closeSheet, getSnap: () => snap }); } catch (err) { console.warn('replays tab failed to start:', err); }

// ------------------------------------------------------------------ tabs: Live / Lineups / Settings (General | Teams | Theme)
// Lineups, Teams and Theme are the setup screen's pages, loaded in a frame the first time they're opened.
let subTab = 'general';
try { subTab = localStorage.getItem('dock-subtab') || 'general'; } catch {}
function showFrame(id, show) {
  const box = $(id);
  box.hidden = !show;
  if (!show) return;
  const f = box.querySelector('iframe');
  if (!f.src) f.src = f.dataset.src;
  else { try { f.contentWindow.postMessage({ type: 'refresh' }, location.origin); } catch {} } // pick up teams saved elsewhere
}
/** The Cameras card is the same one on the Live and Adverts tabs: it moves into the Adverts tab while that's open. */
let camCardHome = null;
function moveCamCard(toAdverts) {
  const card = $('cam-card');
  if (!camCardHome) { camCardHome = document.createComment('cam-card'); card.before(camCardHome); }
  if (toAdverts && card.parentElement !== $('ads-cam-slot')) $('ads-cam-slot').append(card);
  else if (!toAdverts && card.previousSibling !== camCardHome) camCardHome.after(card);
}

function setTab(tab, sub) {
  if (!['live', 'sound', 'adverts', 'setup', 'settings'].includes(tab)) tab = 'live';
  if (sub) subTab = sub;
  if (!['general', 'replays', 'teams', 'theme'].includes(subTab)) subTab = 'general';
  document.querySelectorAll('[data-dock-tab]').forEach(b => b.classList.toggle('active', b.dataset.dockTab === tab));
  document.querySelectorAll('[data-sub-tab]').forEach(b => b.classList.toggle('active', b.dataset.subTab === subTab));
  const settings = tab === 'settings';
  $('app').hidden = tab !== 'live';
  $('sound-app').hidden = tab !== 'sound';
  $('ads-app').hidden = tab !== 'adverts';
  moveCamCard(tab === 'adverts');
  showFrame('setup-app', tab === 'setup');
  $('settings-tabs').hidden = !settings;
  $('settings-app').hidden = !(settings && subTab === 'general');
  $('replays-settings-app').hidden = !(settings && subTab === 'replays');
  showFrame('teams-app', settings && subTab === 'teams');
  showFrame('theme-app', settings && subTab === 'theme');
  try { localStorage.setItem('dock-tab', tab); localStorage.setItem('dock-subtab', subTab); } catch {}
}
document.querySelectorAll('[data-dock-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.dockTab)));
document.querySelectorAll('[data-sub-tab]').forEach(b => b.addEventListener('click', () => setTab('settings', b.dataset.subTab)));
// ?tab=setup|teams|theme|settings|live opens that tab (the old /setup address lands here).
const urlTab = new URLSearchParams(location.search).get('tab');
if (urlTab) {
  history.replaceState(null, '', location.pathname);
  if (['teams', 'theme', 'replays'].includes(urlTab)) setTab('settings', urlTab); else setTab(urlTab);
} else {
  try { setTab(localStorage.getItem('dock-tab') || 'live'); } catch { setTab('live'); }
}
try { soundUi = initSound({ sock, toast, setTab, getSnap: () => snap, cutTo: name => cutTo(name), getPin }); } catch (err) { console.warn('sound tab failed to start:', err); }
try { advertsUi = initAdverts({ sock, toast, setTab, ask, getPin, onPicture: () => showCameraPictures() }); } catch (err) { console.warn('adverts tab failed to start:', err); }
let obsSetup = null, healthCheck = null;
try { obsSetup = initObsSetup({ sock, toast, openSheet, closeSheet, onDone: () => healthCheck?.run() }); } catch (err) { console.warn('OBS setup failed to start:', err); }
try { healthCheck = initHealth({ sock, toast, setTab, afterRun: () => obsSetup?.refreshBanner() }); } catch (err) { console.warn('health check failed to start:', err); }
try { initBackup({ toast, openSheet, closeSheet, getPin }); } catch (err) { console.warn('backup failed to start:', err); }
$('pin-form').addEventListener('submit', e => {
  e.preventDefault();
  const pin = $('pin-input').value.trim();
  setPin(pin);
  $('pin-input').value = '';
  sock.setPin(pin);
});

async function act(action, payload) {
  const r = await sock.action(action, payload);
  if (!r.ok) toast(r.error || 'Failed', true);
  return r;
}

// ------------------------------------------------------------------ toast
let toastTimer;
function toast(text, error = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('error', error);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 3500 : 1800);
}

// ------------------------------------------------------------------ sheet (modal)
let sheetOnClose = null;
function openSheet(title, html, onClose, actionsHtml = '') {
  $('sheet-title').textContent = title;
  $('sheet-actions').innerHTML = actionsHtml;
  $('sheet-body').innerHTML = html;
  $('sheet').hidden = false;
  sheetOnClose = onClose || null;
  $('sheet-body').scrollTop = 0;
}
function closeSheet() {
  // A card borrowed from another tab (e.g. the scores & table options) goes back where it lives.
  $('sheet-body').querySelectorAll('[data-sheet-home]').forEach(el => $(el.dataset.sheetHome).append(el));
  $('sheet').hidden = true;
  $('sheet-body').innerHTML = '';
  $('sheet-actions').innerHTML = '';
  const cb = sheetOnClose; sheetOnClose = null;
  if (cb) cb();
}
$('sheet').addEventListener('click', e => {
  if (e.target === $('sheet') || e.target.closest('[data-sheet-close]')) closeSheet();
});

/** Confirmation dialog (styled to match the dock instead of the browser's confirm()). */
function ask(message, okLabel = 'Yes', danger = false) {
  return new Promise(resolve => {
    let answered = false;
    openSheet('Are you sure?', `<p>${esc(message)}</p>
      <div class="row"><button class="btn grow" data-sheet-close>Cancel</button>
      <button class="btn grow ${danger ? 'danger' : 'primary'}" id="ask-ok">${esc(okLabel)}</button></div>`,
    () => { if (!answered) resolve(false); });
    $('ask-ok').onclick = () => { answered = true; closeSheet(); resolve(true); };
  });
}

/** Prompt for a value (styled to match the dock instead of the browser's prompt()). */
function promptSheet(title, label, value = '', placeholder = '') {
  return new Promise(resolve => {
    let answered = false;
    openSheet(title, `<form id="prompt-form"><label class="field">${esc(label)}
      <input class="input" id="prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off"></label>
      <div class="row"><button type="button" class="btn grow" data-sheet-close>Cancel</button><button class="btn grow primary">OK</button></div></form>`,
    () => { if (!answered) resolve(null); });
    const input = $('prompt-input');
    input.focus(); input.select();
    $('prompt-form').onsubmit = e => { e.preventDefault(); answered = true; const v = input.value; closeSheet(); resolve(v); };
  });
}

// ------------------------------------------------------------------ player picker
/**
 * Show a player list for one side and resolve with the chosen player id (or null).
 * opts: { title, side, filter(p) → bool, mark(p) → html, top: html, extra: [{label, value}] }
 */
function pickPlayer({ title, side, sections, top = '', bottom = '', actions = '', onReady }) {
  return new Promise(resolve => {
    let answered = false;
    const t = snap.state.teams[side];
    const btn = (p, opts = {}) => `<button class="btn pbtn" data-pid="${esc(p.id)}" ${opts.disabled ? 'disabled' : ''}>
      <span class="n">${esc(p.number ?? '')}</span><span>${esc(p.name)}</span>${opts.mark || ''}<span class="pos">${esc(p.position)}</span></button>`;
    const body = sections.map(s => s.players.length
      ? `<h4>${esc(s.label)}</h4>${s.players.map(p => btn(p, s.opts?.(p) || {})).join('')}` : '').join('');
    openSheet(title, `${top}<div class="plist">${body || `<p class="muted">No players in the ${esc(t.short || side)} squad. Add them in Settings → Teams.</p>`}</div>${bottom}`,
      () => { if (!answered) resolve(undefined); }, actions);
    $('sheet-body').querySelectorAll('[data-pid]').forEach(b => {
      b.onclick = () => { answered = true; closeSheet(); resolve(b.dataset.pid); };
    });
    $('sheet-body').querySelectorAll('[data-pick-none]').forEach(b => {
      b.onclick = () => { answered = true; closeSheet(); resolve(null); };
    });
    onReady?.();
  });
}

function sortByNumber(list) {
  return [...list].sort((a, b) => (a.number ?? 999) - (b.number ?? 999));
}

/** Players split into "On the pitch" and "Others", so the likely choice is first. */
function sideSections(side, { opts } = {}) {
  const st = snap.state;
  const t = st.teams[side];
  const on = onPitch(t, st.events, side);
  const squad = sortByNumber(t.squad);
  if (!on.size) return [{ label: 'Squad', players: squad, opts }];
  return [
    { label: 'On the pitch', players: squad.filter(p => on.has(p.id)), opts },
    { label: 'Others', players: squad.filter(p => !on.has(p.id)), opts },
  ];
}

function cardMarks(side) {
  return p => {
    const ev = snap.state.events;
    if (isSentOff(ev, side, p.id)) return { mark: '<span class="tag red">sent off</span>', disabled: true };
    if (yellowCount(ev, side, p.id)) return { mark: '<span class="tag">booked</span>' };
    return {};
  };
}

// ------------------------------------------------------------------ flows
/**
 * Save a replay the moment a goal / card / sub button is pressed (while it's still in the buffer). Once the event
 * is logged, link() joins the clip to it and the server names it from the match ("44' Red card - Airdrie - Tom
 * Reid"); drop() removes it if the popup is closed without one. Replay problems never get in the way of logging.
 */
function eventClip(setting, tag, side) {
  const rs = snap.replay?.settings;
  let clip = null;
  if (rs && rs[setting] !== false && !snap.replay.saveBlocked) {
    clip = sock.request({ type: 'replay', op: 'mark', args: { tag, side, silent: true } })
      .then(r => (r.ok && r.clip ? r.clip.id : null)).catch(() => null);
  }
  return {
    async link(eventId) {
      if (!clip) return;
      const id = await clip; clip = null;
      if (id && eventId) sock.request({ type: 'replay', op: 'link', args: { id, eventId } }).catch(() => {});
    },
    async drop() {
      if (!clip) return;
      const id = await clip; clip = null;
      if (id) sock.request({ type: 'replay', op: 'delete', args: { id } }).catch(() => {});
    },
  };
}

async function goalFlow(side, existing = null) {
  let penalty = existing?.penalty || false;
  let ownGoal = existing?.ownGoal || false;
  let pending = null; // goal already on the scorebug, waiting for its scorer
  const short = s => snap.state.teams[s].short || s.toUpperCase();

  const clip = existing ? null : eventClip('autoGoalClip', 'Goal', side);

  // A new goal goes on the scorebug straight away; the popup then asks for the scorer.
  if (!existing) {
    const r = await act('goal.add', { team: side, playerId: null, penalty, ownGoal, pending: true });
    if (!r.ok) { clip?.drop(); return; }
    pending = r.result.event;
    clip?.link(pending.id);
    toast(`Goal ${short(side)} ${pending.minute}'`);
  }

  for (;;) {
    const squadSide = ownGoal ? otherSide(side) : side;
    const top = `${pending ? `<p class="pending-note">✓ Goal ${esc(short(side))} ${esc(pending.minute)}' is on the scorebug. Pick the scorer to show their name, or close this and add them later with Edit.</p>` : ''}
      <div class="opts">
      <button class="tog ${penalty ? 'on' : ''}" id="opt-pen">Penalty</button>
      <button class="tog ${ownGoal ? 'on' : ''}" id="opt-og">Own goal</button></div>
      ${ownGoal ? `<p class="hint">Own goal: pick the ${esc(short(squadSide))} player who scored it.</p>` : ''}`;
    const bottom = `<div class="row"><button class="btn grow" data-pick-none>${
      pending ? 'Close: scorer unknown (add later with Edit)' : existing ? 'No scorer' : 'Scorer unknown / add later'}</button></div>`;
    let toggled = null;
    const pid = await pickPlayer({
      title: pending ? `Who scored? ${short(side)} ${pending.minute}'` : `${existing ? 'Edit goal' : 'Goal'}: ${short(side)}`,
      side: squadSide,
      sections: sideSections(squadSide),
      top, bottom,
      onReady() {
        $('opt-pen').onclick = () => { toggled = 'pen'; closeSheet(); };
        $('opt-og').onclick = () => { toggled = 'og'; closeSheet(); };
      },
    });
    if (toggled === 'pen' || toggled === 'og') {
      if (toggled === 'pen') { penalty = !penalty; if (penalty) ownGoal = false; }
      else { ownGoal = !ownGoal; if (ownGoal) penalty = false; }
      if (pending) await act('event.update', { id: pending.id, penalty, ownGoal });
      continue;
    }
    if (pid === undefined) return; // closed with ✕ / Esc: the goal stays, scorer unknown
    if (pending) {
      if (pid === null) return;
      const r = await act('event.update', { id: pending.id, playerId: pid, penalty, ownGoal });
      if (r.ok && snap.state.settings.autoShow.goal) await act('lowerThird.event', { id: pending.id });
    } else if (existing) {
      await act('event.update', { id: existing.id, playerId: pid, penalty, ownGoal });
    }
    return;
  }
}

async function cardFlow(side, card) {
  const t = snap.state.teams[side];
  const clip = eventClip('autoCardClip', card === 'red' ? 'Red card' : 'Yellow card', side);
  const pid = await pickPlayer({
    title: `${card === 'red' ? 'Red' : 'Yellow'} card: ${t.short}`,
    side,
    sections: sideSections(side, { opts: cardMarks(side) }),
  });
  if (!pid) { clip.drop(); return; }
  const r = await act('card.add', { team: side, playerId: pid, card });
  if (r.ok) clip.link(r.result.event.id); else clip.drop();
  if (r.ok && r.result.event.secondYellow) toast(`Second yellow → red card${r.result.queued ? ' (queued: press Show)' : ''}`);
  else if (r.ok && r.result.queued) toast(`Card queued: press Show when you're ready`);
}

async function subFlow(side) {
  const st = snap.state;
  const t = st.teams[side];
  const on = onPitch(t, st.events, side);
  const squad = sortByNumber(t.squad);
  const usedOn = new Set(st.events.filter(e => e.type === 'sub' && e.team === side).map(e => e.offId));
  const offSections = on.size
    ? [{ label: 'On the pitch', players: squad.filter(p => on.has(p.id)) }, { label: 'Others', players: squad.filter(p => !on.has(p.id)) }]
    : [{ label: 'Squad', players: squad }];
  const clip = eventClip('autoSubClip', 'Substitution', side);
  const offId = await pickPlayer({ title: `Sub ${t.short}: player OFF`, side, sections: offSections });
  if (!offId) { clip.drop(); return; }
  const bench = squad.filter(p => !on.has(p.id) && p.id !== offId && !usedOn.has(p.id) && !isSentOff(st.events, side, p.id));
  const subsListed = new Set(t.lineup.subs);
  const onSections = [
    { label: 'Substitutes', players: bench.filter(p => subsListed.has(p.id) || !subsListed.size) },
    { label: 'Rest of squad', players: subsListed.size ? bench.filter(p => !subsListed.has(p.id)) : [] },
  ];
  const offName = findPlayer(t, offId)?.name || '';
  const onId = await pickPlayer({ title: `Sub ${t.short}: player ON (for ${offName})`, side, sections: onSections });
  if (!onId) { clip.drop(); return; }
  const r = await act('sub.add', { team: side, offId, onId });
  if (r?.ok) clip.link(r.result.event.id); else clip.drop();
  if (r?.ok && r.result?.queued) toast(`Sub queued: press Show subs when you're ready`);
}

async function editEvent(ev) {
  if (ev.type === 'goal') {
    const choice = await new Promise(resolve => {
      let answered = false;
      openSheet(`Edit goal ${ev.minute}'`, `<div class="row wrap">
        <button class="btn grow" id="ed-scorer">Change scorer / type</button>
        <button class="btn grow" id="ed-min">Change minute</button></div>`, () => { if (!answered) resolve(null); });
      $('ed-scorer').onclick = () => { answered = true; closeSheet(); resolve('scorer'); };
      $('ed-min').onclick = () => { answered = true; closeSheet(); resolve('minute'); };
    });
    if (choice === 'scorer') return goalFlow(ev.team, ev);
    if (choice !== 'minute') return;
  }
  const v = await promptSheet(`Edit ${ev.type} minute`, 'Minute (e.g. 23 or 45+2)', ev.minute);
  if (v != null && v.trim()) await act('event.update', { id: ev.id, minute: v.trim() });
}

// ------------------------------------------------------------------ text lower third card
// Shortcuts and saved ones only fill the boxes (and the badge); nothing goes on air until Show.
const ltc = { badge: 'club', editing: false, savedKey: '', badgesKey: '' };

function ltFill(title, subtitle, badge) {
  if (title !== undefined) $('lt-title').value = title;
  if (subtitle !== undefined) $('lt-sub').value = subtitle;
  if (badge) ltc.badge = badge;
  renderTextCard(true);
}
const ltFields = () => ({ title: $('lt-title').value.trim(), subtitle: $('lt-sub').value.trim(), badge: ltc.badge });

/** A small copy of the on-screen lower third, for the card and the shortcut sheets. */
function ltMiniHtml(title, subtitle, badge) {
  const { state: st, theme } = snap;
  const c = theme.colors || {};
  const t = badge === 'home' || badge === 'away' ? st.teams[badge] : null;
  const b = t ? `<div class="b" style="background:${esc(t.colors.primary)};color:${esc(t.colors.text)};--ts:${esc(t.colors.secondary)}">${t.logo ? `<img src="${esc(t.logo)}" alt="">` : esc(t.short || badge.toUpperCase())}</div>`
    : badge === 'club' && theme.clubLogo ? `<div class="b" style="background:${esc(c.panelAlt)};--ts:${esc(c.accent)}"><img src="${esc(theme.clubLogo)}" alt=""></div>` : '';
  const main = subtitle || title;
  return `${b}<div class="body" style="background:${esc(c.panel)}">
    ${title ? `<div class="tag" style="background:${esc(c.accent)};color:${esc(c.accentText)}">${esc(title)}</div>` : ''}
    <div class="ti" style="color:${esc(c.panelText)}">${main ? esc(main) : '<span class="ph">Type a title or pick one above</span>'}</div></div>`;
}

function renderTextCard(force = false) {
  if (!snap) return;
  const { state: st, theme } = snap;
  // badge buttons (team colours and short names)
  const badgesKey = JSON.stringify([ltc.badge, theme.clubLogo, ['home', 'away'].map(s => [st.teams[s].short, st.teams[s].logo, st.teams[s].colors])]);
  if (force || badgesKey !== ltc.badgesKey) {
    ltc.badgesKey = badgesKey;
    const team = s => {
      const t = st.teams[s];
      const mark = t.logo ? `<img src="${esc(t.logo)}" alt="">` : `<i style="background:${esc(t.colors.primary)};box-shadow:inset 0 0 0 2px ${esc(t.colors.secondary)}"></i>`;
      return `<button data-ltc-badge="${s}" class="${ltc.badge === s ? 'sel' : ''}" title="${esc(t.name || s)}">${mark}${esc(t.short || s.toUpperCase())}</button>`;
    };
    $('ltc-badges').innerHTML = `<button data-ltc-badge="club" class="${ltc.badge === 'club' ? 'sel' : ''}" title="${theme.clubLogo ? 'The club logo from Theme' : 'No club logo set in Theme yet'}">${theme.clubLogo ? `<img src="${esc(theme.clubLogo)}" alt="">` : ''}Club</button>
      ${team('home')}${team('away')}<button data-ltc-badge="none" class="${ltc.badge === 'none' ? 'sel' : ''}">None</button>`;
  }
  // saved list
  const f = ltFields();
  const savedKey = JSON.stringify([st.ltSaved, ltc.editing, f.title, f.subtitle]);
  if (force || savedKey !== ltc.savedKey) {
    ltc.savedKey = savedKey;
    const list = st.ltSaved || [];
    $('ltc-saved').classList.toggle('editing', ltc.editing);
    $('ltc-saved').innerHTML = list.length ? list.map(x => `<button data-ltc-saved="${esc(x.id)}" class="${!ltc.editing && x.title === f.title && x.subtitle === f.subtitle ? 'sel' : ''}"
        title="${ltc.editing ? 'Remove' : 'Load into the boxes below'}">${esc(x.title || x.subtitle)}${x.title && x.subtitle ? `<small>${esc(x.subtitle)}</small>` : ''}</button>`).join('')
      : '<span class="empty">None yet. Fill in the boxes below, then tap “+ Save this one”.</span>';
    $('ltc-edit').textContent = ltc.editing ? 'Done' : 'Remove…';
    $('ltc-edit').classList.toggle('on', ltc.editing);
    $('ltc-edit').hidden = !list.length && !ltc.editing;
  }
  $('ltc-mini').innerHTML = ltMiniHtml(f.title, f.subtitle, ltc.badge);
}
$('lt-title').addEventListener('input', () => renderTextCard());
$('lt-sub').addEventListener('input', () => renderTextCard());
document.querySelector('.text-card').addEventListener('click', async e => {
  const b = e.target.closest('[data-ltc-badge], [data-ltc-saved]');
  if (!b) return;
  if (b.dataset.ltcBadge) { ltc.badge = b.dataset.ltcBadge; return renderTextCard(true); }
  const item = (snap.state.ltSaved || []).find(x => x.id === b.dataset.ltcSaved);
  if (!item) return;
  if (ltc.editing) {
    const r = await act('ltSaved.remove', { id: item.id });
    if (r.ok) toast(`Removed “${item.title || item.subtitle}”`);
    return;
  }
  ltFill(item.title, item.subtitle, item.badge);
});

/** "On air" strip while a text lower third is showing, with the seconds left. Runs with the clock. */
function updateTextOnAir() {
  const lt = snap.state.graphics.lowerThird;
  const on = lt.visible && lt.kind === 'text';
  $('ltc-air').hidden = !on;
  if (!on) return;
  const txt = [lt.title, lt.subtitle].filter(Boolean).map(esc).join(' · ');
  if ($('ltc-air-text').dataset.k !== txt) { $('ltc-air-text').dataset.k = txt; $('ltc-air-text').innerHTML = `<b>On air:</b> ${txt}`; }
  const left = lt.hideAt ? Math.max(0, Math.ceil((lt.hideAt - sock.now()) / 1000)) : null;
  $('ltc-air-left').textContent = left == null ? '' : `hides in ${left} s`;
}

/** Pick a team, then a player or its manager. Resolves with { side, text } or null. */
async function pickPersonForText(title, { managers = true } = {}) {
  const side = await new Promise(resolve => {
    let answered = false;
    const st = snap.state;
    openSheet(title, `<p class="muted">Which team?</p><div class="row"><button class="btn grow" data-s="home">${esc(st.teams.home.name || 'Home')}</button>
      <button class="btn grow" data-s="away">${esc(st.teams.away.name || 'Away')}</button></div>`, () => { if (!answered) resolve(null); });
    $('sheet-body').querySelectorAll('[data-s]').forEach(b => { b.onclick = () => { answered = true; closeSheet(); resolve(b.dataset.s); }; });
  });
  if (!side) return null;
  const t = snap.state.teams[side];
  let manager = false;
  const pid = await pickPlayer({
    title, side, sections: sideSections(side),
    top: managers && t.manager ? `<div class="row"><button class="btn grow" id="pick-manager">Manager: ${esc(t.manager)}</button></div>` : '',
    onReady() { if ($('pick-manager')) $('pick-manager').onclick = () => { manager = true; closeSheet(); }; },
  });
  if (manager) return { side, text: `${t.manager} · ${t.name} manager` };
  if (!pid) return null;
  const p = findPlayer(t, pid);
  return { side, text: `${p.number != null ? `#${p.number} ` : ''}${p.name} · ${t.name}` };
}

/** A shortcut sheet with a live preview. fields: html; read() → {title, subtitle} or null; buttons: [label, cls, fn(v)]. */
function ltSheet(title, fieldsHtml, read, buttons) {
  const btns = buttons.map(([label, cls], i) => `<button type="button" class="btn grow ${cls}" data-ltb="${i}">${esc(label)}</button>`).join('');
  openSheet(title, `<div class="ltc-sheet">${fieldsHtml}
    <div class="ltc-prev"><div class="ltc-mini" id="ltc-sheet-mini"></div></div>
    <div class="row"><button type="button" class="btn grow" data-sheet-close>Cancel</button>${btns}</div></div>`);
  const body = $('sheet-body').querySelector('.ltc-sheet'); // its own element, so the listener goes when the sheet closes
  const update = () => { const v = read(); $('ltc-sheet-mini').innerHTML = ltMiniHtml(v.title, v.subtitle, 'club'); };
  body.addEventListener('input', update);
  update();
  body.querySelectorAll('[data-ltb]').forEach(b => {
    b.onclick = async () => {
      const v = read();
      if (v.error) return toast(v.error, true);
      if (await buttons[+b.dataset.ltb][2](v) !== false) closeSheet();
    };
  });
  body.querySelector('input')?.focus();
}
const loadAndMaybeShow = show => async v => {
  ltFill(v.title, v.subtitle, 'club');
  if (show) await act('lowerThird.text', ltFields());
};

function attendanceSheet() {
  ltSheet('Attendance', `<label class="field">How many are here today?
      <input class="input ltc-big" id="ltc-att" inputmode="numeric" autocomplete="off" placeholder="e.g. 412"></label>`,
  () => {
    const n = parseInt($('ltc-att').value.replace(/[^0-9]/g, ''), 10);
    return { title: 'Attendance', subtitle: n ? `Today's crowd: ${n.toLocaleString('en-GB')}` : '', error: n ? null : 'Enter the crowd number' };
  }, [['Load it', '', loadAndMaybeShow(false)], ['Show now', 'primary', loadAndMaybeShow(true)]]);
}

function nextMatchText(m) {
  const when = [m.date, m.ko].filter(Boolean).join(', ');
  return [m.opponent, m.comp, when].filter(Boolean).join(' · ');
}
function nextMatchSheet() {
  const m = snap.state.nextHomeMatch || {};
  const field = (id, label, value, ph) => `<label class="field">${label}<input class="input" id="${id}" value="${esc(value || '')}" placeholder="${ph}" autocomplete="off"></label>`;
  const read = () => {
    const v = { opponent: $('nm-opp').value.trim(), date: $('nm-date').value.trim(), ko: $('nm-ko').value.trim(), comp: $('nm-comp').value.trim() };
    return { ...v, title: 'Next home match', subtitle: nextMatchText(v), error: v.opponent ? null : 'Enter the opponent' };
  };
  const save = show => async v => {
    const r = await act('nextMatch.set', { opponent: v.opponent, date: v.date, ko: v.ko, comp: v.comp });
    if (!r.ok) return false;
    await loadAndMaybeShow(show)(v);
  };
  ltSheet('Next home match', `<p class="muted">Saved, so it's ready every match. Change it when the fixture changes.</p>
    ${field('nm-opp', 'Opponent', m.opponent, 'e.g. Queen of the South')}
    <div class="row"><div class="grow">${field('nm-date', 'Date', m.date, 'e.g. Sat 2 January')}</div><div class="grow">${field('nm-ko', 'Kick-off', m.ko, 'e.g. 3pm')}</div></div>
    ${field('nm-comp', 'Competition (optional)', m.comp, 'e.g. League One')}`,
  read, [['Save & load', '', save(false)], ['Save & show', 'primary', save(true)]]);
}

async function ltShortcut(which) {
  if (which === 'motm') {
    const r = await pickPersonForText('Man of the Match', { managers: false });
    if (r) ltFill('Man of the Match', r.text, r.side);
  } else if (which === 'player') {
    const r = await pickPersonForText('Player or manager');
    if (r) ltFill(undefined, r.text, r.side);
  } else if (which === 'attendance') attendanceSheet();
  else if (which === 'next') nextMatchSheet();
}

async function resetGameFlow() {
  const choice = await new Promise(resolve => {
    let answered = false;
    openSheet('Reset game', `<p>What do you want to reset? All graphics will be hidden.</p>
      <div class="plist">
        <button class="btn danger" data-reset="match">Reset score, events &amp; clock<br>(keep teams, lineups &amp; competition)</button>
        <button class="btn danger" data-reset="all">Reset EVERYTHING<br>(also clears teams, lineups &amp; competition)</button>
        <button class="btn" data-sheet-close>Cancel</button>
      </div>`, () => { if (!answered) resolve(null); });
    $('sheet-body').querySelectorAll('[data-reset]').forEach(b => {
      b.onclick = () => { answered = true; closeSheet(); resolve(b.dataset.reset); };
    });
  });
  if (!choice) return;
  const r = await act(choice === 'all' ? 'match.resetAll' : 'match.reset');
  if (r.ok) toast(choice === 'all' ? 'Everything reset (Undo to bring it back)' : 'Score, events & clock reset (Undo to bring it back)');
}

// ------------------------------------------------------------------ goals elsewhere
// Today's games from the scores feed (the same competitions as the scores board). Tap a game to see its goals,
// tap a goal to show it (lower third, scoreline first), or show the game's latest score. Goals that come in
// while the dock is open are marked NEW until shown (or for 15 minutes).
const GE_NEW_MS = 15 * 60_000;
const ge = { comp: null, open: null, seen: null, fresh: new Map(), lastHtml: '' };
try { ge.comp = localStorage.getItem('ge-comp'); } catch {}
const geNorm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/\b(fc|afc)\b/g, '').replace(/[^a-z0-9]/g, '');
function isOurGame(st, game) {
  const same = (t, ours) => { const a = geNorm(ours.name), b = geNorm(t.full), c = geNorm(t.short); return !!a && (a === b || a === c || b.startsWith(a) || a.startsWith(b)); };
  return same(game.home, st.teams.home) && same(game.away, st.teams.away);
}
function geNoteGoals(comps) {
  const now = Date.now();
  const ids = comps.flatMap(c => c.games.flatMap(g => g.goals || [])).map(x => x.id);
  if (!ge.seen) { ge.seen = new Set(ids); return []; } // the goals there when the dock opened aren't "new"
  const added = [];
  for (const id of ids) if (!ge.seen.has(id)) { ge.seen.add(id); ge.fresh.set(id, now); added.push(id); }
  for (const [id, at] of ge.fresh) if (now - at > GE_NEW_MS) ge.fresh.delete(id);
  return added;
}

// Pop-ups for goals that come in while the dock is open (bottom right). Each one goes after 10 minutes, when it's
// shown or closed, or if the goal drops out of the feed (e.g. it was disallowed). Three at most, newest at the bottom.
const GE_POP_MS = 10 * 60_000;
const gePops = []; // { id, at }
let gePopsHtml = '';
function findGoal(id) {
  for (const comp of snap?.scores?.competitions || []) {
    for (const game of comp.games) {
      const goal = (game.goals || []).find(x => x.id === id);
      if (goal) return { comp, game, goal };
    }
  }
  return null;
}
function addGePops(ids) {
  if (!ids.length || !devOpt('ge-pops')) return;
  for (const id of ids) {
    const f = findGoal(id);
    if (f && !isOurGame(snap.state, f.game)) gePops.push({ id, at: Date.now() });
  }
  gePops.splice(0, Math.max(0, gePops.length - 3));
}
function renderGePops() {
  const now = Date.now();
  for (let i = gePops.length - 1; i >= 0; i--) {
    if (now - gePops[i].at > GE_POP_MS || !findGoal(gePops[i].id)) gePops.splice(i, 1);
  }
  const html = gePops.map(({ id }) => {
    const { comp, game, goal } = findGoal(id);
    const team = goal.side === 'home' ? game.home : game.away;
    return `<div class="ge-pop" data-pop="${esc(id)}">
      <div class="ge-pop-top"><b>Goal</b><span>· ${esc(comp.name)}</span><button data-pop-x title="Close" aria-label="Close">×</button></div>
      <div class="ge-pop-score">${esc(game.home.short)}<span class="n">${goal.after.home} – ${goal.after.away}</span>${esc(game.away.short)}</div>
      <div class="ge-pop-who">${esc(goal.player)} ${esc(goal.time)}${goal.pen ? ' (pen)' : goal.og ? ' (og)' : ''} · ${esc(team.short)}</div>
      <div class="row"><button class="btn primary grow" data-pop-show>Show it</button><button class="btn grow" data-pop-open>See the game</button></div>
    </div>`;
  }).join('');
  if (html !== gePopsHtml) { $('ge-pops').innerHTML = html; gePopsHtml = html; }
}
setInterval(renderGePops, 15_000); // so old ones go even when nothing else changes
$('ge-pops').addEventListener('click', e => {
  const box = e.target.closest('[data-pop]');
  if (!box) return;
  const id = box.dataset.pop;
  const f = findGoal(id);
  const drop = () => { const i = gePops.findIndex(x => x.id === id); if (i >= 0) gePops.splice(i, 1); };
  if (e.target.closest('[data-pop-x]')) drop();
  else if (e.target.closest('[data-pop-show]') && f) {
    drop();
    ge.fresh.delete(id);
    act('lowerThird.elsewhere', gePayload(f.comp, f.game, 'goal', f.goal));
  } else if (e.target.closest('[data-pop-open]') && f) {
    drop();
    ge.comp = f.comp.id;
    ge.open = f.game.id;
    setTab('live');
    renderElsewhere();
    document.querySelector('.ge-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else return;
  renderGePops();
});
function gePayload(comp, game, kind, goal = null) {
  const side = t => ({ name: t.full, short: t.short, score: t.score, scorers: t.scorers });
  return { kind, gameId: game.id, comp: comp.name, status: game.label, live: game.state === 'live', home: side(game.home), away: side(game.away), goal };
}
const GE_ONE_COL = window.matchMedia('(max-width: 560px)');
GE_ONE_COL.addEventListener('change', () => { if (snap) renderElsewhere(); });
function renderElsewhere() {
  const st = snap.state, sc = snap.scores || {};
  const comps = (sc.competitions || []).map(c => ({ ...c, games: c.games.filter(g => !isOurGame(st, g)) })).filter(c => c.games.length);
  addGePops(geNoteGoals(sc.competitions || []));
  renderGePops();
  $('ge-updated').textContent = sc.updatedAt ? `· updated ${new Date(sc.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}` : '';
  let html;
  if (!comps.length) {
    html = `<div class="ge-empty">${sc.error && !sc.updatedAt ? `Couldn't get today's games: ${esc(sc.error)}.` : sc.updatedAt ? 'No other games today in the scores board competitions.' : 'Getting today\'s games…'}</div>`;
  } else {
    if (!comps.some(c => c.id === ge.comp)) {
      const mine = String(st.match.competition || '').toLowerCase();
      ge.comp = (comps.find(c => mine && c.name.toLowerCase().includes(mine.replace(/^scottish /, ''))) || comps[0]).id;
    }
    const comp = comps.find(c => c.id === ge.comp);
    const lt = st.graphics.lowerThird;
    const onAir = lt.visible && lt.kind === 'elsewhere' ? lt.elsewhere : null;
    const newIn = g => (g.goals || []).filter(x => ge.fresh.has(x.id)).length;
    const chips = comps.map(c => {
      const n = c.games.reduce((t, g) => t + newIn(g), 0);
      return `<button data-ge-comp="${esc(c.id)}" class="${c.id === ge.comp ? 'on' : ''}">${esc(c.name.replace(/^Scottish (?=League|Championship|Premiership)/, ''))}${n ? `<span class="new">${n} new</span>` : ''}</button>`;
    }).join('');
    // Two columns of one-line tiles: the kick-off time between the teams until it starts, then the score. A game's
    // goals open underneath its row, across both columns.
    const notStarted = g => g.state === 'pre' || g.state === 'off';
    const panel = g => {
      const goals = (g.goals || []).slice().reverse().map(x => {
        const isNew = ge.fresh.has(x.id), on = onAir?.kind === 'goal' && onAir.gameId === g.id && onAir.goal?.id === x.id;
        const team = x.side === 'home' ? g.home.short : g.away.short;
        return `<button class="btn ge-goal${isNew ? ' new' : ''}${on ? ' on' : ''}" data-ge-goal="${esc(x.id)}"><span><span class="who">${esc(x.player)}</span> <span class="tm">${esc(x.time)}${x.pen ? ' pen' : x.og ? ' og' : ''}</span> · ${esc(team)}${on ? '<span class="badge">ON AIR</span>' : isNew ? '<span class="badge">NEW</span>' : ''}</span><span class="after">${x.after.home} – ${x.after.away}</span></button>`;
      }).join('') || `<div class="ge-empty">${g.state === 'pre' ? `Kicks off ${esc(g.label)}.` : 'No goals yet.'}</div>`;
      const scoreOn = onAir?.kind === 'score' && onAir.gameId === g.id;
      const title = `${esc(g.home.short)} ${notStarted(g) ? 'v' : `${esc(g.home.score)}–${esc(g.away.score)}`} ${esc(g.away.short)}`;
      return `<li class="ge-panel"><div class="ge-panel-top">${title} <span class="st${g.state === 'live' ? ' live' : ''}">· ${esc(g.label)}</span></div>
        <div class="ge-goals">${goals}<div class="ge-row">
        <button class="btn grow${scoreOn ? ' on' : ''}" data-ge-score ${notStarted(g) ? 'disabled' : ''}>${scoreOn ? 'Latest score on air' : 'Show latest score'}</button>
        <button class="btn grow" data-ge-hide ${onAir ? '' : 'disabled'}>Hide</button></div></div></li>`;
    };
    const list = comp.games;
    const openAt = list.findIndex(g => g.id === ge.open);
    const oneCol = GE_ONE_COL.matches; // phones: one game per row
    const panelAfter = openAt < 0 ? -1 : oneCol ? openAt : Math.min(openAt | 1, list.length - 1); // the end of the open game's row
    const games = list.map((g, i) => {
      const open = g.id === ge.open, n = newIn(g);
      const mid = notStarted(g) ? `<span class="ko">${esc(g.label)}</span>` : `<span class="sc">${esc(g.home.score)}–${esc(g.away.score)}</span>`;
      const tip = `${g.home.short} ${notStarted(g) ? 'v' : `${g.home.score}–${g.away.score}`} ${g.away.short} · ${g.label}${n ? ` · ${n} new` : ''}`;
      return `<li class="ge-tile${open ? ' open' : ''}${g.state === 'live' ? ' live' : ''}${n ? ' fresh' : ''}"><button class="ge-head" data-ge-game="${esc(g.id)}" title="${esc(tip)}">
        <span class="h">${esc(g.home.short)}</span>${mid}<span class="a">${esc(g.away.short)}</span></button></li>${i === panelAfter ? panel(list[openAt]) : ''}`;
    }).join('');
    html = `<div class="ge-comps">${chips}</div><ul class="ge-grid">${games}</ul>
      <div class="ge-foot">Tap a game to see its goals, then tap a goal to show it. Red edge: playing now. Gold: a new goal. Goals reach the BBC feed a minute or two late.</div>`;
  }
  if (html !== ge.lastHtml) { $('ge-body').innerHTML = html; ge.lastHtml = html; }
}
$('ge-body').addEventListener('click', e => {
  const el = e.target.closest('[data-ge-comp], [data-ge-game], [data-ge-goal], [data-ge-score], [data-ge-hide]');
  if (!el || el.disabled || !snap) return;
  const d = el.dataset;
  const comp = (snap.scores?.competitions || []).find(c => c.id === ge.comp);
  const game = comp?.games.find(g => g.id === ge.open);
  if (d.geComp) { ge.comp = d.geComp; ge.open = null; try { localStorage.setItem('ge-comp', ge.comp); } catch {} }
  else if (d.geGame) ge.open = ge.open === d.geGame ? null : d.geGame;
  else if (d.geGoal !== undefined && game) {
    const goal = game.goals.find(x => x.id === d.geGoal);
    if (goal) { ge.fresh.delete(goal.id); act('lowerThird.elsewhere', gePayload(comp, game, 'goal', goal)); }
  } else if (d.geScore !== undefined && game) act('lowerThird.elsewhere', gePayload(comp, game, 'score'));
  else if (d.geHide !== undefined) act('lowerThird.hide');
  renderElsewhere();
});

// ------------------------------------------------------------------ click handling
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act], [data-period], [data-scene], [data-ev]');
  if (!el || el.disabled) return;
  const d = el.dataset;
  if (d.period) {
    const st = snap?.state;
    if (st && st.clock.running && d.period !== st.clock.period && !(await ask(`The clock is running. Switch to ${d.period}? This stops the clock and resets it to the start of ${d.period}.`, `Switch to ${d.period}`))) return;
    return act('clock.period', { period: d.period });
  }
  if (d.scene) {
    const r = await sock.scene(d.scene);
    if (!r.ok) toast(r.error, true);
    return;
  }
  if (d.ev) {
    const ev = snap.state.events.find(x => x.id === d.ev);
    if (!ev) return;
    if (d.evAct === 'show') return act('lowerThird.event', { id: ev.id });
    if (d.evAct === 'edit') return editEvent(ev);
    if (d.evAct === 'del' && (await ask('Delete this event? (You can undo.)', 'Delete', true))) return act('event.delete', { id: ev.id });
    return;
  }
  const st = snap?.state;
  switch (d.act) {
    case 'undo': {
      const r = await sock.action('undo');
      if (r.ok) toast(`Undone: ${r.result.undone}`); else toast(r.error, true);
      break;
    }
    case 'goal': return goalFlow(d.side);
    case 'goal-remove':
      if (await ask(`Remove the last ${st.teams[d.side].short || d.side} goal?`, 'Remove', true)) act('goal.removeLast', { team: d.side });
      break;
    case 'clock-toggle': return act('clock.toggle');
    case 'clock-reset':
      if (await ask(`Reset the ${st.clock.period} clock to the start of the period?`, 'Reset', true)) act('clock.reset');
      break;
    case 'nudge': return act('clock.adjust', { deltaMs: Number(d.ms) });
    case 'clock-set': {
      const cur = formatClock(displayMs(st.clock, st.match, sock.now()));
      const v = await promptSheet('Set match clock', `Match time shown on the scorebug (MM:SS), ${st.clock.period}`, cur, '23:15');
      if (v == null) break;
      const m = v.trim().match(/^(\d{1,3})(?::(\d{1,2}))?$/);
      if (!m) { toast('Use MM:SS, e.g. 23:15', true); break; }
      const total = (Number(m[1]) * 60 + Number(m[2] || 0)) * 1000;
      const base = displayMs({ ...st.clock, running: false, accumulatedMs: 0 }, st.match, 0);
      if (total < base) { toast(`${st.clock.period} starts at ${formatClock(base)}`, true); break; }
      act('clock.set', { ms: total - base });
      break;
    }
    case 'added': return act('clock.addedTime', { minutes: (st.clock.addedTime || 0) + Number(d.delta) });
    case 'added-clear': return act('clock.addedTime', { minutes: 0 });
    case 'added-toggle': return act('added.show', { visible: st.graphics.added?.visible === false });
    case 'tog-scorebug': return act('scorebug.set', { visible: !st.graphics.scorebug.visible });
    case 'tog-clock': return act('scorebug.clock', { visible: st.graphics.scorebug.clock === false });
    case 'tog-lt': {
      if (st.graphics.lowerThird.visible) return act('lowerThird.hide');
      const last = [...st.events].pop();
      if (last) return act('lowerThird.event', { id: last.id });
      return toast('Nothing to show yet: log an event or use the text lower third', true);
    }
    case 'board': return act('board.show', { kind: d.kind, toggle: true });
    case 'lineup': return act('lineup.show', { team: d.side, toggle: true });
    case 'hide-all': return act('graphics.hideAll');
    case 'scores-toggle': return act('scores.show', {});
    case 'scores-next': return act('scores.next');
    case 'table-toggle': return st.graphics.table?.visible ? act('table.show', { visible: false }) : pickTableLeagues();
    case 'table-next': return act('table.next');
    case 'pg-next': return act(st.graphics.table?.visible ? 'table.next' : 'scores.next');
    case 'pg-options': return openBoardsOptions();
    case 'stream-details': return openStreamDetails();
    case 'stream-alert-ok': sa.dismissed = true; $('banner-stream').hidden = true; return;
    case 'test-alert-sound': return playAlarm(true);
    case 'card': return cardFlow(d.side, d.card);
    case 'sub': return subFlow(d.side);
    case 'subq-show': return act('eventQueue.show');
    case 'subq-clear': return act('eventQueue.clear');
    case 'subq-up': return act('eventQueue.move', { id: d.id, dir: 'up' });
    case 'subq-down': return act('eventQueue.move', { id: d.id, dir: 'down' });
    case 'subq-remove': return act('eventQueue.remove', { id: d.id });
    case 'lt-show': return act('lowerThird.text', ltFields());
    case 'lt-hide': return act('lowerThird.hide');
    case 'lt-motm': return ltShortcut('motm');
    case 'lt-player': return ltShortcut('player');
    case 'lt-attendance': return ltShortcut('attendance');
    case 'lt-next': return ltShortcut('next');
    case 'lt-save': {
      const f = ltFields();
      const r = await act('ltSaved.add', f);
      if (r.ok) toast(`Saved “${f.title || f.subtitle}”`);
      return;
    }
    case 'lt-edit': ltc.editing = !ltc.editing; return renderTextCard(true);
    case 'demo-start':
      if (await ask('Run the demo match? Your current match is backed up and restored when you press "Stop demo".', 'Run demo')) {
        const r = await sock.demo('start'); if (!r.ok) toast(r.error, true);
      }
      break;
    case 'demo-stop': { const r = await sock.demo('stop'); if (r.ok) toast('Demo stopped, match restored'); break; }
    case 'lock': clearPin(); location.reload(); break;
    case 'reset-game': return resetGameFlow();
    case 'pens-toggle': return act('shootout.show', { visible: !st.graphics.shootout.visible });
    case 'pen': return act('shootout.kick', { team: d.side, scored: d.scored === '1' });
    case 'pen-remove': return act('shootout.removeLast');
    case 'pen-clear':
      if (await ask('Clear every penalty logged in this shootout? (You can undo.)', 'Clear', true)) act('shootout.clear');
      break;
  }
});

// typed added time: Enter (or leaving the box) applies it, Esc cancels
const addedInput = $('added-val');
function applyAddedTime() {
  addedInput.classList.remove('pending');
  if (!snap) return;
  const raw = addedInput.value.trim().replace(/^\+/, '');
  const minutes = raw === '' ? 0 : Math.round(Number(raw));
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 30) {
    toast('Added time must be 0–30 minutes', true);
    addedInput.value = snap.state.clock.addedTime || '';
    return;
  }
  if (minutes !== (snap.state.clock.addedTime || 0)) act('clock.addedTime', { minutes });
}
addedInput.addEventListener('input', () => addedInput.classList.add('pending'));
addedInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); addedInput.blur(); }
  if (e.key === 'Escape') { e.stopPropagation(); addedInput.value = snap?.state.clock.addedTime || ''; addedInput.classList.remove('pending'); addedInput.blur(); }
});
addedInput.addEventListener('blur', applyAddedTime);
addedInput.addEventListener('focus', () => addedInput.select());

// other scores options
$('sc-auto').addEventListener('change', e => act('scores.set', { auto: e.target.checked }));
$('sc-short').addEventListener('change', e => act('scores.set', { shortNames: e.target.checked }));

// League table: pressing the button asks which leagues (last time's are ticked), then shows them.
function tableStatus() {
  const tbs = snap?.tables || {};
  const when = tbs.updatedAt ? new Date(tbs.updatedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : null;
  if (tbs.error && !when) return { err: true, text: `Couldn't get the tables: ${tbs.error}.` };
  if (!when) return { err: false, text: 'Getting the tables…' };
  return { err: !!tbs.error, text: `From BBC Sport, updated ${when}.${tbs.error ? ` Some didn't update: ${tbs.error}.` : ''}` };
}
function pickTableLeagues() {
  const st = snap.state, tb = st.graphics.table || {};
  const ticked = tickedLeagues(tb, st.match.competition);
  const status = tableStatus();
  openSheet('League table', `
    <p class="hint">More than one ticked: they take turns.</p>
    <div class="tb-leagues" id="tb-pick">${TABLE_LEAGUES.map(l => `<label class="check"><input type="checkbox" value="${l.id}"${ticked.includes(l.id) ? ' checked' : ''}> ${esc(l.name.replace(/^Scottish /, ''))}</label>`).join('')}</div>
    <label class="check"><input type="checkbox" id="tb-pick-auto"${tb.auto !== false ? ' checked' : ''}> Turn pages every 10 s</label>
    <p class="hint ${status.err ? 'sc-err' : ''}">${esc(status.text)}</p>
    <div class="row"><button class="btn grow" data-sheet-close>Cancel</button><button class="btn grow primary" id="tb-pick-show">Show</button></div>`);
  const boxes = () => [...$('tb-pick').querySelectorAll('input:checked')].map(i => i.value);
  const sync = () => { $('tb-pick-show').disabled = !boxes().length; };
  $('tb-pick').addEventListener('change', sync);
  sync();
  $('tb-pick-show').onclick = () => {
    const leagues = boxes();
    const auto = $('tb-pick-auto').checked; // read before closeSheet() empties the pop-up
    if (!leagues.length) return;
    closeSheet();
    act('table.show', { visible: true, leagues, auto });
  };
}

// settings checkboxes
for (const [id, key] of [['opt-show-goal', 'goal'], ['opt-show-card', 'card'], ['opt-show-sub', 'sub']]) {
  $(id).addEventListener('change', e => act('settings.set', { autoShow: { [key]: e.target.checked } }));
}
$('opt-sting').addEventListener('change', e => act('settings.set', { sting: e.target.checked }));
$('opt-sting-away').addEventListener('change', e => act('settings.set', { stingAway: e.target.checked }));
// These two belong to this device (a phone on the touchline may not want them), so they're kept in the browser.
const devOpt = (key, def = true) => { try { const v = localStorage.getItem(key); return v == null ? def : v === 'on'; } catch { return def; } };
for (const [id, key] of [['opt-alert-sound', 'stream-alert-sound'], ['opt-ge-pops', 'ge-pops']]) {
  $(id).checked = devOpt(key);
  $(id).addEventListener('change', e => {
    try { localStorage.setItem(key, e.target.checked ? 'on' : 'off'); } catch {}
    if (key === 'ge-pops' && !e.target.checked) { gePops.length = 0; renderGePops(); }
  });
}


// ------------------------------------------------------------------ keys
// Shortcuts: Ctrl+Z (undo), and 1 to 9 cut to that camera (Cameras card). Esc closes an open popup.
// The Lineups / Teams / Theme pages pass their Ctrl+Z up to here.
addEventListener('message', e => {
  if (e.origin !== location.origin || e.data?.type !== 'undo') return;
  if (!$('btn-undo').disabled) $('btn-undo').click();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('sheet').hidden) { closeSheet(); return; }
  const typing = e.target.closest('input, textarea, select'); // there Ctrl+Z undoes the typing instead
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    if (!$('btn-undo').disabled) $('btn-undo').click();
    return;
  }
  // switching cameras by keyboard is done by OBS hotkeys (Ctrl+1-8 / Numpad 1-8, Ctrl+9 / Numpad 9 for the adverts:
  // server/camera-keys.js), from any window on the PC running OBS
});

// ------------------------------------------------------------------ remote access (Settings)
// The Cloudflare tunnel, switched on or off straight away; the choice is kept for next time.
const remoteUi = { busy: false };
const viaRemote = () => !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(location.hostname);
function renderRemote(r) {
  $('remote-card').hidden = !r?.configured;
  if (!r?.configured) return;
  if (!remoteUi.busy) $('remote-on').checked = !!r.on;
  $('remote-url').textContent = r.url ? `(${r.url.replace(/^https?:\/\//, '')}/dock)` : '';
  $('remote-status').textContent = !r.on ? 'Off: only this PC, and phones and tablets on its Wi-Fi, can use the dock.'
    : r.state === 'connected' ? 'On: connected. Every page needs the PIN through this address.'
    : r.state === 'error' ? `On, but there's a problem: ${r.error || 'the tunnel isn\'t connecting'}. The graphics aren't affected.`
    : 'On: connecting to Cloudflare…';
}
$('remote-on').addEventListener('change', async e => {
  const on = e.target.checked;
  if (!on && viaRemote() && !await ask("You're using the dock through remote access, so switching it off disconnects you here. Only this PC, or a phone or tablet on its Wi-Fi, can switch it back on.", 'Switch off', true)) {
    e.target.checked = true; return;
  }
  remoteUi.busy = true;
  try {
    const res = await fetch('/api/remote', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify({ on }) });
    const j = await res.json().catch(() => ({ ok: false, error: `Failed (${res.status})` }));
    if (!j.ok) { e.target.checked = !on; toast(j.error || 'Could not change remote access', true); }
    else toast(on ? 'Remote access on' : 'Remote access off');
  } finally { remoteUi.busy = false; }
});

// ------------------------------------------------------------------ test video (Settings)
// A looping video in place of the camera, for testing on a PC without one (server/test-video.js).
const tv = { uploading: false, key: '' };
const mb = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function renderTestVideo(t, err) {
  if (!t) return;
  const key = JSON.stringify([t, err, tv.uploading]);
  if (key === tv.key) return;
  tv.key = key;
  const pic = t.video?.kind === 'image';
  $('tv-file').innerHTML = t.video ? `${esc(t.video.name)} <small>· ${pic ? 'picture' : 'video'} · ${mb(t.video.size)}${t.on ? ' · showing in OBS' : ''}</small>` : 'Nothing chosen yet.';
  $('tv-sound-row').hidden = pic; // a picture has no sound
  $('tv-file').classList.toggle('on', !!(t.video && t.on));
  $('tv-remove').hidden = !t.video;
  $('tv-on').checked = !!t.on;
  $('tv-on').disabled = !t.video || tv.uploading;
  $('tv-sound').checked = !!t.sound;
  const e = err || t.error;
  $('tv-error').hidden = !e;
  $('tv-error').textContent = e || '';
}
async function tvRequest(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'x-pin': getPin() }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({ ok: false, error: `Failed (${r.status})` }));
  renderTestVideo(j, j.ok ? null : j.error);
  return j;
}
$('tv-input').addEventListener('change', () => {
  const file = $('tv-input').files[0];
  $('tv-input').value = '';
  if (!file) return;
  // XMLHttpRequest, for the progress bar (a video can take a while)
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/test-video/file?name=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
  xhr.setRequestHeader('x-pin', getPin());
  tv.uploading = true;
  $('tv-bar').hidden = false;
  const bar = pct => { $('tv-bar-fill').style.width = `${pct}%`; $('tv-bar-text').textContent = pct < 100 ? `Uploading ${file.name}… ${pct}%` : 'Loading it into OBS…'; };
  bar(0);
  xhr.upload.onprogress = e => { if (e.lengthComputable) bar(Math.round((100 * e.loaded) / e.total)); };
  xhr.onloadend = () => {
    tv.uploading = false;
    $('tv-bar').hidden = true;
    let j = null;
    try { j = JSON.parse(xhr.responseText); } catch {}
    if (!j) j = { ok: false, error: xhr.status ? `Upload failed (${xhr.status})` : 'Upload failed: lost the connection to the app' };
    tv.key = '';
    renderTestVideo(j.video !== undefined ? j : snap?.testVideo, j.ok ? null : j.error);
    if (j.ok) toast(`Ready: ${file.name}`);
  };
  xhr.send(file);
});
$('tv-on').addEventListener('change', e => tvRequest('POST', '/api/test-video', { on: e.target.checked }));
$('tv-sound').addEventListener('change', e => tvRequest('POST', '/api/test-video', { sound: e.target.checked }));
$('tv-remove').addEventListener('click', async () => {
  if (await ask(`Remove the test ${snap?.testVideo?.video?.kind === 'image' ? 'picture' : 'video'}? It comes out of OBS and is deleted from this PC.`, 'Remove', true)) tvRequest('DELETE', '/api/test-video');
});

// ------------------------------------------------------------------ cameras
// The cameras in OBS's live scene (from server/cameras.js). Shown when there are two or more. A picture from each
// comes every 2 seconds; tapping one cuts to it (the others are hidden, the graphics stay on top).
const cams = { list: null, pictures: {}, key: '' };
function renderCameras() {
  const list = cams.list || [];
  if (list.length < 2) {
    // Nothing to switch between: say why, and show the one camera's picture if there is one
    const scene = snap?.obs?.mainScene || 'Main';
    $('cam-hint').textContent = !snap?.obs?.connected ? "The main OBS isn't connected, so the cameras can't be shown."
      : !cams.list ? `There's no scene called ${scene} in the main OBS.`
      : list.length ? `Add another camera to the ${scene} scene in OBS to switch between them here.`
      : `No camera in the ${scene} scene in OBS yet.`;
  }
  const ad = advertTile();
  const many = tileCount() > 1;
  const key = JSON.stringify([list.map(c => [c.name, c.label, c.delaySec]), !!ad, many]);
  if (key !== cams.key && !camDrag.active) {
    cams.key = key;
    // the number: its OBS hotkey (Ctrl+N or Numpad N; 1-8 the cameras, 9 the adverts)
    $('cam-grid').innerHTML = list.map((c, i) => `<button data-cam="${esc(c.name)}" title="${esc(c.name)}${i < 8 ? ` (Ctrl+${i + 1} or Numpad ${i + 1})` : ''}">
      <img alt=""><span class="nopic">No picture</span><span class="onair">● ON AIR</span><span class="after">AFTER ADVERTS</span>${i < 8 && many ? `<span class="k">${i + 1}</span>` : ''}
      <span class="lbl"><span>${esc(c.name)}</span>${c.delaySec ? `<small>${esc(c.label)} · about ${c.delaySec} s behind</small>` : ''}</span></button>`).join('')
      + (ad ? `<button class="ad-tile" data-adtile title="Adverts (Ctrl+9 or Numpad 9)">
      <img alt=""><span class="nopic">▶</span><span class="onair">● ON AIR</span>${many ? '<span class="k">9</span>' : ''}
      <span class="lbl"><span>Adverts</span><small data-adsub></small></span></button>` : '');
  }
  if (many) $('cam-hint').textContent = `Tap to switch${ad ? ' (Adverts plays the adverts; tap a camera to come back on it)' : ''}. On the PC running OBS, Ctrl or Numpad + the number works from any window${ad ? ' (9: the adverts)' : ''}. Drag one camera onto another to change the numbers. Graphics stay on top. Pictures update every 2 seconds.`;
  $('cam-trans').hidden = list.length < 2;
  const how = snap?.state?.settings?.camTransition || 'cut';
  document.querySelectorAll('#cam-trans [data-camtrans], #sn-trans [data-camtrans]').forEach(b => b.classList.toggle('active', b.dataset.camtrans === how));
  // Fade speed: under both, only while Fade is picked
  $('cam-fade').hidden = $('cam-trans').hidden || how !== 'fade';
  $('sn-fade').hidden = how !== 'fade';
  const fadeMs = snap?.state?.settings?.camFadeMs || 1000;
  document.querySelectorAll('[data-camfade]').forEach(r => { if (document.activeElement !== r) { r.value = fadeMs; showFade(r); } });
  // while the adverts are on air the cameras aren't: the one that's on in the live scene comes back after them
  const adOn = !!snap?.adverts?.onAir;
  $('cam-grid').querySelectorAll('[data-cam]').forEach(b => {
    const on = !!list.find(c => c.name === b.dataset.cam)?.on;
    b.classList.toggle('on', on && !adOn);
    b.classList.toggle('next', on && adOn);
  });
  const tile = $('cam-grid').querySelector('[data-adtile]');
  if (tile && ad) {
    tile.classList.toggle('on', adOn || !!snap.adverts.active);
    const p = snap.adverts.playing, ready = ad.ticked;
    tile.querySelector('[data-adsub]').textContent = p ? `${p.index} of ${p.total} · ${p.name}` : snap.adverts.active ? 'Starting…' : ready ? `${ready} ready${snap.adverts.loop ? ' · loop' : ''}` : 'None ticked';
    tile.classList.toggle('none', !ready);
  }
  showCameraPictures();
}
/** The Adverts tile: there when any adverts have been added. */
function advertTile() {
  const a = snap?.adverts;
  if (!a?.list?.length) return null;
  return { ticked: a.list.filter(x => x.on).length };
}
const tileCount = () => (cams.list || []).length + (advertTile() ? 1 : 0);
async function playAdverts() {
  const a = snap?.adverts;
  if (!a || a.active) return;
  if (!a.list.some(x => x.on)) { toast('Every advert is unticked (Adverts tab)', true); return; }
  const r = await fetch('/api/adverts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify({ op: 'play' }) });
  const j = await r.json().catch(() => ({ ok: false, error: `Failed (${r.status})` }));
  if (!j.ok) toast(j.error || 'Could not play the adverts', true);
}
function showCameraPictures() {
  $('cam-grid').querySelectorAll('[data-cam]').forEach(b => {
    const img = b.querySelector('img'), src = cams.pictures[b.dataset.cam];
    if (src) { if (img.getAttribute('src') !== src) img.src = src; } else img.removeAttribute('src');
  });
  // the Adverts tile: the picture of the one playing, else the first ticked one
  const tile = $('cam-grid').querySelector('[data-adtile]');
  if (tile) {
    const a = snap?.adverts, id = a?.playing?.id || a?.list?.find(x => x.on)?.id;
    const src = id ? advertsUi?.thumb(id) : '';
    const img = tile.querySelector('img');
    if (src) { if (img.getAttribute('src') !== src) img.src = src; } else img.removeAttribute('src');
  }
}
async function cutTo(name) {
  const r = await sock.camera(name);
  if (!r.ok) toast(r.error || 'Could not switch camera', true);
}
const fadeText = ms => `${(ms / 1000).toFixed(1)} s`;
function showFade(r) { r.closest('.cam-fade').querySelector('[data-camfade-val]').textContent = fadeText(Number(r.value)); }
document.querySelectorAll('[data-camfade]').forEach(r => {
  r.addEventListener('input', () => showFade(r));
  r.addEventListener('change', () => { act('settings.set', { camFadeMs: Number(r.value) }); r.blur(); });
});
for (const id of ['cam-trans', 'sn-trans']) $(id).addEventListener('click', e => {
  const b = e.target.closest('[data-camtrans]');
  if (b) act('settings.set', { camTransition: b.dataset.camtrans });
});
$('cam-grid').addEventListener('click', e => {
  const b = e.target.closest('[data-cam]');
  if (camDrag.justDropped) { camDrag.justDropped = false; return; } // the end of a drag isn't a tap
  if (b) cutTo(b.dataset.cam);
  else if (e.target.closest('[data-adtile]')) playAdverts();
});

// Drag a camera onto another's place to renumber them (1 is the first). Mouse: just drag. Touch: press and hold
// first, so the page still scrolls. The order is kept by the app; nothing moves in OBS.
const camDrag = { el: null, ghost: null, x: 0, y: 0, dx: 0, dy: 0, active: false, hold: null, justDropped: false };
$('cam-grid').addEventListener('pointerdown', e => {
  const b = e.target.closest('[data-cam]');
  if (!b || e.button !== 0 || (cams.list || []).length < 2) return;
  Object.assign(camDrag, { el: b, x: e.clientX, y: e.clientY, active: false, pointer: e.pointerId, touch: e.pointerType !== 'mouse' });
  if (camDrag.touch) camDrag.hold = setTimeout(() => startCamDrag(e.clientX, e.clientY), 400);
});
function startCamDrag(x, y) {
  const b = camDrag.el;
  if (!b) return;
  camDrag.active = true;
  const r = b.getBoundingClientRect();
  camDrag.dx = x - r.left; camDrag.dy = y - r.top;
  const g = b.cloneNode(true);
  g.classList.add('cam-ghost');
  g.removeAttribute('data-cam');
  Object.assign(g.style, { width: `${r.width}px`, height: `${r.height}px`, left: `${r.left}px`, top: `${r.top}px` });
  $('cam-grid').appendChild(g);
  camDrag.ghost = g;
  b.classList.add('dragging');
  $('cam-grid').classList.add('sorting');
  if (navigator.vibrate) try { navigator.vibrate(15); } catch {}
}
function moveCamDrag(x, y) {
  const { ghost, el } = camDrag;
  ghost.style.left = `${x - camDrag.dx}px`; ghost.style.top = `${y - camDrag.dy}px`;
  // the tile under the pointer: move the dragged one before or after it
  const over = [...$('cam-grid').querySelectorAll('[data-cam]')].find(t => {
    const r = t.getBoundingClientRect();
    return t !== el && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  if (!over) return;
  const tiles = [...$('cam-grid').querySelectorAll('[data-cam]')];
  $('cam-grid').insertBefore(el, tiles.indexOf(el) < tiles.indexOf(over) ? over.nextSibling : over);
  renumberCamTiles();
}
function renumberCamTiles() {
  const tiles = [...$('cam-grid').querySelectorAll('[data-cam]')];
  tiles.forEach((t, i) => { const k = t.querySelector('.k'); if (k) k.textContent = i < 9 ? i + 1 : ''; });
  const gk = camDrag.ghost?.querySelector('.k'), at = tiles.indexOf(camDrag.el);
  if (gk) gk.textContent = at < 9 ? at + 1 : '';
}
document.addEventListener('pointermove', e => {
  if (!camDrag.el || e.pointerId !== camDrag.pointer) return;
  const far = Math.hypot(e.clientX - camDrag.x, e.clientY - camDrag.y) > 6;
  if (!camDrag.active) {
    if (camDrag.touch) { if (far) { clearTimeout(camDrag.hold); camDrag.el = null; } return; } // scrolling, not holding
    if (far) startCamDrag(e.clientX, e.clientY); else return;
  }
  e.preventDefault();
  moveCamDrag(e.clientX, e.clientY);
}, { passive: false });
// while a touch drag is on, the page mustn't scroll
document.addEventListener('touchmove', e => { if (camDrag.active) e.preventDefault(); }, { passive: false });
function endCamDrag(e) {
  if (!camDrag.el || (e && e.pointerId !== camDrag.pointer)) return;
  clearTimeout(camDrag.hold);
  const was = camDrag.active;
  camDrag.ghost?.remove();
  camDrag.el.classList.remove('dragging');
  $('cam-grid').classList.remove('sorting');
  Object.assign(camDrag, { el: null, ghost: null, active: false });
  if (!was) return;
  camDrag.justDropped = true;
  setTimeout(() => { camDrag.justDropped = false; }, 0);
  const names = [...$('cam-grid').querySelectorAll('[data-cam]')].map(t => t.dataset.cam);
  const before = (cams.list || []).map(c => c.name);
  if (names.join('\n') === before.join('\n')) return;
  // keep the new order on screen until the server's list (in the same order) comes back
  const byName = new Map((cams.list || []).map(c => [c.name, c]));
  cams.list = names.map(n => byName.get(n)).filter(Boolean);
  cams.key = '';
  renderCameras();
  sock.cameraOrder(names).then(r => { if (!r.ok) toast(r.error || 'Could not save the camera order', true); });
}
document.addEventListener('pointerup', endCamDrag);
document.addEventListener('pointercancel', e => { if (camDrag.el && camDrag.touch && !camDrag.active) { clearTimeout(camDrag.hold); camDrag.el = null; } else endCamDrag(e); });
// a long press on a phone would otherwise open the picture's menu
$('cam-grid').addEventListener('contextmenu', e => { if (e.target.closest('[data-cam]')) e.preventDefault(); });

// ------------------------------------------------------------------ rendering
// ------------------------------------------------------------------ stream health (top bar)
/** OBS timecodes are "01:02:33.456": drop the milliseconds and a zero hour. */
const tc = t => String(t || '').replace(/\.\d+$/, '').replace(/^00:/, '');
const gbText = mb => (mb >= 10240 ? `${Math.round(mb / 1024)} GB` : `${(mb / 1024).toFixed(1)} GB`);

function renderStream() {
  const h = streamHealth, strip = $('st-strip');
  strip.hidden = !h;
  if (!h) { if ($('st-details')) closeSheet(); return; } // OBS went away: its details pop-up goes too
  const live = h.stream.reconnecting ? '<span class="st-chip bad"><i></i>RECONNECTING</span>'
    : h.stream.active ? `<span class="st-chip live"><i></i>LIVE ${esc(tc(h.stream.timecode))}</span>`
    : '<span class="st-chip off"><i></i>Not live</span>';
  const rec = h.record.active ? `<span class="st-chip rec"><i></i>${h.record.paused ? 'REC paused' : `REC ${esc(tc(h.record.timecode))}`}</span>` : '';
  const first = h.problems[0];
  const ok = `<span class="st-chip ok">✓ <span class="st-more">${h.fps != null ? `${h.fps} fps` : 'OK'}${h.stream.active && h.stream.kbps ? ` · ${(h.stream.kbps / 1000).toFixed(1)} Mb/s` : ''}</span></span>`;
  const health = first ? `<span class="st-chip ${h.level}">⚠ ${shortProblem(first.text)}${h.problems.length > 1 ? ` +${h.problems.length - 1}` : ''}</span>` : ok;
  strip.innerHTML = live + rec + health;
  strip.title = first ? h.problems.map(p => p.text).join('\n') : 'Stream health: all good (click for details)';
  fillStreamDetails(); // if its pop-up is open
}
/** The strip has little room: "3% of frames dropped by the internet connection" → "3% dropped (internet)". */
function shortProblem(raw) {
  const text = esc(raw); // returns HTML
  const m = /^([\d.]+)% of frames dropped (by the internet connection|by the encoder|while drawing)/.exec(text);
  if (m) return `${m[1]}%<span class="st-why"> dropped (${m[2].includes('internet') ? 'internet' : m[2].includes('encoder') ? 'encoder' : 'graphics'})</span>`;
  if (/^Stream reconnecting/.test(text)) return 'Reconnecting';
  if (/CPU/.test(text)) return text.replace(/^OBS is using (\d+)% of the CPU$/, 'CPU $1%');
  if (/fps instead/.test(text)) return text.replace(/^Running at /, '');
  if (/free for the recording/.test(text)) return text.replace(/^Only (.*) free for the recording$/, 'Disk: $1 left');
  return text;
}

function openStreamDetails() {
  openSheet('Stream health', '<div id="st-details"></div><p class="hint">From the main OBS, every 2 seconds. Dropped frames are counted over the last 30 seconds.</p>');
  fillStreamDetails();
}
function fillStreamDetails() {
  const h = streamHealth, box = $('st-details');
  if (!box || !h) return;
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  const dash = '—';
  box.innerHTML = `${h.problems.length ? `<ul class="st-problems">${h.problems.map(p => `<li class="${p.bad ? 'bad' : ''}">${esc(p.text)}</li>`).join('')}</ul>` : '<ul class="st-problems"><li style="background:#10301b;color:#bff0cc">All good</li></ul>'}
    <table class="st-table">
      ${row('Stream', h.stream.reconnecting ? 'Reconnecting…' : h.stream.active ? `Live for ${esc(tc(h.stream.timecode))}` : 'Not live')}
      ${row('Upload speed', h.stream.active && h.stream.kbps != null ? `${(h.stream.kbps / 1000).toFixed(1)} Mb/s` : dash)}
      ${row('Dropped (internet)', h.stream.active ? `${h.stream.dropped}%` : dash)}
      ${row('Dropped (encoder)', `${h.encoderDropped}%`)}
      ${row('Dropped (graphics)', `${h.renderDropped}%`)}
      ${row('Recording', h.record.active ? (h.record.paused ? 'Paused' : `${esc(tc(h.record.timecode))}`) : 'Off')}
      ${row('Frame rate', h.fps != null ? `${h.fps}${h.targetFps ? ` of ${h.targetFps}` : ''} fps` : dash)}
      ${row('OBS CPU', h.cpu != null ? `${h.cpu}%` : dash)}
      ${row('Free disk space', h.diskMB != null ? gbText(h.diskMB) : dash)}
    </table>`;
}

// ------------------------------------------------------------------ stream warning
// A red banner (and a beep) when the live stream or recording is in trouble: reconnecting, OBS gave up, OBS went
// away while live, or a red problem in the stream health. It turns green for a moment once things are fine again.
// Amber warnings only show in the top bar. OK hides the banner until a different problem comes along.
const sa = { prev: null, key: null, sticky: null, dismissed: false, beeped: new Map(), audio: null, fixedTimer: null };
const ALERT_REBEEP_MS = 2 * 60_000; // the same problem coming and going doesn't beep more than every 2 minutes

function streamProblem(h, prev) {
  // "stopped" and "lost" only show for one reading, so they stay until the stream is back
  if (sa.sticky?.key === 'lost' && h) sa.sticky = null;
  if (sa.sticky?.key === 'stopped' && h?.stream.active) sa.sticky = null;
  if (!h && prev?.stream.active) sa.sticky = { key: 'lost', text: 'Lost contact with OBS while live. Check the main OBS is still open and streaming.' };
  if (h && prev?.stream.reconnecting && !h.stream.active) sa.sticky = { key: 'stopped', text: 'The stream has stopped: OBS gave up reconnecting. Start it again in OBS.' };
  if (h?.stream.reconnecting) return { key: 'reconnecting', text: 'The stream is reconnecting: the internet connection dropped.' };
  if (h && (h.stream.active || h.record.active) && h.level === 'bad') {
    const p = h.problems.find(x => x.bad);
    return { key: `bad:${p.text.replace(/[\d.]+/g, '#')}`, text: `${p.text}.` };
  }
  return sa.sticky;
}

function checkStreamAlert(h) {
  const prev = sa.prev;
  sa.prev = h;
  const p = streamProblem(h, prev);
  const banner = $('banner-stream');
  if (p) {
    clearTimeout(sa.fixedTimer);
    if (p.key !== sa.key) {
      sa.key = p.key;
      sa.dismissed = false;
      const last = sa.beeped.get(p.key) || 0;
      if (Date.now() - last > ALERT_REBEEP_MS) { sa.beeped.set(p.key, Date.now()); playAlarm(); }
    }
    if (!sa.dismissed) {
      banner.classList.remove('fixed');
      $('stream-alert-text').innerHTML = `<strong>⚠ STREAM PROBLEM:</strong> ${esc(p.text)}`;
      banner.hidden = false;
    }
  } else if (sa.key) {
    sa.key = null;
    if (!banner.hidden && !banner.classList.contains('fixed')) {
      banner.classList.add('fixed');
      $('stream-alert-text').innerHTML = '<strong>✓ Stream back to normal.</strong>';
      sa.fixedTimer = setTimeout(() => { banner.hidden = true; }, 8000);
    }
  }
}

/** Three two-tone beeps. Browsers only allow sound after the page has been clicked once (see below). */
function playAlarm(test = false) {
  if (!test && !devOpt('stream-alert-sound')) return;
  try {
    const ctx = sa.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.05;
    for (let i = 0; i < 3; i++) {
      for (const [freq, dt] of [[880, 0], [660, 0.18]]) {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * 0.55 + dt;
        o.type = 'square';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.2, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(ctx.destination);
        o.start(t);
        o.stop(t + 0.17);
      }
    }
  } catch {}
}
document.addEventListener('pointerdown', () => {
  try { (sa.audio ||= new (window.AudioContext || window.webkitAudioContext)()).resume(); } catch {}
}, { once: true });

function setOn(id, on) { $(id).classList.toggle('on', !!on); }

function eventRow(ev, st) {
  const t = st.teams[ev.team];
  // name() returns escaped HTML
  const name = (side, id) => { const p = findPlayer(st.teams[side], id); return p ? esc(`${p.number ?? ''} ${p.name}`.trim()) : '—'; };
  let ico = '';
  let who = '';
  if (ev.type === 'goal') {
    ico = '⚽';
    who = ev.playerId ? name(ev.ownGoal ? otherSide(ev.team) : ev.team, ev.playerId) : '<em class="muted">scorer not set</em>';
    if (ev.ownGoal) who += ' (OG)';
    if (ev.penalty) who += ' (P)';
  } else if (ev.type === 'card') {
    ico = ev.secondYellow ? '<i class="ci yellow"></i><i class="ci red"></i>' : `<i class="ci ${ev.card === 'red' ? 'red' : 'yellow'}"></i>`;
    who = name(ev.team, ev.playerId);
  } else if (ev.type === 'sub') {
    ico = '<span class="sub-ico">⇅</span>';
    who = `${name(ev.team, ev.onId)} <span class="muted">for</span> ${name(ev.team, ev.offId)}`;
  }
  const live = st.graphics.lowerThird.visible && st.graphics.lowerThird.eventId === ev.id;
  return `<li class="${live ? 'live' : ''}"><span class="min">${esc(ev.minute)}'</span><span class="ico">${ico}</span>
    <span class="tm">${esc(t.short)}</span><span class="who">${who}</span>
    <button class="btn" data-ev="${esc(ev.id)}" data-ev-act="show">Show</button>
    <button class="btn" data-ev="${esc(ev.id)}" data-ev-act="edit">Edit</button>
    <button class="btn danger-ghost" data-ev="${esc(ev.id)}" data-ev-act="del" title="Delete">✕</button></li>`;
}

let lastEventsKey = '';

// ------------------------------------------------------------------ layout
// Cards & subs and Goals elsewhere get their own column, above the match events, with four columns (1400px+), or
// with three when replays are off (their column is free). Otherwise Cards & subs sits under the Graphics buttons
// and Goals elsewhere at the bottom of the graphics column.
const wideLayout = window.matchMedia('(min-width: 1400px)');
const threeCols = window.matchMedia('(min-width: 1000px)');
function placeCards() {
  const cards = document.querySelector('.cards-card');
  const own = wideLayout.matches || (threeCols.matches && document.body.classList.contains('replays-off'));
  const home = own ? document.querySelector('.col-c') : document.querySelector('.col-b');
  const ge = document.querySelector('.ge-card');
  if (cards.parentElement === home && ge.parentElement === home) return;
  if (own) home.append(cards, ge);
  else { document.querySelector('.graphics-card').after(cards); home.append(ge); }
}
placeCards();
for (const mq of [wideLayout, threeCols]) { if (mq.addEventListener) mq.addEventListener('change', placeCards); else mq.addListener(placeCards); }
new MutationObserver(placeCards).observe(document.body, { attributes: true, attributeFilter: ['class'] });

// ------------------------------------------------------------------ scores board / league table page bar
// While either board is on screen, a bar under the Graphics buttons says which page is showing, with Next.
function pageIndex(g, n, now) {
  const step = g.auto ? Math.max(0, Math.floor((now - (g.pageSetAt || now)) / ((g.pageSec || 10) * 1000))) : 0;
  return n ? (((g.page || 0) + step) % n + n) % n : 0;
}
function updatePageBar() {
  if (!snap) return;
  const st = snap.state, g = st.graphics;
  const table = !!g.table?.visible, scores = !!g.scores?.visible;
  $('pg-bar').hidden = !table && !scores;
  if (!table && !scores) return;
  const which = table ? g.table : g.scores;
  const n = table ? tablePages(snap.tables?.leagues, tickedLeagues(g.table, st.match.competition)).length : (snap.scores?.pages || []).length;
  const err = table ? (!snap.tables?.updatedAt && snap.tables?.error) : (!snap.scores?.pages?.length && snap.scores?.error);
  const name = table ? 'League table' : 'Scores board';
  $('pg-text').innerHTML = `<b>${name}</b>${err ? ` · <span class="sc-err">no data: ${esc(err)}</span>` : n > 1 ? ` · page ${pageIndex(which, n, sock.now()) + 1} of ${n}` : n ? '' : table ? ' · no league picked' : ' · no games today'}`;
  // countdown to the next page (only while it turns by itself)
  const turning = !err && n > 1 && which.auto && which.pageSetAt;
  $('pg-left').hidden = !turning;
  if (turning) {
    const per = (which.pageSec || 10) * 1000, left = per - ((sock.now() - which.pageSetAt) % per + per) % per;
    $('pg-left-n').textContent = `${Math.ceil(left / 1000)}s`;
    $('pg-left').style.setProperty('--left', `${(left / per) * 100}%`);
    $('pg-left').classList.toggle('soon', left <= 3000);
  }
  $('pg-next').disabled = n < 2;
  $('pg-options').hidden = table; // the league table's options are in its own pop-up
}
setInterval(updatePageBar, 250);

/** The options card lives in Settings; the ⚙ on the page bar borrows it into a pop-up. */
function openBoardsOptions() {
  openSheet('Scores board', '');
  const card = $('boards-opts');
  card.dataset.sheetHome = 'boards-opts-home';
  $('sheet-body').append(card);
}

function render() {
  if (!snap) return;
  const { state: st, score, undo, obs, demo } = snap;
  const g = st.graphics;
  try { renderElsewhere(); } catch (err) { console.warn('goals elsewhere:', err); }
  try { renderTextCard(); } catch (err) { console.warn('text lower third:', err); }
  try { renderCameras(); } catch (err) { console.warn('cameras:', err); }
  try { renderTestVideo(snap.testVideo); } catch (err) { console.warn('test video:', err); }
  try { renderRemote(snap.remote); } catch (err) { console.warn('remote access:', err); }

  // header
  $('top-title').textContent = st.teams.home.short && st.teams.away.short
    ? `${st.teams.home.short} v ${st.teams.away.short}${st.match.competition ? ' · ' + st.match.competition : ''}` : 'Match Control · open Lineups to pick teams';
  const undoBtn = $('btn-undo');
  undoBtn.disabled = !undo.depth;
  undoBtn.innerHTML = `<span>⟲</span><span>${undo.label ? `Undo: ${esc(undo.label)}` : 'Undo'}</span>`;

  // banners
  $('dot-obs').classList.toggle('on', obs.connected);
  $('dot-obs').classList.toggle('warn', !obs.connected);
  $('dot-obs').title = obs.connected ? `OBS connected (${obs.url})` : `OBS: ${obs.error || 'not connected'}`;
  $('banner-obs').hidden = obs.connected;
  const replaysOn = snap.replay?.settings?.enabled !== false;
  $('banner-obs').textContent = `⚠ OBS not connected (${obs.error || 'connecting…'}). Graphics still work${replaysOn ? ", but replays can't play until it's back" : ''}.`;
  $('banner-demo').hidden = !demo.running;
  $('demo-step').textContent = `DEMO: ${demo.step || 'running'}`;

  // teams + score
  for (const side of ['home', 'away']) {
    const t = st.teams[side];
    $(`short-${side}`).textContent = t.short || side.toUpperCase();
    $(`chip-${side}`).style.background = t.colors.primary;
    $(`score-${side}`).textContent = score[side];
    document.querySelectorAll(`.lbl-${side}`).forEach(el => { el.textContent = t.short || side.toUpperCase(); });
    $(`tog-lu-${side}`).querySelector('.lu-name').textContent = t.short || side.toUpperCase();
    $(`cs-chip-${side}`).style.background = t.colors.primary;
  }

  // clock
  const c = st.clock;
  const canRun = PLAYING_PERIODS.includes(c.period) || c.period === 'PRE' || c.period === 'HT';
  const btn = $('btn-clock');
  btn.textContent = c.running ? '❚❚ PAUSE' : c.period === 'PRE' ? '▶ KICK OFF (1H)' : c.period === 'HT' ? '▶ START 2ND HALF' : '▶ START';
  btn.className = `btn big ${c.running ? 'running' : 'stopped'}`;
  btn.disabled = !canRun;
  $('period-badge').textContent = c.period;
  document.querySelectorAll('#periods .seg').forEach(s => s.classList.toggle('active', s.dataset.period === c.period));
  const addedInput = $('added-val');
  // Don't overwrite what the operator is typing.
  if (document.activeElement !== addedInput) addedInput.value = c.addedTime ? String(c.addedTime) : '';
  // Show lights up while the "+N" is actually on screen; with no added time it's just armed.
  const addedOn = g.added?.visible !== false;
  setOn('tog-added', addedOn && c.addedTime > 0 && PLAYING_PERIODS.includes(c.period));
  $('tog-added').classList.toggle('armed', addedOn && !(c.addedTime > 0));
  $('tog-added').title = addedOn ? (c.addedTime > 0 ? 'Showing on the scorebug (press to hide it, the number is kept)' : 'Will show as soon as you set added time') : 'Hidden: press to put it back on the scorebug';
  updateClock();

  // two-legged tie
  const agg = aggregate(st);
  $('agg-line').hidden = !agg;
  if (agg) {
    $('agg-line').innerHTML = `Aggregate <strong>${agg.home}–${agg.away}</strong> <span class="muted">(first leg ${agg.firstLeg.home}–${agg.firstLeg.away})</span>`;
  }

  // penalty shootout tile: only while in PEN (or while its graphic is still on screen)
  const so = shootoutSummary(st.shootout.kicks);
  $('pens-card').hidden = !(c.period === 'PEN' || g.shootout.visible);
  setOn('tog-pens', g.shootout.visible);
  $('pens-status').textContent = so.decided
    ? `· ${st.teams[so.winner].short} win ${so[so.winner]}–${so[otherSide(so.winner)]}`
    : so.total ? `· ${so.home}–${so.away}${so.suddenDeath ? ' · sudden death' : ''}` : '';
  for (const side of ['home', 'away']) {
    const t = st.teams[side];
    $(`pens-short-${side}`).textContent = t.short || side.toUpperCase();
    $(`pens-chip-${side}`).style.background = t.colors.primary;
    $(`pens-total-${side}`).textContent = so[side];
    $(`pens-dots-${side}`).innerHTML = so.rows[side].map(r => `<i class="pd ${r || 'empty'}">${r === 'scored' ? '✓' : r === 'missed' ? '✗' : ''}</i>`).join('');
    const teamEl = $(`pens-team-${side}`);
    teamEl.classList.toggle('next', so.next === side);
    teamEl.classList.toggle('win', so.winner === side);
    teamEl.querySelectorAll('[data-act=pen]').forEach(b => { b.disabled = so.decided; });
  }

  // toggles
  setOn('tog-scorebug', g.scorebug.visible);
  setOn('tog-clock', g.scorebug.clock !== false);
  setOn('tog-lt', g.lowerThird.visible);
  for (const k of ['KO', 'HT', 'FT']) setOn(`tog-${k}`, g.board.visible && g.board.kind === k);
  setOn('tog-lu-home', g.lineup.visible && g.lineup.team === 'home');
  setOn('tog-lu-away', g.lineup.visible && g.lineup.team === 'away');

  // league table board (its leagues are picked in a pop-up when it's shown)
  setOn('tog-table', !!g.table?.visible);

  // other scores board
  const sc = g.scores || {};
  const scs = snap.scores || {};
  setOn('tog-scores', sc.visible);
  if (document.activeElement !== $('sc-auto')) $('sc-auto').checked = sc.auto !== false;
  if (document.activeElement !== $('sc-short')) $('sc-short').checked = !!sc.shortNames;
  const nPages = (scs.pages || []).length;
  updatePageBar();
  const when = scs.updatedAt ? new Date(scs.updatedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : null;
  $('sc-status').className = `hint ${scs.error ? 'sc-err' : ''}`;
  $('sc-status').textContent = scs.error
    ? `Couldn't get scores: ${scs.error}.${when ? ` Showing the ones from ${when}.` : ''}`
    : when ? `Today's games, updated ${when}${sc.visible ? ' (every minute while on screen)' : ''}.${nPages ? '' : ' None in the chosen competitions today.'}`
      : 'Getting today\'s scores…';

  // settings
  $('opt-show-goal').checked = st.settings.autoShow.goal;
  $('opt-show-card').checked = st.settings.autoShow.card;
  $('opt-show-sub').checked = st.settings.autoShow.sub;
  $('opt-sting').checked = st.settings.sting;
  $('opt-sting-away').checked = st.settings.stingAway;

  // cards & subs waiting to be shown
  const queueable = new Map(st.events.filter(e => e.type === 'sub' || e.type === 'card').map(e => [e.id, e]));
  const q = (g.eventQueue || []).map(id => queueable.get(id)).filter(Boolean);
  // Always visible so it's easy to find; empty until a card or sub is entered.
  const qSubs = st.settings.autoShow.sub, qCards = st.settings.autoShow.card;
  $('subq').hidden = !q.length;
  $('subq-count').textContent = q.length ? `${q.length} waiting` : '';
  $('subq-show').innerHTML = q.length ? `▶ ${q.length > 1 ? `Show all ${q.length}` : 'Show'}`
    : `▶ Show <small>${qSubs || qCards ? 'Nothing waiting' : 'Card and sub graphics are off in Settings'}</small>`;
  $('subq-show').disabled = !q.length;
  $('subq-clear').hidden = !q.length;
  const pname = (side, id) => { const p = findPlayer(st.teams[side], id); return p ? esc(`${p.number ?? ''} ${p.name}`.trim()) : '—'; };
  const what = ev => ev.type === 'card'
    ? `<i class="ci ${ev.secondYellow ? 'second' : ev.card}"></i> ${pname(ev.team, ev.playerId)}`
    : `<span class="on">▲ ${pname(ev.team, ev.onId)}</span> <span class="off">▼ ${pname(ev.team, ev.offId)}</span>`;
  $('subq-list').innerHTML = q.map((ev, i) => `<li>
    <span class="subq-who"><b>${esc(st.teams[ev.team].short)}</b> ${what(ev)} <span class="muted">${esc(ev.minute)}'</span></span>
    <button class="btn small" data-act="subq-up" data-id="${esc(ev.id)}" ${i === 0 ? 'disabled' : ''} title="Earlier">↑</button>
    <button class="btn small" data-act="subq-down" data-id="${esc(ev.id)}" ${i === q.length - 1 ? 'disabled' : ''} title="Later">↓</button>
    <button class="btn small danger-ghost" data-act="subq-remove" data-id="${esc(ev.id)}" title="Don't show this one">✕</button></li>`).join('')
    || `<li class="subq-empty">${qSubs || qCards
      ? `Nothing waiting. ${qCards && qSubs ? 'Cards and subs' : qCards ? 'Cards' : 'Subs'} you enter wait here until you press Show.`
      : 'Card and sub graphics are off (Settings → Queue card / sub graphics).'}</li>`;

  // events
  const evKey = `${st.rev}`;
  if (evKey !== lastEventsKey) {
    lastEventsKey = evKey;
    const evs = [...st.events].reverse();
    $('events').innerHTML = evs.length ? evs.map(ev => eventRow(ev, st)).join('') : '<li class="empty">No events yet</li>';
    $('ev-count').textContent = evs.length ? `(${evs.length})` : '';
  }

}

function updateClock() {
  if (!snap) return;
  const { state: st } = snap;
  const el = $('clock');
  el.textContent = formatClock(displayMs(st.clock, st.match, sock.now()));
  el.classList.toggle('paused', !st.clock.running && PLAYING_PERIODS.includes(st.clock.period));
  // "On air: 2 of 3" while a queue of cards/subs is on air
  const lt = st.graphics.lowerThird;
  const onair = lt.visible && lt.kind === 'queue' && (lt.eventIds || []).length > 1;
  $('subq-onair').hidden = !onair;
  if (onair) {
    const n = lt.eventIds.length;
    const i = Math.min(n - 1, Math.floor((sock.now() - lt.shownAt) / (lt.stepMs || 6000)));
    $('subq-onair').textContent = `On air: ${i + 1} of ${n}`;
  }
  updateTextOnAir();
}
setInterval(updateClock, 200);
