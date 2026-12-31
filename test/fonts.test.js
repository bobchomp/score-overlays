import { test } from 'node:test';
import assert from 'node:assert/strict';
import { themeCss, DEFAULT_THEME } from '../server/config.js';

test('Norwester (one weight, capitals only): used at every weight, headings in capitals; Barlow keeps its weights', () => {
  const css = themeCss({ ...DEFAULT_THEME, fonts: { heading: 'Norwester', body: 'Barlow' } });
  assert.match(css, /font-family:"Norwester";src:url\("\/assets\/fonts\/Norwester\/400\.woff2"\) format\("woff2"\);font-weight:100 900;/);
  assert.match(css, /font-family:"Barlow";[^\n]*font-weight:700;/);
  assert.match(css, /--heading-case:uppercase;/);
  assert.match(themeCss({ ...DEFAULT_THEME, fonts: { heading: 'Oswald', body: 'Barlow' } }), /--heading-case:none;/);
});
