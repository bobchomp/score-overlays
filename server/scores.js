// Other scores: today's games in chosen competitions, from the BBC Sport scores feed, for the full-screen
// scores board. The feed isn't a public API (it's what the BBC Sport website uses), so everything here is
// defensive: a failed or odd response keeps the last good scores and never affects the rest of the graphics.
import { EventEmitter } from 'node:events';

const FEED = 'https://web-cdn.api.bbci.co.uk/wc-poll-data/container/sport-data-scores-fixtures';
const COLLECTION = 'urn:bbc:sportsdata:football:tournament-collection:collated';

// Competitions shown, in this order. Matched on the feed's competition id, or its name as a fallback.
export const COMPETITIONS = [
  { id: 'premier-league', names: ['Premier League'] },
  { id: 'scottish-premiership', names: ['Scottish Premiership'] },
  { id: 'scottish-championship', names: ['Scottish Championship'] },
  { id: 'scottish-league-one', names: ['Scottish League One'] },
  { id: 'scottish-league-two', names: ['Scottish League Two'] },
  { id: 'scottish-cup', names: ['Scottish Cup'] },
  { id: 'scottish-league-cup', names: ['Scottish League Cup'] },
  { id: 'scottish-challenge-cup', names: ['Scottish Challenge Cup', 'SPFL Trust Trophy'] },
];

export const GAMES_PER_PAGE = 6;
const LIVE_EVERY_MS = 60_000;      // while the board is on screen
const IDLE_EVERY_MS = 10 * 60_000; // otherwise, so the dock can say what's there

/** YYYY-MM-DD for today on this PC (the streaming PC's own date). */
export function localDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function feedUrl(date) {
  const q = new URLSearchParams({ selectedStartDate: date, selectedEndDate: date, todayDate: date, urn: COLLECTION });
  return `${FEED}?${q}`;
}

function scorers(side) {
  const out = [];
  for (const a of side?.actions || []) {
    if (a.actionType !== 'goal') continue;
    const times = (a.actions || []).map(x => {
      const t = x.timeLabel?.value || '';
      return x.type === 'Own Goal' ? `${t} og` : /pen/i.test(x.type || '') ? `${t} pen` : t;
    }).filter(Boolean);
    out.push(`${a.playerName}${times.length ? ` ${times.join(', ')}` : ''}`);
  }
  return out;
}

function status(e) {
  const s = e.status;
  const label = e.periodLabel?.value || e.statusComment?.value || '';
  if (s === 'MidEvent') return { state: 'live', label: label || 'LIVE' };
  if (s === 'PostEvent') return { state: 'done', label: label || 'FT' };
  if (s === 'PreEvent') return { state: 'pre', label: e.time?.displayTimeUK || e.date?.time || label || '' };
  if (/postpon/i.test(s) || /postpon/i.test(label)) return { state: 'off', label: 'P-P' };
  if (/abandon/i.test(s) || /abandon/i.test(label)) return { state: 'off', label: 'A-A' };
  if (/cancel/i.test(s)) return { state: 'off', label: 'Off' };
  return { state: 'done', label: label || s || '' };
}

/** "45'+2" → 45.02 (for putting goals in order). */
export function minuteKey(label) {
  const m = /(\d+)'?\s*(?:\+\s*(\d+))?/.exec(String(label || ''));
  return m ? Number(m[1]) + Number(m[2] || 0) / 100 : 999;
}

/**
 * A game's goals in the order they went in, with the score after each (for the "Goals elsewhere" lower third).
 * The feed lists an own goal under the team it counts for, so each goal adds one to the side it's listed under.
 */
export function goalsOf(e) {
  const list = [];
  for (const side of ['home', 'away']) {
    for (const a of e?.[side]?.actions || []) {
      if (a.actionType !== 'goal') continue;
      for (const x of a.actions || []) {
        const time = x.timeLabel?.value || '';
        list.push({ side, player: a.playerName || '', time, og: x.type === 'Own Goal', pen: /pen/i.test(x.type || ''), key: minuteKey(time) });
      }
    }
  }
  list.sort((a, b) => a.key - b.key);
  const score = { home: 0, away: 0 };
  return list.map(({ key, ...g }) => {
    score[g.side]++;
    return { id: `${g.side}|${g.player}|${g.time}`, ...g, after: { ...score } };
  });
}

