// "Match Control is offline" on this PC too. Remotely, the Cloudflare Worker shows that page when the server is
// off; on localhost there's nothing to answer at all, so the browser shows its own error. Instead, the dock
// registers a service worker (once, while the server is running) that keeps a copy of the page and shows it
// when opening the dock gets no answer. The page checks every 10 seconds and reopens the dock once it's back.
//
// The page is the Worker's own (cloudflare/offline-worker.js), so there's one copy to keep up to date.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './config.js';

/** The offline page's HTML, from the Cloudflare Worker file. */
export function offlinePage(file = path.join(ROOT, 'cloudflare', 'offline-worker.js')) {
  const m = fs.readFileSync(file, 'utf8').match(/const OFFLINE_PAGE = `([\s\S]*?)`;/);
  if (!m) throw new Error('No OFFLINE_PAGE in the offline Worker');
  return m[1];
}

/**
 * The service worker. Only page loads of the dock are handled ("/", "/dock…"); everything else (the overlay,
 * scripts, the live connection) is left alone. The version changes with the page, so a new page replaces the
 * kept copy.
 */
export function serviceWorker(page) {
  const version = crypto.createHash('sha1').update(page).digest('hex').slice(0, 10);
  return `// Score Overlays: shows "Match Control is offline" when the dock can't be reached (server/offline.js)
const CACHE = 'score-offline-${version}';
const PAGE = '/offline.html';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add(new Request(PAGE, { cache: 'reload' }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('score-offline-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.mode !== 'navigate' || !/^\\/($|dock)/.test(new URL(r.url).pathname)) return;
  e.respondWith(fetch(r).catch(() => caches.match(PAGE).then(p => p || Response.error())));
});
`;
}
