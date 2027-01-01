// Clear names for replay clips, made from the match: "23' Goal - Ross County - Dan Kerr (1-0)". They start with the
// minute, so a match folder reads in match order (Windows sorts 9' before 23'). The same facts make the caption the
// overlay shows while a clip plays in the reel ("GOAL · 23' · Dan Kerr").
import { findPlayer, otherSide } from '../public/shared/match.js';

/** What kind of clip it is, as chosen in Settings → Replays → Reel. */
export function clipType(c) {
  if (c.disallowed) return 'Disallowed goal';
  return c.tag || 'No tag';
}

const minuteText = m => (m ? `${m}'` : '');

/** The facts of a clip's event (or mark), or null if it isn't in this match (e.g. a clip from another match). */
export function clipFacts(clip, state) {
  const ev = clip.eventId ? state.events.find(e => e.id === clip.eventId) : null;
  if (clip.eventId && !ev) return clip.facts || null; // taken off (disallowed) or from another match: as last named
  if (!ev) {
    const team = clip.side ? state.teams[clip.side]?.name || '' : '';
    return { type: clip.tag, minute: clip.minute || '', team, time: clip.time || '' };
  }
  const team = state.teams[ev.team]?.name || '';
  const name = (side, id) => findPlayer(state.teams[side], id)?.name || '';
  if (ev.type === 'goal') {
    // the score just after this goal
    const s = { home: 0, away: 0 };
    for (const e of state.events) { if (e.type === 'goal') s[e.team]++; if (e.id === ev.id) break; }
    const scorer = ev.playerId ? name(ev.ownGoal ? otherSide(ev.team) : ev.team, ev.playerId) : '';
    return { type: 'Goal', minute: ev.minute, team, player: scorer, extra: ev.ownGoal ? 'og' : ev.penalty ? 'pen' : '', score: `${s.home}-${s.away}` };
  }
  if (ev.type === 'card') {
    return { type: ev.card === 'red' ? 'Red card' : 'Yellow card', minute: ev.minute, team, player: name(ev.team, ev.playerId), extra: ev.secondYellow ? 'second yellow' : '' };
  }
  if (ev.type === 'sub') return { type: 'Substitution', minute: ev.minute, team, on: name(ev.team, ev.onId), off: name(ev.team, ev.offId) };
  return null;
}

/** The clip's file name (without extension) and caption from its facts. */
export function clipName(clip, f, labels = {}) {
  if (!f) return null;
  const type = clip.disallowed ? 'Disallowed goal' : f.type || '';
  const m = minuteText(f.minute);
  const start = m || f.time || '';
  const player = f.player ? `${f.player}${f.extra ? ` (${f.extra})` : ''}` : '';
  let label;
  if (f.type === 'Substitution') label = [`${start} ${type}`.trim(), f.team, [f.on && `${f.on} on`, f.off && `${f.off} off`].filter(Boolean).join(', ')];
  else label = [`${start} ${type}`.trim(), f.team, player];
  label = label.filter(Boolean).join(' - ');
  if (f.type === 'Goal' && !clip.disallowed && f.score) label += ` (${f.score})`;
  const word = {
    Goal: labels.goal || 'GOAL', 'Yellow card': labels.yellowCard || 'YELLOW CARD', 'Red card': f.extra === 'second yellow' ? labels.secondYellow || 'SECOND YELLOW' : labels.redCard || 'RED CARD',
    Substitution: labels.substitution || 'SUBSTITUTION',
  }[f.type] || type.toUpperCase();
  const who = f.type === 'Substitution' ? (f.on ? `${f.on} on` : '') : f.player || f.team || '';
  const caption = [clip.disallowed ? 'DISALLOWED GOAL' : word.replace(/!$/, ''), m, who].filter(Boolean).join(' · ');
  return { label: label.slice(0, 80), caption, facts: f };
}