function team(side) {
  return {
    full: side?.fullName || side?.shortName || '',
    short: side?.shortName || side?.fullName || '',
    score: side?.score ?? '',
    scorers: scorers(side),
  };
}

/** The feed → our competitions, each with its games, in the chosen order. Competitions with no games are left out. */
export function parseFeed(data) {
  const groups = Array.isArray(data?.eventGroups) ? data.eventGroups : [];
  const found = new Map();
  for (const g of groups) {
    const events = (g.secondaryGroups || []).flatMap(s => s.events || []);
    if (!events.length) continue;
    const urnId = String(events[0]?.tournament?.urn || '').split(':').pop();
    const comp = COMPETITIONS.find(c => c.id === urnId) || COMPETITIONS.find(c => c.names.includes(g.displayLabel));
    if (!comp) continue;
    const entry = found.get(comp.id) || { name: g.displayLabel || events[0]?.tournament?.name || comp.id, list: [] };
    for (const e of events) {
      entry.list.push({ id: e.id, home: team(e.home), away: team(e.away), goals: goalsOf(e), kickoff: e.startDateTime || e.date?.iso || '', ...status(e) });
    }
    found.set(comp.id, entry);
  }
  return COMPETITIONS.filter(c => found.has(c.id)).map(c => {
    const { name, list } = found.get(c.id);
    list.sort((a, b) => String(a.kickoff).localeCompare(String(b.kickoff)));
    return { id: c.id, name, games: list };
  });
}

/** One competition per page; a big one continues over several pages. */
export function paginate(competitions, perPage = GAMES_PER_PAGE) {
  const pages = [];
  for (const c of competitions) {
    const n = Math.ceil(c.games.length / perPage);
    for (let i = 0; i < n; i++) {
      pages.push({ id: c.id, comp: c.name, part: n > 1 ? `${i + 1}/${n}` : '', games: c.games.slice(i * perPage, (i + 1) * perPage) });
    }
  }
  return pages;
}

export class Scores extends EventEmitter {
  constructor({ fetchImpl = globalThis.fetch, isOnScreen = () => false } = {}) {
    super();
    this.fetchImpl = fetchImpl;
    this.isOnScreen = isOnScreen;
    // competitions: every game by competition (the dock's "Goals elsewhere"); pages: the same, split for the board
    this.status = { date: localDate(), competitions: [], pages: [], updatedAt: null, error: null, loading: false };
    this.timer = null;
  }

  start() { this.refresh(); }
  stop() { clearTimeout(this.timer); this.timer = null; }

  schedule() {
    clearTimeout(this.timer);
    // Every minute while the board is up or a game is being played (so "Goals elsewhere" keeps up)
    const live = this.status.competitions.some(c => c.games.some(g => g.state === 'live'));
    this.timer = setTimeout(() => this.refresh(), this.isOnScreen() || live ? LIVE_EVERY_MS : IDLE_EVERY_MS);
    this.timer.unref?.();
  }

  /** The board went on screen: get fresh scores now, then every minute while it's up. */
  wake() { if (!this.status.loading) this.refresh(); }

  async refresh() {
    const date = localDate();
    this.status.loading = true;
    try {
      const res = await this.fetchImpl(feedUrl(date), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`the scores service answered ${res.status}`);
      const competitions = parseFeed(await res.json());
      this.status = { date, competitions, pages: paginate(competitions), updatedAt: Date.now(), error: null, loading: false };
    } catch (err) {
      // Keep the last good scores (if they're for today), and say what went wrong.
      const same = this.status.date === date;
      const keep = same ? this.status.pages : [];
      this.status = { ...this.status, date, pages: keep, competitions: same ? this.status.competitions : [], error: err.name === 'TimeoutError' ? 'the scores service did not answer' : err.message, loading: false };
      console.warn(`[scores] Could not get scores: ${this.status.error}${keep.length ? ' (showing the last ones)' : ''}`);
    }
    this.emit('change', this.status);
    this.schedule();
  }
}
