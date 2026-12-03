// Cloudflare Worker: a friendly "offline" page for the remote dock address.
//
// When the streaming PC or the score server is off, the tunnel has nothing to connect to and Cloudflare shows
// its own "Error 1033" page. This Worker sits in front of the address: everything is passed straight through
// as normal, but when the tunnel is down it shows our own page instead, which checks every 10 seconds and opens
// the dock again as soon as the server is back. Set-up steps: README, "Remote access", "Offline page".
//
// Paste this whole file into the Worker in the Cloudflare dashboard. It needs no settings.

// Status codes Cloudflare gives when the tunnel can't be reached (530 = Error 1033 "tunnel not running"),
// or when it is up but can't reach the score server (502/503/504).
const OFFLINE = new Set([502, 503, 504, 530]);

export default {
  async fetch(request) {
    let response;
    try {
      response = await fetch(request);
    } catch {
      response = null;
    }
    if (response && !OFFLINE.has(response.status)) return response; // normal: pass it straight through

    // Only page loads get the offline page. Background requests (the dock's live connection, API calls) get a
    // plain 503, so a dock that's already open shows its own "Disconnected, reconnecting" banner and carries on.
    const accept = request.headers.get('accept') || '';
    const pageLoad = request.method === 'GET' && (request.headers.get('sec-fetch-mode') === 'navigate' || accept.includes('text/html'));
    if (!pageLoad) {
      return new Response('Score server offline', { status: 503, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', 'x-score-offline': '1' } });
    }
    return new Response(OFFLINE_PAGE, {
      status: 503,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '10', 'x-score-offline': '1' },
    });
  },
};

// The page itself: same look as the dock, plain old JavaScript so it also works on older iPads (iOS 12).
const OFFLINE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0d1117">
<meta name="robots" content="noindex">
<title>Match Control: offline</title>
<style>
  html, body { height: 100%; }
  body { margin: 0; background: #0d1117; color: #e8edf2; font: 16px/1.45 -apple-system, system-ui, "Segoe UI", Roboto, sans-serif;
    display: -webkit-box; display: flex; -webkit-box-align: center; align-items: center; -webkit-box-pack: center; justify-content: center; }
  .card { width: 100%; max-width: 520px; margin: 20px; background: #161b22; border: 1px solid #2d3640; border-radius: 14px; padding: 28px 26px;
    box-shadow: 0 20px 50px rgba(0,0,0,.45); text-align: center; }
  .icon { width: 84px; height: 84px; margin: 0 auto 18px; }
  h1 { font-size: 24px; margin: 0 0 8px; }
  p { margin: 0 0 14px; color: #8b98a7; }
  .status { display: inline-block; margin-top: 6px; padding: 8px 14px; border-radius: 999px; background: #3d2e05; border: 1px solid #c99a14;
    color: #f2cc60; font-weight: 700; font-size: 14px; }
  .status.back { background: #123d22; border-color: #2ea043; color: #bff0cc; }
  .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #f2cc60; margin-right: 8px; vertical-align: 1px;
    -webkit-animation: pulse 1.4s infinite; animation: pulse 1.4s infinite; }
  .back .dot { background: #2ea043; -webkit-animation: none; animation: none; }
  @-webkit-keyframes pulse { 50% { opacity: .25; } } @keyframes pulse { 50% { opacity: .25; } }
  .help { margin-top: 22px; padding-top: 16px; border-top: 1px solid #2d3640; font-size: 14px; text-align: left; }
  .help b { color: #e8edf2; }
  button { -webkit-appearance: none; appearance: none; margin-top: 18px; border: 1px solid #2f81f7; background: #2f81f7; color: #fff;
    font: 600 15px -apple-system, system-ui, sans-serif; padding: 12px 18px; border-radius: 8px; cursor: pointer; }
</style>
</head>
<body>
  <div class="card">
    <svg class="icon" viewBox="0 0 84 84" aria-hidden="true">
      <rect width="84" height="84" rx="18" fill="#0d1117"/>
      <rect x="8" y="18" width="68" height="46" rx="7" fill="#1c5a34"/>
      <line x1="42" y1="18" x2="42" y2="64" stroke="#fff" stroke-width="1.6"/>
      <circle cx="42" cy="41" r="8.5" fill="none" stroke="#fff" stroke-width="1.6"/>
      <rect x="21" y="54" width="42" height="24" rx="5" fill="#f5c400"/>
      <text x="42" y="72" text-anchor="middle" font-family="-apple-system, system-ui, sans-serif" font-weight="800" font-size="17" fill="#0f1722">1–0</text>
    </svg>
    <h1>Match Control is offline</h1>
    <p>The score server on the streaming PC isn't running, or the PC is off or not connected to the internet.</p>
    <div class="status" id="status"><span class="dot"></span><span id="status-text">Checking again in 10 s…</span></div>
    <div><button type="button" id="retry">Try now</button></div>
    <div class="help">
      <p><b>To bring it back:</b> on the streaming PC, double-click <b>start.bat</b> (or run <b>update.bat</b>) and leave its window open.</p>
      <p style="margin:0">This page keeps checking and opens the dock by itself as soon as it's back.</p>
    </div>
  </div>
<script>
(function () {
  var left = 10, busy = false;
  var text = document.getElementById('status-text');
  function check() {
    if (busy) return;
    busy = true;
    text.textContent = 'Checking…';
    var x = new XMLHttpRequest();
    x.open('GET', location.href, true);
    x.setRequestHeader('Accept', 'application/json');
    x.onload = function () {
      busy = false;
      if (x.status > 0 && x.status < 500 && !x.getResponseHeader('x-score-offline')) {
        document.getElementById('status').className = 'status back';
        text.textContent = 'Back online, opening…';
        location.reload();
      } else { left = 10; }
    };
    x.onerror = function () { busy = false; left = 10; };
    x.send();
  }
  setInterval(function () {
    if (busy) return;
    left -= 1;
    if (left <= 0) check(); else text.textContent = 'Checking again in ' + left + ' s…';
  }, 1000);
  document.getElementById('retry').onclick = check;
})();
</script>
</body>
</html>`;
