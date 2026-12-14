# Score Overlays

Football match graphics and instant replays for OBS. A small server on the streaming PC holds the match, OBS shows
the graphics, and you control everything from the dock in a browser, on a tablet or on your phone.

- **New PC?** Follow [SETUP.md](SETUP.md).
- **Match day?** Use [MATCHDAY.md](MATCHDAY.md).
- **Instant replays:** [REPLAYS.md](REPLAYS.md).

**Graphics:** scorebug (clock, added time, red cards, aggregate), GOAL! sting, scorers, cards, subs, kick-off /
half-time / full-time boards, lineups on a pitch, text lower thirds, penalty shootout, other scores and league tables.

Everything saves on every change. Refresh a page or restart the server and the match comes back, clock included.
No internet is needed during a match, apart from the scores board and league table.

---

## Starting and updating

Double-click **`update.bat`** before every match. It downloads any update, then starts the server in the **Score
Overlays** window. Your teams, theme, match and replays are kept. If the update fails (e.g. no internet), click
**Start without updating**.

Leave the window open during the match. Closing it stops the graphics (it asks first).

The window shows the addresses to use, for example:
```
 Overlay (OBS Browser Source):  http://localhost:3080/overlay
 Control dock (browser):        http://localhost:3080/dock
 From your phone:               http://192.168.1.20:3080/dock
```

## The dock

- **Live:** score, clock, graphics, cards & subs, match events and replays.
- **Lineups:** teams, starting XI, captain, formation, competition, and **Start NEW match**.
- **Settings:**
  - **General:** pre-match check, options, scores board & league table, and **Match & data** (reset, demo, match
    reports, backup).
  - **Replays**, **Teams** and **Theme** (colours, badge, fonts, on-screen words, timings).

Pages save by themselves. **⟲ Undo** (or **Ctrl+Z**) takes back the last 30 changes. **Settings → General → Run demo
match** plays a 3-minute pretend match through every graphic, then puts your real match back.

To add a font, put it in `public/assets/fonts/<Font Name>/<weight>.woff2` and restart.

On an iPad, **Share → Add to Home Screen** in Safari opens the dock full screen.

## Settings file (`.env`)

`.env` in the app folder holds the settings for this PC only. It's never uploaded. Click **Restart server** after
changing it.

| Setting | What it is |
| --- | --- |
| `PORT` | The port the server uses (e.g. 3080) |
| `CONTROL_PIN` | The PIN for the dock and Stream Deck |
| `OBS_…`, `REPLAY_OBS_…` | OBS WebSocket ports and passwords (`setup-obs.bat` fills these in) |
| `STREAM_DECK_API` | `on` to allow Stream Deck / Companion |
| `CLOUDFLARE_TUNNEL_TOKEN`, `PUBLIC_URL` | Remote access ([SETUP.md](SETUP.md#remote-access-optional)) |

## Backup and moving to another PC

**Settings → General → Match & data → ⬇ Export settings** saves one file with your teams, badges, theme, options,
replay settings, the current match and the remote access key. **⬆ Import settings…** on the other PC loads it.

The PIN and OBS passwords aren't in the file. Keep the file private anyway: the remote access key works like a
password.

## Stream Deck / Bitfocus Companion

Add `STREAM_DECK_API=on` to `.env` and restart. Then send **POST** requests with the PIN (`X-Pin` header or `?pin=…`),
e.g. `http://192.168.1.20:3080/api/goal/home?pin=1234`.

| Endpoint | Does |
| --- | --- |
| `/api/goal/home` · `/api/goal/away` · `/api/goal/home/remove` | Goal / remove last goal |
| `/api/clock/toggle` · `/start` · `/pause` · `/reset` | Clock |
| `/api/period/2H` | Period (`PRE 1H HT 2H FT ET1 ET2 PEN`) |
| `/api/added-time/3` · `/api/added-time/show` · `/hide` | Added time |
| `/api/queue/show` · `/api/queue/clear` | Play / clear the cards & subs waiting to show |
| `/api/board/HT` · `/api/lineup/home` | Toggle a board (`KO HT FT`) / lineup |
| `/api/scorebug/toggle` · `/api/scorebug/clock/toggle` · `/api/hide-all` · `/api/undo` | |
| `/api/pens/home/scored` · `/api/pens/away/missed` · `/api/pens/toggle` | Penalty shootout |
| `/api/replay/now` · `/slow` · `/mark?tag=Goal` · `/abort` · `/play-all` | Replays |
| `/api/scene/<name>` | Switch OBS scene |
| `/api/action` | Any action, JSON body `{ "action": "card.add", "payload": { … } }` |

`GET /api/export.csv?pin=…`, `/api/export.json` and `/api/health?pin=…` give the event log and the pre-match check.

## Troubleshooting

Start with **Settings → General → Pre-match check**. It names each problem and how to fix it, and some lines have a
button that fixes it for you.

- **Dock says DISCONNECTED:** the Score Overlays window is closed. Run `update.bat`.
- **"ANOTHER PROGRAM IS USING PORT":** set another `PORT` in `.env` (e.g. 3090), restart, and change
  the port in the URL of the `Match Graphics` source in OBS.
- **Phone can't connect:** Windows Security → Firewall → *Allow an app through firewall* → tick **Private** for
  **Node.js**.
- **Start completely fresh:** stop the server and delete `data/state.json`.

## For developers

```
server/    index.js (HTTP + WebSocket), store.js + actions.js (match state, undo), obs.js, replays.js,
           health.js (pre-match check), obs-setup.js, api.js, demo.js, build.js (older browsers)
public/    overlay/, dock/, setup/, shared/ (used by server and pages), assets/ (fonts, logos)
scripts/   update.ps1, launcher.js (the Score Overlays window), setup-obs.js
config/    default theme, example teams        data/  live state, theme, replays (not in git)
```

`npm test` runs the tests against simulated OBS instances. GitHub Actions runs them on Windows and Linux on every
push.
