// Settings → General → Backup: export everything to one file, or import one from another device.
// Self-contained: dock.js calls initBackup() inside try/catch. The work happens on the server (server/backup.js).
import { esc } from '/shared/socket.js';

const $ = id => document.getElementById(id);

export function initBackup({ toast, openSheet, closeSheet, getPin }) {
  // Downloads can't send headers, so the export link carries the PIN (like the CSV/JSON exports).
  const setLink = () => { $('backup-export').href = `/api/backup.json?pin=${encodeURIComponent(getPin())}`; };
  setLink();
  $('backup-export').addEventListener('click', setLink);

  const api = (path, body) => fetch(`/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify(body),
  }).then(r => r.json());

  $('backup-import').onclick = () => { $('backup-file').value = ''; $('backup-file').click(); };
  $('backup-file').onchange = async () => {
    const file = $('backup-file').files[0];
    if (!file) return;
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { return toast("That file isn't a Score Overlays settings file", true); }
    const d = await api('backup/describe', { backup }).catch(() => ({ ok: false, error: 'Could not read the file' }));
    if (!d.ok) return toast(d.error, true);
    const when = d.exportedAt ? new Date(d.exportedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown date';
    openSheet('Import settings', `
      <p style="margin-top:0">Exported <b>${esc(when)}</b>. It has:</p>
      <ul class="backup-list">
        <li><b>${d.teams.length}</b> team${d.teams.length === 1 ? '' : 's'}${d.teams.length ? `: ${esc(d.teams.join(', '))}` : ''}</li>
        ${d.hasTheme ? '<li>Theme (colours, fonts, labels, timings, club badge)</li>' : ''}
        ${d.hasOptions ? '<li>Options (auto-show graphics, GOAL! sting)</li>' : ''}
        ${d.hasReplaySettings ? '<li>Replay settings (this device keeps its own OBS connection settings in .env)</li>' : ''}
        ${d.match ? `<li>A match: <b>${esc(d.match)}</b></li>` : ''}
        ${d.remote ? `<li>Remote access: <b>${esc(d.remote)}</b></li>` : ''}
      </ul>
      <div class="sec-title">Teams already on this device</div>
      <label class="check"><input type="radio" name="bk-teams" value="merge" checked> <span><b>Add and update</b>: teams in the file are added, or replace the team with the same name. Other teams here are kept.</span></label>
      <label class="check"><input type="radio" name="bk-teams" value="replace"> <span><b>Replace all teams</b>: this device ends up with exactly the file's teams; any others are deleted.</span></label>
      ${d.match ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="bk-match" checked> <span><b>Load the match too</b> (${esc(d.match)}). It replaces the match on this device (Undo brings this device's match back).</span></label>` : ''}
      ${d.remote ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="bk-remote" checked> <span><b>Set up remote access on this PC</b> (${esc(d.remote)}). It starts straight away.
        Only run the score server on one PC at a time with it, or remote visitors may be sent to either PC.</span></label>` : ''}
      <p class="hint">The theme, options and replay settings on this device are replaced by the file's.</p>
      <div class="row"><button class="btn grow" data-sheet-close>Cancel</button><button class="btn primary grow" id="bk-go">Import</button></div>`);
    $('bk-go').onclick = async () => {
      const teamsMode = document.querySelector('[name="bk-teams"]:checked')?.value || 'merge';
      const includeMatch = !!$('bk-match')?.checked;
      const includeRemote = !!$('bk-remote')?.checked;
      if (teamsMode === 'replace' && !confirm('Replace all teams? Teams on this device that aren\'t in the file will be deleted.')) return;
      $('bk-go').disabled = true;
      const r = await api('backup/import', { backup, teamsMode, includeMatch, includeRemote }).catch(() => ({ ok: false, error: 'Import failed' }));
      closeSheet();
      if (!r.ok) return toast(r.error, true);
      toast(`Imported ${r.imported.join(', ')}`);
    };
  };
}
