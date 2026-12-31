// The Sound tab and the Sound box on the Live tab (server/sound.js does the work in OBS).
// The list of sources comes as 'sound' messages (when anything changes); the level meters as 'sound-meters'
// (10 a second), which only move the bars.
import { esc } from '/shared/socket.js';

const $ = id => document.getElementById(id);
const svg = body => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const SPK = '<path d="M11 5 6 9H3v6h3l5 4z"/>';
const ICON = {
  on: svg(`${SPK}<path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>`),
  muted: svg(`${SPK}<path d="m22 9-6 6"/><path d="m16 9 6 6"/>`),
  phones: svg('<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z"/><path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/>'),
};
const MIN_DB = -60; // the fader's bottom: silent
const MODES = [['picture', 'With picture'], ['always', 'Always on'], ['off', 'Off']];
const pct = db => Math.max(0, Math.min(100, ((db - MIN_DB) / -MIN_DB) * 100));
const dbText = db => (db <= -99 ? '-∞' : db.toFixed(1));

export function initSound({ sock, toast, setTab, getSnap, cutTo, getPin = () => '' }) {
  let st = null;          // the last 'sound' status
  let levels = {};        // name → [peak dB, level dB]
  let pictures = {};      // camera name → picture from OBS (the same ones as the Live tab's Cameras box)
  const holds = {};       // name → {db, at}: the peak tick holds for a moment
  let mixKey = '';
  const timers = {};
  let dragging = false;   // a fader is held down: the mixer isn't redrawn under it
  document.addEventListener('pointerdown', e => { if (e.target.closest?.('#sn-mix .sn-fader')) dragging = true; });
  document.addEventListener('pointerup', () => { if (dragging) { dragging = false; setTimeout(render, 400); } });
  document.addEventListener('pointercancel', () => { dragging = false; });

  const req = (msg, done) => sock.request({ type: 'sound', ...msg }).then(r => { if (r && r.ok === false) toast(r.error || 'Could not change the sound', 'error'); done?.(r); });
  const later = (key, fn, ms = 120) => { clearTimeout(timers[key]); timers[key] = setTimeout(fn, ms); };

  // ---------------------------------------------------------------- rendering
  function meter(name, small = false) {
    return `<div class="sn-meter${small ? ' small' : ''}" data-meter="${esc(name)}"><i></i>${small ? '' : '<b></b>'}</div>`;
  }

  function row(s) {
    const tags = [];
    if (s.onAir) tags.push('<span class="sn-tag air">ON AIR</span>');
    else if (s.heard) tags.push(`<span class="sn-tag hear">HEARD${s.camera && s.mode === 'always' ? ' · always on' : ''}</span>`);
    const sub = [s.label, s.delaySec ? `about ${s.delaySec} s behind` : '', s.camera && !s.heard && !s.muted ? 'not heard now' : ''].filter(Boolean).join(' · ');
    const replayVol = getSnap()?.replay?.settings?.volume;
    const advertVol = getSnap()?.adverts?.volume;
    // the replay and advert players: a % slider, the same setting as on the Replays settings / Adverts tab
    const fader = s.replay
      ? `<input type="range" class="sn-fader" min="0" max="100" step="1" value="${Number(replayVol ?? 50)}" data-sn="replayvol" aria-label="Replay sound">`
      : s.advert
      ? `<input type="range" class="sn-fader" min="0" max="100" step="5" value="${Number(advertVol ?? 80)}" data-sn="advertvol" aria-label="Advert sound">`
      : `<input type="range" class="sn-fader" min="${MIN_DB}" max="0" step="0.5" value="${Math.max(MIN_DB, s.db)}" data-sn="volume" data-name="${esc(s.name)}" aria-label="Volume of ${esc(s.name)}">`;
    const value = s.muted ? 'MUTED' : s.replay ? `${Number(replayVol ?? 50)}%` : s.advert ? `${Number(advertVol ?? 80)}%` : dbText(s.db);
    let extra = '';
    if (s.camera) {
      extra = `<div class="sn-extra">Sound <span class="sn-seg">${MODES.map(([m, l]) => `<button class="${s.mode === m ? 'act' : ''}" data-sn="mode" data-mode="${m}" data-name="${esc(s.name)}">${l}</button>`).join('')}</span>
        ${syncBox(s)}${s.mode === 'always' ? exceptBox(s) : ''}</div>`;
    } else if (!s.replay && !s.advert) {
      const srt = (st?.sources || []).filter(c => c.camera && c.delaySec);
      extra = `<div class="sn-extra">${s.special ? 'Plays in every scene' : 'Plays with every camera'} ${syncBox(s)}
        ${srt.map(c => `<button class="sn-mini" data-sn="match" data-name="${esc(s.name)}" data-ms="${Math.round(c.delaySec * 1000)}">Match camera ${c.number} (+${Math.round(c.delaySec * 1000)} ms)</button>`).join('')}</div>`;
    }
    const clip = (st?.warnings || []).find(w => w.id === 'clip' && w.source === s.name);
    if (clip && extra) extra = extra.replace(/<\/div>$/, `<span class="sn-cliptag">Clipping ${clip.count}× in the last minute: turn it down a little</span></div>`);
    else if (clip) extra = `<div class="sn-extra"><span class="sn-cliptag">Clipping ${clip.count}× in the last minute: turn it down a little</span></div>`;
    const pic = s.camera ? `<button class="sn-pic${s.onAir ? ' air' : ''}" data-sn="cut" data-name="${esc(s.name)}" title="${s.onAir ? 'On air' : `Switch to camera ${s.number}${s.number <= 9 ? ` (key ${s.number})` : ''}`}"><img alt=""><span class="nopic">No picture</span><span class="n">${s.number}</span></button>` : '';
    return `<div class="sn-row${s.camera ? ' has-pic' : ''}${s.heard ? ' heard' : ''}${s.muted ? ' muted' : ''}${!s.heard ? ' quiet' : ''}" data-row="${esc(s.name)}">${pic}
      <div class="sn-who"><b title="${esc(s.name)}">${esc(s.name)}</b><small>${tags.join('')}${esc(sub)}</small></div>
      <div class="sn-fbox">${meter(s.name)}${fader}<div class="sn-scale"><span>-60</span><span>-40</span><span>-20</span><span>-9</span><span>0 dB</span></div></div>
      <div class="sn-db" data-dbtext="${esc(s.name)}">${value}</div>
      <div class="sn-acts">
        <button class="sn-ib${s.muted ? ' mute-on' : ''}" data-sn="mute" data-name="${esc(s.name)}" data-on="${s.muted ? 0 : 1}" title="${s.muted ? 'Unmute' : 'Mute'}" aria-label="${s.muted ? 'Unmute' : 'Mute'} ${esc(s.name)}">${s.muted ? ICON.muted : ICON.on}</button>
        <button class="sn-ib${s.monitor ? ' hp-on' : ''}" data-sn="monitor" data-name="${esc(s.name)}" data-on="${s.monitor ? 0 : 1}" title="${s.monitor ? 'Stop listening' : 'Listen on the headphones of the PC running OBS'}" aria-label="Headphones for ${esc(s.name)}">${ICON.phones}</button>
      </div>${extra}</div>`;
  }

  // Always on, except while chosen cameras are on air (their sound is stopped then)
  function exceptBox(s) {
    const except = st?.settings?.except?.[s.name] || [];
    const others = (st?.sources || []).filter(c => c.camera && c.name !== s.name);
    const names = others.filter(c => except.includes(c.name)).map(c => `camera ${c.number}`);
    const note = `Heard even when it isn't on screen${names.length ? `, except while ${names.join(' or ')} is on air` : ''}.${s.delaySec ? ` Its sound is about ${s.delaySec} s behind the other cameras' pictures.` : ''}`;
    return `${others.length ? `<span class="sn-except">Except while on air <span class="sn-seg">${others.map(c => `<button class="${except.includes(c.name) ? 'act ex' : ''}" data-sn="except" data-name="${esc(s.name)}" data-cam="${esc(c.name)}" title="${esc(c.name)}">Camera ${c.number}</button>`).join('')}</span></span>` : ''}
      <span class="sn-note">${esc(note)}</span>`;
  }

  function syncBox(s) {
    return `<label class="sn-sync">Delay <input type="number" class="sn-ms" step="10" value="${s.syncMs}" data-sn="sync" data-name="${esc(s.name)}" aria-label="Delay for ${esc(s.name)} in milliseconds"> ms</label>`;
  }

  function render() {
    const app = $('sound-app'), box = $('snd-card');
    if (!app || !box) return;
    const sources = st?.sources || [];
    // the mixer is redrawn only when something in it changed, and never while a fader or delay box is in use
    const key = JSON.stringify([st?.connected, sources, st?.settings?.except, st?.warnings?.filter(w => w.id === 'clip').map(w => [w.source, w.count]), getSnap()?.replay?.settings?.volume, getSnap()?.adverts?.volume]);
    const el = document.activeElement;
    const busy = dragging || (el?.closest?.('#sn-mix') && el.tagName === 'INPUT' && el.type !== 'range'); // dragging a fader or typing a delay
    if (key !== mixKey && !busy) {
      mixKey = key;
      const keep = el?.closest?.('#sn-mix') && el.type === 'range' ? el.dataset.name || el.dataset.sn : null; // a focused fader keeps its focus
      $('sn-mix').innerHTML = !st?.connected
        ? '<p class="sn-empty">The main OBS isn\'t connected, so its sound can\'t be shown.</p>'
        : sources.length ? sources.map(row).join('') : '<p class="sn-empty">No sources with sound in the live scene yet.</p>';
      showPictures();
      if (keep) [...$('sn-mix').querySelectorAll('.sn-fader')].find(f => (f.dataset.name || f.dataset.sn) === keep)?.focus();
    }
    // warnings: at the top of the tab, and in the Live box
    const warns = st?.warnings || [];
    $('sn-alerts').innerHTML = warns.map(w => `<div class="sn-alert"><b>${esc(w.text.split(':')[0])}</b>${w.text.includes(':') ? `: ${esc(w.text.split(':').slice(1).join(':').trim())}` : ''}</div>`).join('');
    $('snd-sum-warn').innerHTML = warns.map(w => `<div class="snd-warn">${esc(w.text)}</div>`).join('');
    // the Live box: what can be heard now
    const heard = sources.filter(s => s.heard || (s.muted && !s.replay && !s.advert && (s.onAir || s.special || s.mode === 'always')));
    $('snd-sum').innerHTML = !st?.connected ? '<p class="snd-empty">The main OBS isn\'t connected.</p>'
      : heard.length ? heard.map(s => `<div class="snd-row${s.muted ? ' muted' : ''}"><b title="${esc(s.name)}">${esc(s.camera ? (s.onAir ? s.name : `Camera ${s.number}${s.mode === 'always' ? ' (always on)' : ''}`) : s.name)}</b>${meter(s.name, true)}
          <button class="sn-ib${s.muted ? ' mute-on' : ''}" data-sn="mute" data-name="${esc(s.name)}" data-on="${s.muted ? 0 : 1}" title="${s.muted ? 'Unmute' : 'Mute'}" aria-label="${s.muted ? 'Unmute' : 'Mute'} ${esc(s.name)}">${s.muted ? ICON.muted : ICON.on}</button></div>`).join('')
        : '<p class="snd-empty">Nothing can be heard right now.</p>';
    // side panel
    const heardNames = sources.filter(s => s.heard).map(s => (s.camera && !s.onAir ? `camera ${s.number}${s.mode === 'always' ? ' (always on)' : ''}` : s.name));
    $('sn-out-note').textContent = heardNames.length ? `What the stream hears right now: ${heardNames.join(', ')}.` : 'Nothing can be heard right now.';
    const set = st?.settings;
    if (set) {
      for (const k of ['silence', 'clipping', 'muted']) $(`sn-w-${k}`).checked = set.warnings[k] !== false;
      $('sn-duck').checked = !!set.duck.on;
      if (document.activeElement !== $('sn-duck-level')) { $('sn-duck-level').value = set.duck.level; $('sn-duck-val').textContent = `${set.duck.level}%`; }
      $('sn-duck-row').classList.toggle('off', !set.duck.on);
    }
    const rv = getSnap()?.replay?.settings?.volume;
    if (rv != null && document.activeElement !== $('sn-rvol')) { $('sn-rvol').value = rv; $('sn-rvol-val').textContent = `${rv}%`; }
    paintMeters();
  }

  function showPictures() {
    for (const b of document.querySelectorAll('#sn-mix .sn-pic')) {
      const img = b.querySelector('img'), src = pictures[b.dataset.name];
      if (src) { if (img.getAttribute('src') !== src) img.src = src; } else img.removeAttribute('src');
    }
  }

  function paintMeters() {
    const now = Date.now();
    let loudest = -100;
    for (const el of document.querySelectorAll('[data-meter]')) {
      const name = el.dataset.meter;
      const src = (st?.sources || []).find(s => s.name === name);
      const [peak = -100] = levels[name] || [];
      const db = src && (src.muted || !src.heard) ? -100 : peak;
      el.style.setProperty('--w', `${pct(db)}%`);
      const h = holds[name];
      if (!h || db > h.db || now - h.at > 1500) holds[name] = { db, at: now };
      el.style.setProperty('--pk', `${pct(holds[name].db)}%`);
      el.classList.toggle('hot', db > -9);
      if (src?.heard) loudest = Math.max(loudest, peak);
    }
    const out = $('sn-out-bar');
    if (out) { out.style.setProperty('--w', `${pct(loudest)}%`); $('sn-out-db').textContent = loudest <= -99 ? 'silent' : `${Math.round(loudest)} dB`; }
  }

  // ---------------------------------------------------------------- buttons
  function onClick(e) {
    const b = e.target.closest('[data-sn]');
    if (!b || b.tagName === 'INPUT') return;
    const name = b.dataset.name;
    switch (b.dataset.sn) {
      case 'mute': req({ op: 'mute', name, on: b.dataset.on === '1' }); break;
      case 'monitor': req({ op: 'monitor', name, on: b.dataset.on === '1' }); break;
      case 'mode': req({ op: 'mode', name, mode: b.dataset.mode }); break;
      case 'match': req({ op: 'sync', name, ms: Number(b.dataset.ms) }); break;
      case 'except': {
        const now = st?.settings?.except?.[name] || [];
        const cam = b.dataset.cam;
        req({ op: 'except', name, cameras: now.includes(cam) ? now.filter(x => x !== cam) : [...now, cam] });
        break;
      }
      case 'open': setTab('sound'); break;
      case 'cut': if (!b.classList.contains('air')) cutTo(name); break;
      default:
    }
  }
  function onInput(e) {
    const el = e.target;
    if (el.dataset.sn === 'volume') {
      const v = Number(el.value);
      const t = el.closest('.sn-row')?.querySelector('[data-dbtext]');
      if (t) t.textContent = v <= MIN_DB ? '-∞' : v.toFixed(1);
      later(`v:${el.dataset.name}`, () => req({ op: 'volume', name: el.dataset.name, db: v <= MIN_DB ? -100 : v }));
    } else if (el.dataset.sn === 'replayvol' || el.id === 'sn-rvol') {
      const v = Number(el.value);
      if (el.id === 'sn-rvol') $('sn-rvol-val').textContent = `${v}%`;
      else { const t = el.closest('.sn-row')?.querySelector('[data-dbtext]'); if (t) t.textContent = `${v}%`; }
      later('rvol', () => sock.request({ type: 'replay', op: 'volume', args: { volume: v } }));
    } else if (el.dataset.sn === 'advertvol') {
      const v = Number(el.value);
      const t = el.closest('.sn-row')?.querySelector('[data-dbtext]'); if (t) t.textContent = `${v}%`;
      later('avol', () => fetch('/api/adverts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify({ op: 'options', options: { volume: v } }) }).catch(() => {}));
    } else if (el.id === 'sn-duck-level') {
      $('sn-duck-val').textContent = `${el.value}%`;
      later('duck', () => req({ op: 'settings', duck: { level: Number(el.value) } }), 250);
    }
  }
  function onChange(e) {
    const el = e.target;
    if (el.dataset.sn === 'sync') req({ op: 'sync', name: el.dataset.name, ms: Number(el.value) || 0 });
    else if (el.id === 'sn-duck') req({ op: 'settings', duck: { on: el.checked } });
    else if (el.id?.startsWith('sn-w-')) req({ op: 'settings', warnings: { [el.id.slice(5)]: el.checked } });
    else if (el.dataset.sn === 'volume' || el.dataset.sn === 'replayvol' || el.dataset.sn === 'advertvol' || el.id === 'sn-rvol') { mixKey = ''; setTimeout(render, 400); } // let go: redraw
  }
  for (const root of [$('sound-app'), $('snd-card')]) {
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
  }
  $('sn-mix').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.sn === 'sync') e.target.blur(); });

  return {
    status(next) { st = next; render(); },
    meters(next) { levels = next || {}; paintMeters(); },
    snap() { render(); },
    pictures(next) { pictures = next || {}; showPictures(); },
  };
}
