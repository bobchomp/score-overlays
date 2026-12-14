// "Set up OBS…" (Settings → General → pre-match check): checks both OBS for what the app needs and adds only
// what's missing. The work happens on the server (server/obs-setup.js); start.bat runs the same checks.
import { esc } from '/shared/socket.js';

const $ = id => document.getElementById(id);
const ICON = { ok: '✓', fix: '+', blocked: '✕', off: '–' };
const CLS = { ok: 'ok', fix: 'bad', blocked: 'warn', off: 'skip' };
const SECTION = { main: 'Main OBS', replay: 'Replay OBS' };

export function initObsSetup({ sock, toast, openSheet, closeSheet, onDone = () => {} }) {
  let report = null;
  let busy = false;

  /** The banner in the pre-match check: a quick count (no device probe), refreshed with each check. */
  async function refreshBanner() {
    if (!sock.connected) return;
    const r = await sock.request({ type: 'obsSetup', op: 'inspect', quick: true }, 15000);
    if (!r.ok) return;
    const n = r.toFix || 0;
    $('obs-setup-banner').hidden = !n;
    $('obs-setup-count').textContent = `${n} thing${n === 1 ? '' : 's'} missing in OBS`;
  }

  function choiceHtml(c) {
    return `<label>${esc(c.label)}<select class="input" data-choice="${esc(c.key)}">${c.options.map(o =>
      `<option value="${esc(o.value)}"${o.value === c.value ? ' selected' : ''}${o.disabled ? ' disabled' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
  }

  function render() {
    const fixes = report.items.filter(i => i.status === 'fix').length;
    let html = `<p class="hint os-intro">Checks both OBS and adds only what's missing. Nothing you've already set up is changed or removed. Safe to run any time.</p>`;
    for (const sec of ['main', 'replay']) {
      html += `<div class="os-sec">${SECTION[sec]}</div><ul class="health-list">`;
      for (const it of report.items.filter(i => i.obs === sec)) {
        html += `<li class="${CLS[it.status]} os-li"><span class="h-icon">${ICON[it.status]}</span><div class="os-main">
          <b>${esc(it.label)}</b>${it.detail ? `<small>${esc(it.detail)}</small>` : ''}
          ${it.choices.length ? `<div class="os-pick">${it.choices.map(choiceHtml).join('')}</div>` : ''}</div></li>`;
      }
      html += '</ul>';
    }
    html += `<div class="row os-actions"><button class="btn primary grow" data-os-apply>${fixes ? `Fix ${fixes} thing${fixes > 1 ? 's' : ''}` : 'Apply'}</button>
      <button class="btn ghost" data-sheet-close>Close</button></div>`;
    $('sheet-body').innerHTML = html;
    markUsed();
    syncApply();
  }

  // The frame rate and cameras can be changed even when nothing's missing.
  function syncApply() {
    const btn = $('sheet-body').querySelector('[data-os-apply]');
    if (!btn || !report) return;
    const fixes = report.items.filter(i => i.status === 'fix').length;
    // things that are fine but had another option picked (frame rate, a different camera)
    const changes = report.items.filter(i => i.status === 'ok' && i.choices.some(c => $('sheet-body').querySelector(`[data-choice="${c.key}"]`)?.value !== c.value)).length;
    const n = fixes + changes;
    btn.disabled = !n;
    btn.textContent = n ? `Fix ${n} thing${n > 1 ? 's' : ''}` : 'Nothing to fix';
  }

  async function open() {
    openSheet('Set up OBS', '<p class="hint">Checking both OBS…</p>');
    const r = await sock.request({ type: 'obsSetup', op: 'inspect' }, 20000);
    if (!r.ok) { $('sheet-body').innerHTML = `<p class="hint">${esc(r.error || 'Could not check OBS')}</p>`; return; }
    report = r;
    render();
  }

  async function apply() {
    if (busy) return;
    busy = true;
    const choices = {};
    $('sheet-body').querySelectorAll('[data-choice]').forEach(s => { choices[s.dataset.choice] = s.value; });
    const btn = $('sheet-body').querySelector('[data-os-apply]');
    btn.disabled = true;
    btn.textContent = 'Setting up…';
    const r = await sock.request({ type: 'obsSetup', op: 'apply', choices }, 60000);
    busy = false;
    if (!r.ok) { toast(r.error || 'Set up failed', true); syncApply(); return; }
    $('sheet-body').innerHTML = `<ul class="health-list">${r.results.map(x => `<li class="${x.ok ? 'ok' : 'bad'} os-li">
        <span class="h-icon">${x.ok ? '✓' : '✕'}</span><div class="os-main"><b>${esc(x.label)}</b><small>${esc(x.message)}</small></div></li>`).join('')
        || '<li class="ok os-li"><span class="h-icon">✓</span><div class="os-main"><b>Nothing needed doing</b></div></li>'}</ul>
      ${r.restartMainObs ? '<p class="hint os-restart"><b>Close OBS and open start.bat</b> to finish sharing the camera with the Replay OBS (OBS only picks up what its Virtual Camera sends when it starts).</p>' : ''}
      ${r.restartReplayObs ? '<p class="hint os-restart"><b>Close the Replay OBS</b> (right-click its icon by the clock → Exit) <b>and open it again</b> to finish turning on the Replay Buffer, then press Check again.</p>' : ''}
      <div class="row os-actions"><button class="btn primary grow" data-os-again>Check again</button><button class="btn ghost" data-sheet-close>Close</button></div>`;
    toast(r.failed ? `${r.fixed} fixed, ${r.failed} couldn't be done` : `OBS set up (${r.fixed} fixed)`, !!r.failed);
    try { onDone(); } catch {}
  }

  $('obs-setup-open').addEventListener('click', open);
  $('obs-setup-fix').addEventListener('click', open);
  $('sheet-body').addEventListener('click', e => {
    if (e.target.closest('[data-os-apply]')) apply();
    if (e.target.closest('[data-os-again]')) open();
  });
  $('sheet-body').addEventListener('change', e => {
    if (!e.target.matches('[data-choice]')) return;
    if (e.target.dataset.choice === 'camera') markUsed();
    syncApply();
  });
  // The camera picked for the live scene can't also be the clean feed (a capture device opens in one OBS only).
  function markUsed() {
    const cam = $('sheet-body').querySelector('[data-choice="camera"]')?.value;
    const clean = $('sheet-body').querySelector('[data-choice="cleanCamera"]');
    if (!clean) return;
    // the live camera's device before any change: free again once another one is picked
    const mainWas = report?.items.find(i => i.id === 'main-camera')?.choices[0]?.value;
    for (const o of clean.options) {
      if (o.dataset.used === undefined) o.dataset.used = o.disabled ? '1' : '0';
      if (!o.dataset.label) o.dataset.label = o.textContent;
      const freed = mainWas && cam && cam !== mainWas && o.value === mainWas;
      const taken = (o.dataset.used === '1' && !freed) || (cam && o.value === cam);
      o.disabled = taken;
      const plain = o.dataset.label.replace(' (used by the main OBS)', '');
      o.textContent = !taken ? plain : o.dataset.used === '1' && !freed ? o.dataset.label : `${plain} (used for the live scene)`;
    }
    if (clean.selectedOptions[0]?.disabled) clean.value = [...clean.options].find(o => !o.disabled)?.value ?? '';
  }
  return { refreshBanner, close: closeSheet };
}
