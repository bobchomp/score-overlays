// Other scores board: the BBC Sport feed → competitions → pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseFeed, paginate, Scores, feedUrl, localDate, goalsOf, minuteKey } from '../server/scores.js';
import { Store } from '../server/store.js';
import { currentScoresPage } from '../server/actions.js';

// Real feed data for 12-13 Dec 2026, trimmed to a few competitions (it includes the English Championship, which
// isn't one of ours and must be left out).
const feed = JSON.parse(fs.readFileSync(new URL('./fixtures/bbc-scores.json', import.meta.url), 'utf8'));

test('only the chosen competitions, in the chosen order, with their games', () => {
  const comps = parseFeed(feed);
  assert.deepEqual(comps.map(c => c.id), ['premier-league', 'scottish-premiership', 'scottish-championship', 'scottish-league-one', 'scottish-league-two', 'scottish-league-cup']);
  const l1 = comps.find(c => c.id === 'scottish-league-one');
  const alloa = l1.games.find(g => g.home.full === 'Alloa Athletic');
  assert.deepEqual([alloa.home.score, alloa.away.score, alloa.away.full, alloa.state, alloa.label], ['2', '4', 'Ross County', 'done', 'FT']);
  assert.ok(alloa.home.scorers.includes("L. Rankin 16'"));
  const prem = comps.find(c => c.id === 'scottish-premiership');
  const og = prem.games.flatMap(g => [...g.home.scorers, ...g.away.scorers]).find(s => s.includes(' og'));
  assert.equal(og, "M. Forbes 42' og", 'own goals are marked');
  assert.equal(parseFeed({}).length, 0, 'an odd answer gives nothing, not an error');
});

test('statuses: live with the minute, half-time, not started (kick-off time), postponed', () => {
  const ev = (status, period, time) => ({ eventGroups: [{ displayLabel: 'Scottish League Two', secondaryGroups: [{ events: [{
    id: 'x', status, periodLabel: { value: period }, time: { displayTimeUK: time }, tournament: { urn: 'urn:bbc:sportsdata:football:tournament:scottish-league-two' },
    home: { fullName: 'A', shortName: 'A', score: '1', actions: [] }, away: { fullName: 'B', shortName: 'B', score: '0', actions: [] } }] }] }] });
  const one = (...a) => parseFeed(ev(...a))[0].games[0];
  assert.deepEqual([one('MidEvent', "67'").state, one('MidEvent', "67'").label], ['live', "67'"]);
  assert.equal(one('MidEvent', 'HT').label, 'HT');
  assert.deepEqual([one('PreEvent', '', '15:00').state, one('PreEvent', '', '15:00').label], ['pre', '15:00']);
  assert.deepEqual([one('Postponed', 'Match Postponed').state, one('Postponed', 'Match Postponed').label], ['off', 'P-P']);
});

test('one competition per page; a big one continues on the next page', () => {
  const pages = paginate(parseFeed(feed), 6);
  const pl = pages.filter(p => p.comp === 'Premier League');
  assert.equal(pl.length, 2, '9 Premier League games over two days → 6 + 3');
  assert.deepEqual(pl.map(p => [p.part, p.games.length]), [['1/2', 6], ['2/2', 3]]);
  assert.ok(pages.every(p => p.games.length <= 6));
});

test('the feed address is for today, and a failed fetch keeps the last scores', async () => {
  assert.match(feedUrl('2026-12-13'), /selectedStartDate=2026-12-13&selectedEndDate=2026-12-13&todayDate=2026-12-13/);
  let fail = false;
  const s = new Scores({ fetchImpl: async () => (fail ? { ok: false, status: 503 } : { ok: true, json: async () => feed }) });
  s.schedule = () => {};
  await s.refresh();
  assert.ok(s.status.pages.length > 0 && !s.status.error);
  assert.equal(s.status.date, localDate());
  fail = true;
  await s.refresh();
  assert.match(s.status.error, /503/);
  assert.ok(s.status.pages.length > 0, 'still showing the last good scores');
});

