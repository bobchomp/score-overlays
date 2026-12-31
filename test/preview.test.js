import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleState } from '../server/preview.js';
import { defaultState } from '../server/store.js';
import { loadTheme } from '../server/config.js';

test('the Theme preview builds sample graphics on a copy, never the real match', () => {
  const real = defaultState(); // no match set up: the demo teams stand in
  const before = JSON.stringify(real);
  const theme = loadTheme();
  const goal = sampleState({ state: real, theme, scene: 'goal' });
  assert.ok(goal.teams.home.name && goal.teams.away.name);
  assert.equal(goal.events.filter(e => e.type === 'goal').length, 1);
  assert.equal(goal.graphics.lowerThird.visible, true);
  assert.equal(goal.graphics.lowerThird.hideAt, 0, 'stays up while you look at it');
  assert.equal(sampleState({ state: real, theme, scene: 'ht' }).graphics.board.visible, true);
  assert.equal(sampleState({ state: real, theme, scene: 'lineup' }).graphics.lineup.visible, true);
  assert.equal(JSON.stringify(real), before, 'the real state is untouched');
});
