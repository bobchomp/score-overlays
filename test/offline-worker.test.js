// The Cloudflare Worker that shows our own page instead of Cloudflare's "Error 1033" when the tunnel is down.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'acorn';
import worker from '../cloudflare/offline-worker.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const page = (headers = {}) => new Request('https://score.example.com/dock', { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', ...headers } });

test('when the server is up, responses pass straight through untouched', async () => {
  globalThis.fetch = async () => new Response('the dock', { status: 200, headers: { 'x-from': 'origin' } });
  const r = await worker.fetch(page());
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'the dock');
  assert.equal(r.headers.get('x-from'), 'origin');
});

test('tunnel down (Cloudflare 530 / Error 1033): our offline page instead', async () => {
  for (const status of [530, 502]) {
    globalThis.fetch = async () => new Response('error code: 1033', { status });
    const r = await worker.fetch(page());
    assert.equal(r.status, 503);
    assert.match(r.headers.get('content-type'), /text\/html/);
    const html = await r.text();
    assert.match(html, /Match Control is offline/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  globalThis.fetch = async () => { throw new Error('network'); };
  assert.equal((await worker.fetch(page())).status, 503);
});

test('background requests (live connection, API) get a plain 503 so an open dock shows its own banner', async () => {
  globalThis.fetch = async () => new Response('', { status: 530 });
  const r = await worker.fetch(new Request('https://score.example.com/api/state', { headers: { accept: 'application/json' } }));
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('x-score-offline'), '1');
  assert.equal(await r.text(), 'Score server offline');
});

test("the offline page's own script runs on older iPads (plain old JavaScript)", async () => {
  globalThis.fetch = async () => new Response('', { status: 530 });
  const html = await (await worker.fetch(page())).text();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => parse(script, { ecmaVersion: 5 }));
});
