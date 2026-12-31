// The Adverts tab and the Adverts box on the Live tab (server/adverts.js plays them in OBS).
// The state comes with every match snapshot (snap.adverts); the buttons POST to /api/adverts.
// Uploads: the dock reads each video first (its length, and a picture from it for the list), then sends it.
import { esc } from '/shared/socket.js';

const $ = id => document.getElementById(id);
const clock = ms => {
  if (ms == null || !Number.isFinite(ms)) return '–:––';
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const mb = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);

/** The length of a video and a small JPEG from it (a second in), read in the browser. Either can be null. */
function readVideo(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let done = false;
    const finish = (durationMs, blob) => { if (done) return; done = true; URL.revokeObjectURL(url); resolve({ durationMs, blob }); };
    setTimeout(() => finish(Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : null, null), 8000);
    v.muted = true; v.preload = 'auto'; v.src = url;
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); };
    v.onseeked = () => {
      const c = document.createElement('canvas');
      c.width = 320; c.height = Math.round(320 * (v.videoHeight / v.videoWidth || 9 / 16));
      try { c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); } catch {}
      c.toBlob(b => finish(Math.round(v.duration * 1000), b), 'image/jpeg', 0.75);
    };
    v.onerror = () => finish(null, null);
  });
}

export function initAdverts({ sock, toast, setTab, ask, getPin }) {
  let ad = null;          // snap.adverts
  let halfTime = false;   // the clock is at HT, or the HT board is up
  let listKey = '';
  let uploading = false;
  const pics = new Map(); // thumb URL → blob URL (fetched with the PIN, so it works over remote access too)

  const post = async body => {
    const r = await fetch('/api/adverts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ ok: false, error: `Failed (${r.status})` }));
    if (!j.ok) toast(j.error || 'Something went wrong', true);
    return j;
  };
  const pic = url => {
    if (!url) return '';
    if (pics.has(url)) return pics.get(url);
    pics.set(url, '');
    fetch(url, { headers: { 'x-pin': getPin() } }).then(r => (r.ok ? r.blob() : null)).then(b => {
      if (!b) return;
      pics.set(url, URL.createObjectURL(b));
      listKey = '';
      draw();
    }).catch(() => {});
    return '';
  };
  const thumbOf = id => pic(ad?.list?.find(a => a.id === id)?.thumb);
  const ticked = () => (ad?.list || []).filter(a => a.on);

  // ---------------------------------------------------------------- drawing
  function drawList() {
    const list = ad?.list || [];
    const key = JSON.stringify([list, ad?.playing?.id, [...pics.values()].join()]);
    if (key === listKey || document.activeElement?.closest?.('#ad-list input[type=text]')) return;
    listKey = key;
    $('ad-list').innerHTML = list.length ? list.map((a, i) => {
      const src = pic(a.thumb);
      const now = ad?.playing?.id === a.id;
      return `<div class="ad-row${now ? ' now' : ''}${a.on ? '' : ' off'}" draggable="true" data-id="${esc(a.id)}">
        <span class="grip" title="Drag to move">⋮⋮</span>
        ${src ? `<img src="${esc(src)}" alt="">` : '<span class="ad-nopic">No picture</span>'}
        <div class="nm"><input type="text" class="input" value="${esc(a.name)}" maxlength="60" data-ad-name="${esc(a.id)}" aria-label="Name">
          <small>${now ? '<b class="ad-now-tag">● Playing now</b> · ' : ''}${esc(a.file)} · ${mb(a.size)}</small></div>
        <span class="len">${clock(a.durationMs)}</span>
        <span class="ad-move"><button class="btn small" data-ad-move="-1" data-id="${esc(a.id)}" ${i ? '' : 'disabled'} title="Move up">↑</button><button class="btn small" data-ad-move="1" data-id="${esc(a.id)}" ${i < list.length - 1 ? '' : 'disabled'} title="Move down">↓</button></span>
        <input type="checkbox" class="sn-sw" data-ad-on="${esc(a.id)}" ${a.on ? 'checked' : ''} title="${a.on ? 'Playing in the list (untick to skip it)' : 'Skipped (tick to play it)'}">
        <button class="btn small danger-ghost" data-ad-del="${esc(a.id)}" title="Remove (deletes the video from this PC)">✕</button></div>`;
    }).join('') : '<p class="sn-empty">No adverts yet. Add your sponsors\' videos below.</p>';
  }

  function draw() {
    if (!ad) return;
    const p = ad.playing;
    const on = ticked();
    const total = on.reduce((t, a) => t + (a.durationMs || 0), 0);
    $('ad-error').hidden = !ad.error;
    $('ad-error').textContent = ad.error || '';
    drawList();
    // now playing
    $('ad-now-sub').textContent = p ? `· advert ${p.index} of ${p.total} · ${p.loop ? 'loop until stopped' : 'once through'}` : on.length ? `· ${on.length} ready · ${clock(total)} in all` : '';
    $('ad-now-name').textContent = p ? p.name : ad.active ? 'Starting…' : 'Not playing';
    $('ad-now-file').textContent = p ? (ad.list.find(a => a.id === p.id)?.file || '') : '';
    const img = p ? thumbOf(p.id) : (on[0] ? thumbOf(on[0].id) : '');
    if (img) $('ad-frame-img').src = img; else $('ad-frame-img').removeAttribute('src');
    $('ad-frame-none').hidden = !!img;
    $('ad-frame').classList.toggle('live', !!ad.onAir);
    $('ad-air').hidden = !ad.onAir;
    const nextOf = () => {
      if (!p) return on.length ? `First: <b>${esc(on[0].name)}</b>` : '';
      const i = on.findIndex(a => a.id === p.id);
      const nx = on[i + 1] || (p.loop ? on[0] : null);
      return nx ? `Next: <b>${esc(nx.name)}</b> (${clock(nx.durationMs)})` : 'Last one: then back to the live camera';
    };
    $('ad-next').innerHTML = nextOf();
    document.querySelectorAll('[data-ad="play"]').forEach(b => { b.disabled = !!ad.active || !on.length; });
    document.querySelectorAll('[data-ad="skip"], [data-ad="stop"]').forEach(b => { b.disabled = !ad.active; });
    // options
    document.querySelectorAll('[data-ad-loop]').forEach(b => b.classList.toggle('act', (b.dataset.adLoop === '1') === !!ad.loop));
    document.querySelectorAll('[data-ad-opt]').forEach(el => { el.checked = !!ad[el.dataset.adOpt]; });
    if (document.activeElement !== $('ad-volume')) { $('ad-volume').value = ad.volume; $('ad-volume-val').textContent = `${ad.volume}%`; }
    const first = p || on[0] || ad.list[0];
    $('ad-tag-t2').textContent = first?.name || 'Sponsor';
    const tp = first ? thumbOf(first.id) : '';
    $('ad-tag-pic').style.backgroundImage = tp ? `url("${tp}")` : '';
    $('ad-tag-prev').classList.toggle('off', !ad.tag);
    // the Live tab's box
    const ht = !!(halfTime && ad.offerAtHt && !ad.active && on.length);
    $('ad-box').classList.toggle('ht', ht);
    $('ad-box-body').innerHTML = ad.active
      ? `<div class="row3">${thumbOf(p?.id) ? `<img src="${esc(thumbOf(p.id))}" alt="">` : '<span class="ad-nopic sm"></span>'}<div><b>${esc(p?.name || 'Starting…')}</b>
          <span class="muted ad-box-left" id="ad-box-left"></span><div class="ad-prog sm"><i id="ad-box-prog"></i></div></div></div>
        <div class="bt"><button class="btn" data-ad="skip">⏭ Skip</button><button class="btn danger" data-ad="stop">■ Stop</button></div>`
      : on.length
        ? `${ht ? '<p class="ad-ht">Half time: play the adverts?</p>' : ''}<div class="bt one"><button class="btn ok${ht ? ' big' : ''}" data-ad="play">▶ Play adverts <small>(${on.length} · ${clock(total)}${ad.loop ? ' · loop' : ''})</small></button></div>`
        : '<p class="snd-empty">No adverts yet: add them on the Adverts tab.</p>';
    tick();
  }

  /** The progress bars and countdowns (4 times a second while playing). */
  function tick() {
    const p = ad?.playing;
    const inMs = p ? sock.now() - p.startedAt : 0;
    const pct = p?.durationMs ? Math.min(100, (100 * inMs) / p.durationMs) : 0;
    for (const id of ['ad-prog', 'ad-box-prog']) { const el = $(id); if (el) el.style.width = `${pct}%`; }
    $('ad-t-in').textContent = p ? clock(inMs) : '';
    $('ad-t-left').textContent = p?.durationMs ? `-${clock(p.durationMs - inMs)}` : '';
    const left = $('ad-box-left');
    if (left && p) left.textContent = ` · ${p.durationMs ? `${clock(p.durationMs - inMs)} left · ` : ''}${p.index} of ${p.total}`;
  }
  setInterval(() => { if (ad?.playing) tick(); }, 250);

  // ---------------------------------------------------------------- buttons
  async function onClick(e) {
    const b = e.target.closest('[data-ad], [data-ad-loop], [data-ad-move], [data-ad-del]');
    if (!b || b.disabled) return;
    if (b.dataset.ad === 'open') return setTab('adverts');
    if (b.dataset.ad) return post({ op: b.dataset.ad });
    if (b.dataset.adLoop) return post({ op: 'options', options: { loop: b.dataset.adLoop === '1' } });
    if (b.dataset.adMove) {
      const ids = ad.list.map(a => a.id);
      const i = ids.indexOf(b.dataset.id), j = i + Number(b.dataset.adMove);
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return post({ op: 'order', ids });
    }
    if (b.dataset.adDel) {
      const a = ad.list.find(x => x.id === b.dataset.adDel);
      if (a && await ask(`Remove "${a.name}"? Its video is deleted from this PC.`, 'Remove', true)) post({ op: 'remove', id: a.id });
    }
  }
  function onChange(e) {
    const el = e.target;
    if (el.dataset.adOn) post({ op: 'update', id: el.dataset.adOn, on: el.checked });
    else if (el.dataset.adName) { post({ op: 'update', id: el.dataset.adName, name: el.value }); listKey = ''; }
    else if (el.dataset.adOpt) post({ op: 'options', options: { [el.dataset.adOpt]: el.checked } });
    else if (el.id === 'ad-volume') post({ op: 'options', options: { volume: Number(el.value) } });
  }
  for (const root of [$('ads-app'), $('ad-box')]) {
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
  }
  $('ad-volume').addEventListener('input', e => { $('ad-volume-val').textContent = `${e.target.value}%`; });
  $('ad-list').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.adName) e.target.blur(); });

  // drag a row onto another's place
  let dragId = null;
  $('ad-list').addEventListener('dragstart', e => {
    const row = e.target.closest?.('.ad-row');
    if (!row || e.target.closest('input, button')) { e.preventDefault(); return; }
    dragId = row.dataset.id;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', dragId); } catch {}
  });
  $('ad-list').addEventListener('dragover', e => {
    if (!dragId) return;
    e.preventDefault();
    const over = e.target.closest('.ad-row');
    document.querySelectorAll('#ad-list .ad-row.drop').forEach(r => r !== over && r.classList.remove('drop'));
    if (over && over.dataset.id !== dragId) over.classList.add('drop');
  });
  $('ad-list').addEventListener('drop', e => {
    e.preventDefault();
    const over = e.target.closest('.ad-row');
    if (!dragId || !over || over.dataset.id === dragId) return;
    const ids = ad.list.map(a => a.id).filter(id => id !== dragId);
    ids.splice(ad.list.findIndex(a => a.id === over.dataset.id), 0, dragId);
    post({ op: 'order', ids });
  });
  $('ad-list').addEventListener('dragend', () => {
    dragId = null;
    document.querySelectorAll('#ad-list .dragging, #ad-list .drop').forEach(r => r.classList.remove('dragging', 'drop'));
  });

  // uploads, one after another (with a progress bar)
  $('ad-input').addEventListener('change', async () => {
    const files = [...$('ad-input').files];
    $('ad-input').value = '';
    if (!files.length || uploading) return;
    uploading = true;
    $('ad-bar').hidden = false;
    try {
      for (const [k, file] of files.entries()) {
        const of = files.length > 1 ? ` (${k + 1} of ${files.length})` : '';
        const bar = (pct, text) => { $('ad-bar-fill').style.width = `${pct}%`; $('ad-bar-text').textContent = text; };
        bar(0, `Reading ${file.name}${of}…`);
        const { durationMs, blob } = await readVideo(file);
        const j = await new Promise(resolve => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', `/api/adverts/file?name=${encodeURIComponent(file.name)}${durationMs ? `&durationMs=${durationMs}` : ''}`);
          xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
          xhr.setRequestHeader('x-pin', getPin());
          xhr.upload.onprogress = e => { if (e.lengthComputable) bar(Math.round((100 * e.loaded) / e.total), `Uploading ${file.name}${of}… ${Math.round((100 * e.loaded) / e.total)}%`); };
          xhr.onloadend = () => {
            let r = null;
            try { r = JSON.parse(xhr.responseText); } catch {}
            resolve(r || { ok: false, error: xhr.status ? `Upload failed (${xhr.status})` : 'Upload failed: lost the connection to the app' });
          };
          xhr.send(file);
        });
        if (!j.ok) { toast(`${file.name}: ${j.error}`, true); continue; }
        if (blob && j.added) {
          await fetch(`/api/adverts/${j.added}/thumb`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'x-pin': getPin() }, body: blob }).catch(() => {});
        }
        toast(`Added ${file.name}`);
      }
    } finally {
      uploading = false;
      $('ad-bar').hidden = true;
    }
  });

  return {
    render(snap) {
      ad = snap?.adverts || null;
      const board = snap?.state?.graphics?.board;
      halfTime = snap?.state?.clock?.period === 'HT' || !!(board?.visible && board.kind === 'HT');
      draw();
    },
  };
}
