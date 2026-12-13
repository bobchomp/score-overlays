// League tables from the BBC Sport table feed, for the full-screen league table board. Like the scores feed,
// it isn't a public API, so everything is defensive: a failed or odd answer keeps the last good table.
import { EventEmitter } from 'node:events';
import { TABLE_LEAGUES } from '../public/shared/tables.js';

const FEED = 'https://web-cdn.api.bbci.co.uk/wc-poll-data/container/football-table';
const LIVE_EVERY_MS = 60_000;      // while the table is on screen
const IDLE_EVERY_MS = 30 * 60_000; // otherwise, so the dock can say what's there

export const tableUrl = id => `${FEED}?${new URLSearchParams({ tournamentOrTeamUrn: `urn:bbc:sportsdata:football:tournament:${id}` })}`;

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** One league's feed → { name, groups: [{ name, rows }] }. Each row: pos, prev, name, short, p, w, d, l, gd, pts. */
export function parseTable(data, fallbackName = '') {
  const t = (data?.tournaments || [])[0];
  if (!t) throw new Error('no table in the answer');
  const groups = [];
  for (const stage of t.stages || []) {
    for (const round of stage.rounds || []) {
      const rows = (round.participants || []).map(p => ({
        pos: num(p.rank), prev: num(p.rankPrevious) || num(p.rank),
        name: p.name || p.shortName || '', short: p.shortName || p.name || '',
        p: num(p.matchesPlayed), w: num(p.wins), d: num(p.draws), l: num(p.losses), gd: num(p.goalDifference), pts: num(p.points),
      })).sort((a, b) => a.pos - b.pos);
      if (rows.length) groups.push({ name: round.name || stage.name || '', rows });
    }
  }
  if (!groups.length) throw new Error('the table was empty');
  // Before the Premiership splits there is one group, named "1st Phase" or "Regular Season": no need to show that.
  if (groups.length === 1) groups[0].name = '';
  return { name: fallbackName || t.name || '', groups };
}

export class Tables extends EventEmitter {
  constructor({ fetchImpl = globalThis.fetch, isOnScreen = () => false } = {}) {
    super();
    this.fetchImpl = fetchImpl;
    this.isOnScreen = isOnScreen;
    this.status = { leagues: {}, updatedAt: null, error: null, loading: false };
    this.timer = null;
  }

  start() { this.refresh(); }
  stop() { clearTimeout(this.timer); this.timer = null; }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), this.isOnScreen() ? LIVE_EVERY_MS : IDLE_EVERY_MS);
    this.timer.unref?.();
  }

  /** The table went on screen: get it fresh now, then every minute while it's up. */
  wake() { if (!this.status.loading) this.refresh(); }

  async refresh() {
    this.status.loading = true;
    const leagues = { ...this.status.leagues };
    const errors = [];
    await Promise.all(TABLE_LEAGUES.map(async lg => {
      try {
        const res = await this.fetchImpl(tableUrl(lg.id), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`the table service answered ${res.status}`);
        leagues[lg.id] = { ...parseTable(await res.json(), lg.name), updatedAt: Date.now() };
      } catch (err) {
        errors.push(`${lg.name}: ${err.name === 'TimeoutError' ? 'the table service did not answer' : err.message}`);
      }
    }));
    // A league that failed keeps its last good table.
    const error = errors.length === TABLE_LEAGUES.length ? errors[0].replace(/^[^:]*: /, '') : errors.length ? errors.join('; ') : null;
    if (error) console.warn(`[tables] Could not get every table: ${error}`);
    this.status = { leagues, updatedAt: errors.length < TABLE_LEAGUES.length ? Date.now() : this.status.updatedAt, error, loading: false };
    this.emit('change', this.status);
    this.schedule();
  }
}
