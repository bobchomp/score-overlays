import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlinePage, serviceWorker } from '../server/offline.js';

test('the offline page on localhost is the Cloudflare Worker\'s own page', () => {
  const page = offlinePage();
  assert.match(page, /^<!doctype html>/);
  assert.match(page, /Match Control is offline/);
  const sw = serviceWorker(page);
  assert.match(sw, /\/offline\.html/);
  assert.notEqual(serviceWorker(page + ' '), sw, 'a changed page gives a new service worker, replacing the kept copy');
  new Function(sw.replaceAll('self.', 'globalThis.x?.')); // valid JavaScript
});
