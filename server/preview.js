// Sample graphics for the Theme tab's live preview: the real match's teams (or the two demo teams when no match is
// set up yet) with a goal, the half-time board or a lineup on screen. Built on a copy of the state with the same
// actions the dock uses, so the preview looks exactly like the real thing. Nothing here touches the real match.
import crypto from 'node:crypto';
import { actions } from './actions.js';
import { defaultState } from './store.js';
import { listTeams } from './config.js';

export const PREVIEW_SCENES = ['goal', 'ht', 'lineup', 'swipe'];
const MIN = 60 * 1000;

const ready = side => side?.name && side.lineup?.starting?.length >= 11;

export function sampleState({ state, theme, scene = 'goal', now = Date.now() }) {
  const s = structuredClone(state);
  const ctx = { now, theme, uid: () => crypto.randomBytes(5).toString('hex'), meta: { source: 'preview' } };
  const run = (type, payload = {}) => actions[type].run(s, payload, ctx);

  if (!ready(s.teams.home) || !ready(s.teams.away)) {
    const teams = listTeams().filter(t => t.squad?.length >= 11);
    if (teams.length >= 2) {
      const home = teams.find(t => t.id === 'riverside') || teams[0];
      const away = teams.find(t => t.id === 'hillcrest' && t !== home) || teams.find(t => t !== home);
      const lineup = t => ({ starting: t.squad.slice(0, 11).map(p => p.id), subs: t.squad.slice(11).map(p => p.id), captain: t.squad[5]?.id });
      run('match.setup', { newMatch: true, home: { teamId: home.id, lineup: lineup(home) }, away: { teamId: away.id, lineup: lineup(away) } });
    }
  }
  // a clean slate: no events, nothing on screen but the scorebug
  const d = defaultState();
  s.events = []; s.shootout = d.shootout; s.graphics = d.graphics;
  s.clock = { ...d.clock, period: '1H', accumulatedMs: 23 * MIN + 14000 };
  s.settings = { ...s.settings, sting: false };

  const scorer = (side, n = 0) => {
    const xi = s.teams[side].lineup.starting;
    const fwd = xi.map(id => s.teams[side].squad.find(p => p.id === id)).filter(p => p && p.position === 'FWD');
    return (fwd[n] || fwd[0])?.id || xi[xi.length - 1];
  };
  if (s.teams.home.lineup.starting.length) {
    try {
      run('goal.add', { team: 'home', playerId: scorer('home'), minute: 23, show: true });
    } catch { /* a goal needs players: the preview just shows the scorebug */ }
  }
  s.clock.running = false;
  const lt = s.graphics.lowerThird;
  if (scene === 'goal') { lt.hideAt = 0; lt.sting = false; lt.stingOnly = false; }
  else lt.visible = false;
  if (scene === 'ht') { s.clock.period = 'HT'; s.clock.accumulatedMs = 0; run('board.show', { kind: 'HT' }); }
  if (scene === 'lineup' && s.teams.home.lineup.starting.length) run('lineup.show', { team: 'home' });
  return s;
}
