// Settings → General → Match & data: match reports, and the settings backup (export everything to one
// password-locked file, or import one from another device).
// Self-contained: dock.js calls initBackup() inside try/catch. The work happens on the server (server/backup.js).
import { esc } from '/shared/socket.js';

const $ = id => document.getElementById(id);

export function initBackup({ toast, openSheet, closeSheet, getPin }) {
  const api = (path, body) => fetch(`/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pin': getPin() }, body: JSON.stringify(body),
  }).then(r => r.json());

  // Downloads go through fetch so the PIN travels in a header, not in the address.
  async function download(path, init = {}) {
    const res = await fetch(`/api/${path}`, { ...init, headers: { ...init.headers, 'x-pin': getPin() } });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `Download failed (${res.status})`);
    }
    const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') || '')?.[1] || path;
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  $('export-json').onclick = () => download('export.json').catch(err => toast(err.message, true));
  $('export-csv').onclick = () => download('export.csv').catch(err => toast(err.message, true));

  // ---- export: choose a password, then download the locked file
  $('backup-export').onclick = () => {
    openSheet('Export settings', `<form id="bk-export-form">
      <p style="margin-top:0">The file has your teams and squads, badges, theme, options, the match and the remote access key.
        It's locked with a password: you'll need it to import the file on the other device.</p>
      <label class="field">Password (at least 6 characters)
        <input class="input" type="password" id="bk-pw1" autocomplete="new-password" minlength="6" required></label>
      <label class="field">Type it again
        <input class="input" type="password" id="bk-pw2" autocomplete="new-password" required></label>
      <p class="hint" id="bk-export-error" style="color:var(--ui-bad)"></p>
      <div class="row"><button type="button" class="btn grow" data-sheet-close>Cancel</button><button class="btn primary grow" id="bk-export-go">Export</button></div>
    </form>`);
    $('bk-pw1').focus();
    $('bk-export-form').onsubmit = async e => {
      e.preventDefault();
      const password = $('bk-pw1').value;
      if (password.length < 6) return ($('bk-export-error').textContent = 'Use at least 6 characters.');
      if (password !== $('bk-pw2').value) return ($('bk-export-error').textContent = "The two passwords don't match.");
      $('bk-export-go').disabled = true;
      try {
        await download('backup/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
        closeSheet();
        toast('Settings exported. Keep the password somewhere safe.');
      } catch (err) {
        $('bk-export-go').disabled = false;
        $('bk-export-error').textContent = err.message;
      }
    };
  };

  // ---- import: read the file, ask for its password if it's locked, show what's in it, then import
  $('backup-import').onclick = () => { $('backup-file').value = ''; $('backup-file').click(); };
  $('backup-file').onchange = async () => {
    const file = $('backup-file').files[0];
    if (!file) return;
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { return toast("That file isn't a Score Overlays settings file", true); }
    let password = '';
    let d = await api('backup/describe', { backup }).catch(() => ({ ok: false, error: 'Could not read the file' }));
    if (!d.ok && d.locked) {
      password = await askPassword();
      if (password === null) return;
      d = await api('backup/describe', { backup, password }).catch(() => ({ ok: false, error: 'Could not read the file' }));
      while (!d.ok && d.locked) {
        password = await askPassword(d.error);
        if (password === null) return;
        d = await api('backup/describe', { backup, password }).catch(() => ({ ok: false, error: 'Could not read the file' }));
      }
    }
    if (!d.ok) return toast(d.error, true);
    showImport(backup, password, d);
  };

  // ---- the automatic backups made before each update: pick one, then the same steps as importing a file
  $('backup-auto').onclick = async () => {
    const r = await api('backup/auto/list', {}).catch(() => ({ ok: false, error: 'Could not list the backups' }));
    if (!r.ok) return toast(r.error, true);
    const when = at => new Date(at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    openSheet('Backups from before updates', r.backups.length
      ? `<p style="margin-top:0">Your settings are saved on this PC just before each update (the last 5). If an update ever
          loses or spoils something, put it back from here.</p>
        <div class="backup-auto-list">${r.backups.map(b => `<button class="btn grow" data-auto-backup="${esc(b.name)}">
          <b>${esc(when(b.at))}</b> <span class="muted">${esc(b.reason)}</span></button>`).join('')}</div>
        <div class="row"><button class="btn grow" data-sheet-close>Close</button></div>`
      : `<p style="margin-top:0">None yet. Your settings are saved here just before each update that start.bat downloads.</p>
        <div class="row"><button class="btn grow" data-sheet-close>Close</button></div>`);
    document.querySelectorAll('[data-auto-backup]').forEach(btn => {
      btn.onclick = async () => {
        const g = await api('backup/auto/get', { name: btn.dataset.autoBackup }).catch(() => ({ ok: false, error: 'Could not read the backup' }));
        if (!g.ok) return toast(g.error, true);
        const d = await api('backup/describe', { backup: g.backup }).catch(() => ({ ok: false, error: 'Could not read the backup' }));
        if (!d.ok) return toast(d.error, true);
        showImport(g.backup, '', d, 'Restore settings');
      };
    });
  };

  function askPassword(error = '') {
    return new Promise(resolve => {
      let answered = false;
      openSheet('Import settings', `<form id="bk-pw-form">
        <label class="field">This file is locked. Password:
          <input class="input" type="password" id="bk-pw" autocomplete="current-password" required></label>
        ${error ? `<p class="hint" style="color:var(--ui-bad)">${esc(error)}</p>` : ''}
        <div class="row"><button type="button" class="btn grow" data-sheet-close>Cancel</button><button class="btn primary grow">Open</button></div>
      </form>`, () => { if (!answered) resolve(null); });
      $('bk-pw').focus();
      $('bk-pw-form').onsubmit = e => { e.preventDefault(); answered = true; const v = $('bk-pw').value; closeSheet(); resolve(v); };
    });
  }

  function showImport(backup, password, d, title = 'Import settings') {
    const when = d.exportedAt ? new Date(d.exportedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown date';
    openSheet(title, `
      <p style="margin-top:0">${title === 'Import settings' ? 'Exported' : 'Saved'} <b>${esc(when)}</b>. It has:</p>
      <ul class="backup-list">
        <li><b>${d.teams.length}</b> team${d.teams.length === 1 ? '' : 's'}${d.teams.length ? `: ${esc(d.teams.join(', '))}` : ''}</li>
        ${d.hasTheme ? '<li>Theme (colours, fonts, labels, timings, club badge)</li>' : ''}
        ${d.hasOptions ? '<li>Options (auto-show graphics, GOAL! sting)</li>' : ''}
        ${d.hasReplaySettings ? '<li>Replay settings and keyboard shortcuts (this device keeps its own OBS connection settings in .env)</li>' : ''}
        ${d.hasSound ? '<li>Sound tab settings (for sources with the same names in OBS here)</li>' : ''}
        ${d.match ? `<li>A match: <b>${esc(d.match)}</b></li>` : ''}
        ${d.remote ? `<li>Remote access: <b>${esc(d.remote)}</b></li>` : ''}
      </ul>
      <div class="sec-title">Teams already on this device</div>
      <label class="check"><input type="radio" name="bk-teams" value="merge" checked> <span><b>Add and update</b>: teams in the file are added, or replace the team with the same name. Other teams here are kept.</span></label>
      <label class="check"><input type="radio" name="bk-teams" value="replace"> <span><b>Replace all teams</b>: this device ends up with exactly the file's teams; any others are deleted.</span></label>
      ${d.match ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="bk-match" checked> <span><b>Load the match too</b> (${esc(d.match)}). It replaces the match on this device (Undo brings this device's match back).</span></label>` : ''}
      ${d.remote ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="bk-remote" checked> <span><b>Set up remote access on this PC</b> (${esc(d.remote)}). It starts straight away.
        Only run the score server on one PC at a time with it, or remote visitors may be sent to either PC.</span></label>` : ''}
      <p class="hint">${title === 'Import settings'
        ? "The theme, options and replay settings on this device are replaced by the file's. Once it's imported, you can delete the file."
        : 'The theme, options and replay settings go back to how they were then.'}</p>
      <div class="row"><button class="btn grow" data-sheet-close>Cancel</button><button class="btn primary grow" id="bk-go">${title === 'Import settings' ? 'Import' : 'Restore'}</button></div>`);
    $('bk-go').onclick = async () => {
      const teamsMode = document.querySelector('[name="bk-teams"]:checked')?.value || 'merge';
      const includeMatch = !!$('bk-match')?.checked;
      const includeRemote = !!$('bk-remote')?.checked;
      if (teamsMode === 'replace' && !confirm('Replace all teams? Teams on this device that aren\'t in the file will be deleted.')) return;
      $('bk-go').disabled = true;
      const r = await api('backup/import', { backup, password, teamsMode, includeMatch, includeRemote }).catch(() => ({ ok: false, error: 'Import failed' }));
      closeSheet();
      if (!r.ok) return toast(r.error, true);
      toast(`${title === 'Import settings' ? 'Imported' : 'Restored'} ${r.imported.join(', ')}`);
    };
  }
}
