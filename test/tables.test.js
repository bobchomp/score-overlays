// League table board: the BBC Sport table feed → tables → pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseTable, Tables, tableUrl } from '../server/tables.js';
import { tablePages, tickedLeagues, rowIsTeam, TABLE_LEAGUES } from '../public/shared/tables.js';
import { Store } from '../server/store.js';

// Real feed answers from 13 Dec 2026 (League One, Premier League, Premiership), trimmed.
const feeds = JSON.parse(fs.readFileSync(new URL('./fixtures/bbc-tables.json', import.meta.url), 'utf8'));

test('a table: positions, movement and numbers', () => {
  const t = parseTable(feeds['scottish-league-one'], 'Scottish League One');
  assert.equal(t.name, 'Scottish League One');
  assert.equal(t.groups.length, 1);
  assert.equal(t.groups[0].name, '', 'a single group needs no name');
  const rows = t.groups[0].rows;
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.map(r => r.pos), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(rows[0], { pos: 1, prev: 1, name: 'Ross County', short: 'Ross County', p: 18, w: 16, d: 2, l: 0, gd: 49, pts: 50 });
  assert.throws(() => parseTable({}), /no table/);
});

test('pages: a short table is one page, the Premier League scrolls 1-10 then 11-20, leagues in turn', () => {
  const leagues = Object.fromEntries(Object.entries(feeds).map(([id, d]) => [id, parseTable(d)]));
  const pages = tablePages(leagues, ['scottish-league-one', 'premier-league', 'scottish-premiership']);
  assert.deepEqual(pages.map(p => [p.id, p.start, p.shown]), [
    ['premier-league', 0, 10], ['premier-league', 10, 10], ['scottish-premiership', 0, 12], ['scottish-league-one', 0, 10],
  ]);
  assert.equal(pages[1].rows[pages[1].start].pos, 11);
  // After the split the Premiership has two groups: a page each, named.
  const split = { name: 'Scottish Premiership', groups: [{ name: 'Championship Group', rows: leagues['scottish-premiership'].groups[0].rows.slice(0, 6) }, { name: 'Relegation Group', rows: leagues['scottish-premiership'].groups[0].rows.slice(6) }] };
  assert.deepEqual(tablePages({ 'scottish-premiership': split }, ['scottish-premiership']).map(p => p.name), ['Scottish Premiership · Championship Group', 'Scottish Premiership · Relegation Group']);
});

test('which leagues and which rows: the ticked ones (else the match league), and our two teams', () => {
  assert.deepEqual(tickedLeagues({ leagues: ['premier-league'] }, 'Scottish League One'), ['premier-league']);
  assert.deepEqual(tickedLeagues({ leagues: [] }, 'Scottish League One'), ['scottish-league-one']);
  assert.deepEqual(tickedLeagues({ leagues: [] }, 'League One'), ['scottish-league-one']);
  assert.deepEqual(tickedLeagues({ leagues: [] }, 'County Cup'), []);
  const row = { name: 'Queen of the South', short: "Queen of Sth" };
  assert.ok(rowIsTeam(row, { name: 'Queen of the South FC', short: 'QOS' }));
  assert.ok(!rowIsTeam(row, { name: 'Queen\'s Park', short: 'QP' }));
  assert.ok(rowIsTeam({ name: 'Ross County', short: 'Ross County' }, { name: 'Ross County', short: 'ROSS' }));
});

test('a league that fails keeps its last table; the board shows and hides like the others', async () => {
  let fail = false;
  const fetchImpl = async url => {
    if (fail) throw new Error('offline');
    const id = TABLE_LEAGUES.find(l => url === tableUrl(l.id))?.id;
    return { ok: true, json: async () => feeds[id] || feeds['scottish-league-one'] };
  };
  const tables = new Tables({ fetchImpl });
  await tables.refresh(); tables.stop();
  assert.equal(tables.status.error, null);
  assert.equal(tables.status.leagues['premier-league'].groups[0].rows.length, 20);
  fail = true;
  await tables.refresh(); tables.stop();
  assert.equal(tables.status.error, 'offline');
  assert.equal(tables.status.leagues['premier-league'].groups[0].rows.length, 20, 'kept');

  const store = new Store({ persist: false, getTheme: () => ({}) });
  store.dispatch('lineup.show', { team: 'home' });
  store.dispatch('table.set', { leagues: ['scottish-league-one', 'nonsense', 'premier-league'] });
  assert.deepEqual(store.state.graphics.table.leagues, ['premier-league', 'scottish-league-one'], 'known leagues, in order');
  store.dispatch('table.show', {});
  assert.ok(store.state.graphics.table.visible);
  assert.ok(!store.state.graphics.lineup.visible, 'it replaces the lineup');
  store.dispatch('scores.show', {});
  assert.ok(!store.state.graphics.table.visible, 'the scores board replaces it');
  store.dispatch('table.show', {});
  store.dispatch('graphics.hideAll');
  assert.ok(!store.state.graphics.table.visible);
});

test('the league table shown with the leagues picked in the pop-up (remembered for next time)', () => {
  const store = new Store({ persist: false, getTheme: () => ({}) });
  store.dispatch('table.show', { visible: true, leagues: ['scottish-league-two', 'premier-league', 'nonsense'], auto: false });
  const tb = store.state.graphics.table;
  assert.ok(tb.visible);
  assert.deepEqual(tb.leagues, ['premier-league', 'scottish-league-two'], 'known leagues, in the usual order');
  assert.equal(tb.auto, false);
  store.dispatch('table.show', { visible: false });
  assert.ok(!store.state.graphics.table.visible);
  assert.deepEqual(store.state.graphics.table.leagues, ['premier-league', 'scottish-league-two'], 'ticked again next time');
});

test('the league table is not shown empty (no league picked)', () => {
  const store = new Store({ persist: false, getTheme: () => ({}) });
  store.state.match.competition = 'County Cup'; // not a league in the list
  const r = store.dispatch('table.show', { visible: true, leagues: [] });
  assert.equal(r.ok, false);
  assert.match(r.error, /Pick a league/);
  assert.ok(!store.state.graphics.table.visible);
});