test('board actions: showing it closes other full-screen graphics; pages turn by themselves and with Next', () => {
  const s = new Store({ persist: false, getTheme: () => ({}) });
  s.dispatch('board.show', { kind: 'HT' });
  s.dispatch('scores.show', { visible: true });
  assert.equal(s.state.graphics.board.visible, false);
  const sc = s.state.graphics.scores;
  assert.equal(sc.visible, true);
  assert.equal(currentScoresPage(sc, sc.pageSetAt + 25_000), 2, '10 s a page');
  const before = currentScoresPage(s.state.graphics.scores, Date.now());
  s.dispatch('scores.next');
  assert.equal(s.state.graphics.scores.page, before + 1, 'Next goes on one page from where it is');
  s.dispatch('scores.set', { auto: false });
  const p = s.state.graphics.scores.page;
  assert.equal(currentScoresPage(s.state.graphics.scores, Date.now() + 60_000), p, 'manual: stays put');
  s.dispatch('lineup.show', { team: 'home' });
  assert.equal(s.state.graphics.scores.visible, false, 'another full-screen graphic replaces it');
  clearTimeout(s.timer);
});

test("goals elsewhere: each game's goals in order, with the score after each (own goals count for the side they're listed under)", () => {
  const games = parseFeed(feed).flatMap(c => c.games);
  const city = games.find(g => g.home.short === 'Man City');
  assert.deepEqual(city.goals.map(x => `${x.player} ${x.time} ${x.after.home}-${x.after.away}${x.og ? ' og' : ''}`), [
    "L. Colwill 20' 0-1", "E. Haaland 52' 1-1", "I. Ndiaye 62' 2-1", "M. Rogers 74' 2-2", "C. Palmer 78' 2-3", "L. Colwill 84' 3-3 og",
  ]);
  for (const g of games.filter(x => x.state !== 'pre' && x.state !== 'off')) {
    const last = g.goals.at(-1)?.after || { home: 0, away: 0 };
    assert.deepEqual([String(last.home), String(last.away)], [String(g.home.score), String(g.away.score)], `${g.home.short} v ${g.away.short}`);
  }
  assert.ok(minuteKey("45'+4") > minuteKey("45'") && minuteKey("45'+4") < minuteKey("46'"), 'added time sorts inside its half');
  assert.equal(goalsOf({}).length, 0);
});

test('goals elsewhere: shown as a lower third, kept as it was when it went on', () => {
  const store = new Store({ persist: false, getTheme: () => ({ timings: { lowerThirdSec: 6 } }) });
  const game = { gameId: 'g1', comp: 'Scottish League One', status: "67'", live: true,
    home: { name: 'Alloa Athletic', short: 'Alloa', score: 2, scorers: ["Smith 12'", "Brown 40'"] }, away: { name: 'Kelty Hearts', short: 'Kelty', score: 1, scorers: ["Reilly 55'"] } };
  store.dispatch('scores.show', { visible: true });
  let r = store.dispatch('lowerThird.elsewhere', { ...game, kind: 'goal', goal: { id: "away|Reilly|55'", side: 'away', player: 'Reilly', time: "55'", after: { home: 2, away: 1 } } });
  assert.ok(r.ok, r.error);
  const lt = store.state.graphics.lowerThird;
  assert.equal(lt.visible, true);
  assert.equal(lt.kind, 'elsewhere');
  assert.equal(lt.elsewhere.goal.player, 'Reilly');
  assert.deepEqual(lt.elsewhere.goal.after, { home: 2, away: 1 });
  assert.ok(lt.hideAt > 0, 'hides by itself like the other lower thirds');
  assert.equal(store.state.graphics.scores.visible, false, 'the full-screen scores board makes way');
  r = store.dispatch('lowerThird.elsewhere', { ...game, kind: 'score' });
  assert.ok(r.ok);
  assert.equal(store.state.graphics.lowerThird.elsewhere.kind, 'score');
  assert.equal(store.state.graphics.lowerThird.elsewhere.home.scorers.length, 2);
  assert.equal(store.dispatch('lowerThird.elsewhere', { kind: 'goal', ...game, goal: {} }).ok, false, 'a goal needs its side');
  assert.equal(store.dispatch('lowerThird.elsewhere', { kind: 'score' }).ok, false, 'a game is needed');
});
