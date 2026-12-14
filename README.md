# Score Overlays

Local football match graphics and instant replays for OBS. A small Node server on the streaming PC holds the match;
OBS shows the graphics as a Browser Source, and you run everything from a control dock in OBS, a browser window,
or your phone.

**Setting up for the first time? Follow [SETUP.md](SETUP.md)**, step by step. **Running a match? Use
[MATCHDAY.md](MATCHDAY.md).** This page is the full reference; replays are covered in [REPLAYS.md](REPLAYS.md).

- **Graphics:** scorebug (clock, added time, red cards, aggregate), goal sting and scorer, cards, subs, kick-off /
  half-time / full-time boards, lineups, text lower thirds, penalty shootout tracker, REPLAY bug and wipe.
- **Control dock:** squad pickers (no typing names mid-match), undo, pre-match check, everything saves by itself.
- **Replays** (optional): instant replays from a second OBS, and a clip queue. Each match's clips are saved in their own folder, ready for an editor such as DaVinci Resolve.
- **Reliable:** all state is saved on every change. Refresh any page or restart the server and everything comes
  back, clock included. **No internet needed** at match time.

---

## 1. Install (once)

1. Install **Node.js LTS** (20.12 or newer) from <https://nodejs.org> and **Git** from <https://git-scm.com/download/win>.
2. Get the app with git (so it can update itself). In PowerShell:
   ```
   cd $HOME\Documents
   git clone https://github.com/bobchomp/score-overlays.git
   ```
3. Double-click **`update.bat`** in the new folder. The first run installs everything and creates a `.env` file.
4. Open `.env` in Notepad, set these, then click **Restart server** in the Score Overlays window:
   ```ini
   PORT=3000                  # change if another program uses 3000 (the server warns you)
   CONTROL_PIN=your-pin-here  # needed for the dock, setup screen and Stream Deck
   OBS_HOST=127.0.0.1
   OBS_PORT=4455
   OBS_PASSWORD=the password from OBS
   REPLAY_OBS_PASSWORD=       # only if you use instant replays (REPLAYS.md)
   ```
   `.env` stays on your PC and is never uploaded.

The server window lists the addresses to use:
```
 Overlay (OBS Browser Source):  http://localhost:3000/overlay
 Control dock (OBS Custom Dock): http://localhost:3000/dock
 From your phone:               http://192.168.1.20:3000/dock
```

### Updating
Double-click **`update.bat`**. It stops the server, downloads the latest version, installs anything new, and starts the
server again. The overlay in OBS and the dock reload themselves. If you've edited files that came with the app (such
as an example team), they're backed up to `data\update-backup\<date>\` first. Your teams, theme, match and replays
are kept. If anything goes wrong, it stops and says why, without changing anything else.

### The Score Overlays window
`update.bat` and `start.bat` open a **Score Overlays** window instead of a black terminal. It shows everything the
terminal used to: the update steps, then the server's messages, in colour. The top has the status (*Updating…*,
*Running*, *Stopped*) and **Open the dock**, **Restart server** and **Stop server** (asks first; the window stays open with **Start server**). If an update fails (e.g. no internet) it offers
**Start without updating**, so a failed update never stops a match. Closing the window stops the score graphics,
after asking first. Running `update.bat` again while it's open replaces the old window. The window uses Microsoft
Edge (part of Windows); without Edge it opens in your browser. For troubleshooting, `update.bat terminal` and
`start.bat terminal` still run everything in a terminal as before.

## 2. Set up OBS (once)

OBS Studio 28 or newer.

**Quickest:** double-click **`setup-obs.bat`**. It installs OBS if needed, makes the Replay OBS (portable copy +
Desktop shortcut), turns on both WebSocket servers with the passwords in `.env`, then asks for your camera, live
sound, clean feed and frame rate (25/30/50 fps) and adds whatever's missing: the live scene, `Match Graphics` on top
of the live and REPLAY scenes, the REPLAY scene with its Replay Player (and your live sound underneath), the clean
camera and the Replay Buffer (20 s, saving to the `Recordings` folder in the Score Overlays folder). Run it any time: it only fixes what's missing and never changes
or removes what you've set up. The dock's **Settings → General → Set up OBS…** does the scene and source part too.

By hand:

1. **WebSocket:** **Tools → WebSocket Server Settings** → tick *Enable WebSocket server* (port 4455) and *Enable
   Authentication*. **Show Connect Info** shows the password: put it in `OBS_PASSWORD` in `.env`.
2. **Overlay:** in your live scene, **+ → Browser**, name it `Match Graphics`:
   - URL `http://localhost:3000/overlay`, width **1920**, height **1080**.
   - **Untick** *Shutdown source when not visible* and *Refresh browser when scene becomes active*.
   - Put it at the **top** of the source list.
   - For other scenes (including the REPLAY scene): right-click it → **Copy**, then in that scene right-click →
     **Paste (Reference)**, so every scene shares the same overlay.
3. **Dock:** **Docks → Custom Browser Docks…** (OBS 28/29: *View → Docks*). Name `Match Control`, URL
   `http://localhost:3000/dock`. It works narrow (one column) or wide (four columns). A big browser window on a second
   screen is the most comfortable. Enter your PIN once; it's remembered.
4. **Phone (optional):** open the "From your phone" address on the same Wi-Fi. If it won't connect, allow Node.js on
   *Private networks* in Windows Firewall.

Then open **Settings → Pre-match check** in the dock: it checks all of the above and says what to fix.

## 3. The dock

**Live tab** (during the match): score and clock · graphics and the text lower third · cards & subs over the match
events · replays and the replay queue. With replays turned off, the replays column goes and the others get wider. On a
narrower window, cards & subs moves under the Graphics buttons; on a phone-sized window it stacks, with score, clock and
replay buttons first.

**Top bar:** **Preview ↗** opens the overlay preview in a new tab. `http://localhost:3000/` now opens the dock.

**Settings tab:** pre-match check (OBS, replays, sound, and now lineups and kit colours), options (auto-show graphics, GOAL! sting for home/away goals),
scores board & league table, and a **Match & data** card (Reset game, demo, lock, match reports, settings backup).
Replay settings have their own **Replays** tab. OBS addresses and passwords are set in `.env` only.

| Action | How |
| --- | --- |
| Goal | **+ GOAL** updates the score and plays GOAL! straight away, then asks for the scorer (players on the pitch first; *Penalty* / *Own goal* toggles). Picking a scorer shows their name; close the popup if you don't know yet. *Scorer unknown* can be fixed later with **Edit**. Home goals get the big GOAL! sting; away goals don't, unless you switch that on in Options. A replay of the goal is saved to the queue as e.g. "Ross County 2". If the goal is taken off (**−** next to + GOAL, ✕ or Undo), that clip becomes "Ross County 2 - Disallowed" and the next goal is number 2 again. |
| Remove a goal | **−** next to that team's **+ GOAL** (it asks first), or **Undo**. |
| Clock | **▶ KICK OFF** starts 1H. **HT**, then **▶ START 2ND HALF** (jumps to 45:00). Period buttons for FT, ET1, ET2, PEN. Nudge ±1s/10s/1m or **Set time…** to correct it. |
| Added time | Type minutes in *Added time* and press Enter (or **+ / −**); **Clear** removes the "+3". The **On scorebug** toggle at the end of the row takes it off the scorebug but keeps the number; press it again to put it back. It clears (and goes back on) when the period changes. |
| Cards | Per team, then pick the player. A second yellow becomes a red. Each red raises a small red card above that team on the scorebug. |
| Subs | Player **off**, then player **on**. Cards work the same way. The card or sub is logged straight away (a red card goes on the scorebug at once) and its graphic waits under **To show** (reorder with ↑ ↓, drop with ✕). **▶ Show** plays everything queued in one lower third: the names swap in place with a 1/3, 2/3… counter, each for the normal lower-third time, and it closes after the last. Untick *Queue card graphics* / *Queue sub graphics* in Settings to log them without a graphic. |
| Boards & lineups | Toggles in *Graphics* (green light = on air). Boards hide the scorebug while shown. The kick-off, half-time and full-time boards share one split button (**Board KO | HT | FT**), like the lineups. |
| Hide the clock | **Scorebug clock** toggle. The clock keeps running underneath. |
| Other scores | **Scores board** (in *Graphics*) puts today's games full screen, one competition per page: Premier League, Scottish Premiership, Championship, League One, League Two, Scottish Cup, League Cup and Challenge Cup, with goalscorers. While it's on, a green bar under the Graphics buttons shows the page, with **Next page ▸**. Pages turn every 10 s. Its options (turn pages by themselves, *Short team names*) are under **⚙** on that bar, or **Settings → Scores board & league table**. Scores come from BBC Sport and update every minute while the board is on screen, so the streaming PC needs internet. If the feed can't be reached, the card says so and the last scores stay up. |
| League table | **League table** (in *Graphics*) shows a full-screen table from BBC Sport: Premier League, Scottish Premiership, Championship, League One or League Two. Tick the leagues under **⚙** on the page bar, or in **Settings → Scores board & league table**; with more than one ticked they take turns, 10 s each. The Premier League scrolls from 1-10 down to 11-20. With none ticked it shows the match's own league (if the competition is one of these). The two teams in your match are filled in their club colours. Arrows show who has moved since their last game; while that league has games on, the header says *As it stands* and the table updates every minute. Needs internet. |
| Text lower third | Title + subtitle (or a preset, or **Player…**, which also offers the team's manager), then **Show**. |
| Penalties | Period **PEN** → *Penalty shootout* tile: **✓ Scored / ✗ Missed** per kick; **Penalties lower third** shows the dots. The scorebug and full-time board show the result. |
| Two-legged tie | **Lineups** → *Two-legged tie* + first-leg score: AGG tab on the scorebug, and an aggregate line on the boards. |
| Re-show a graphic | **Show** next to any event in *Match events*. |
| Undo | **⟲ Undo** (shows what it will undo), up to 30 steps. |
| Reset game | **Settings → General → Match & data → Reset game…**: score/events/clock only, or everything including teams. Undo brings it back. |

Lower thirds for goals, cards and subs hide after 6 seconds (set in **Settings → Theme → Timings**).

**Keyboard:** the only shortcut is **Ctrl+Z** (undo), and it works on every tab. A run of lineup edits undoes as one step. Everything else is a button, so a stray key press can't pause the clock or start a replay.

**Saving:** the Lineups, Teams and Theme pages save by themselves a moment after you stop changing something (a pill
in the top corner says *Saving…* / *All changes saved*). Only *Start NEW match* and creating a brand-new team need a button. Once the match has started, changing a team on Lineups asks first, because it goes live straight away.

**Demo:** **Settings → Run demo match** plays a 3-minute simulated match to check every graphic. Your real match is
put back when you press **Stop demo**.

**iPad / tablet:** in landscape the dock is three columns that fit the screen (each column scrolls on its own if it has to). In
Safari, **Share → Add to Home Screen** gives it an icon and opens it full screen without Safari's bars. Older iPads
that can't update past iOS 12 work too: the server automatically gives older Safari a version of the code it
understands. If a page ever can't start in a browser, it says so at the bottom of the screen.

## 4. Teams, theme and badges

The dock has three tabs: **Live**, **Lineups** (teams, starting XI, formation, competition, start a new match) and
**Settings**, which has its own **General**, **Replays**, **Teams** and **Theme** tabs. (The old `/setup` address opens the dock on Lineups.)
- **Lineups → Formation:** pick one (4-4-2, 4-3-3, 4-2-3-1, 3-5-2 and more) and the lineup graphic draws the XI on a
  pitch in a broadcast-style, see-through box: big numbers, first name over SURNAME, an armband next to the captain,
  and a side panel in the team's colour with the badge, manager and substitutes (on the left for the home team, on the
  right for the away team). Goalkeeper at the bottom for both teams; the small pitch on Lineups matches. The armband
  is `public/assets/armband.png` (replace that file to use another icon). The XI fills the formation from the players'
  positions (GK, DEF, MID, FWD); tap two players on the small pitch to swap them. During the match the graphic shows
  who's on now: a sub takes the place of the player they replaced (green arrow) and a sent-off player is greyed out
  with a red card. *None (list)* keeps the old list layout. Each team remembers its last formation.
- **Settings → Teams:** name, short name, manager (shown on the lineup graphic), colours, badge upload, squad (number, name, position). You can paste a list, one
  player per line: `9 Dan Kerr FWD`. Saved as `config/teams/<id>.json`.
- **Settings → Theme:** club badge, all graphic colours, fonts, every on-screen word ("GOAL!", "HALF TIME", "REPLAY"…) and
  timings. Saved to `data/theme.json`; delete that file to return to the default `config/theme.json`.
- Badges are stored in `public/assets/logos/`. Fonts live in `public/assets/fonts/<Font Name>/<weight>.woff2`: drop in a
  folder and restart to add one.

### Moving to another device (backup)
**Settings → General → Match & data → Exports & backup.** **⬇ Export settings** downloads one file
(`score-overlays-settings-<date>.json`) with your teams and squads, every badge image, the theme, the options, the
replay settings, the current match and remote access (the Cloudflare tunnel key and address). **Keep the file
private**: the tunnel key works like a password. On the other device, **⬆ Import settings…** shows what's in the file,
then lets you **Add and update** teams (others on that device are kept) or **Replace all teams**, choose whether to
load the match too (Undo brings that device's previous match back), and whether to set up remote access there. That
writes the key and address into its `.env` and starts remote access straight away (run `update.bat` once if that PC
doesn't have `cloudflared` yet). Only run the score server on one PC at a time with the same tunnel, or remote
visitors may reach either one. The PIN and the OBS passwords aren't in the file: set those on each device. A badge with the same name but a different
picture on the other device is kept; the imported one is saved under a new name. Fonts you added yourself to
`public/assets/fonts` aren't included: copy that folder across if you use one.

## 5. Stream Deck / Bitfocus Companion

**Turned off by default.** To use these, add `STREAM_DECK_API=on` to `.env` and restart the server. Until then they
answer "The Stream Deck API is turned off".

**POST** with the PIN (`X-Pin` header or `?pin=…`), e.g. `http://192.168.1.20:3000/api/goal/home?pin=1234`:

| Endpoint | Does |
| --- | --- |
| `/api/goal/home` · `/api/goal/away` · `/api/goal/home/remove` | Goal / remove last goal |
| `/api/clock/toggle` · `/start` · `/pause` · `/reset` | Clock |
| `/api/period/2H` | Period (`PRE 1H HT 2H FT ET1 ET2 PEN`) |
| `/api/added-time/3` | Added time |
| `/api/added-time/show`, `/api/added-time/hide` | Show or hide the added-time badge |
| `/api/queue/show` · `/api/queue/clear` | Play / clear the cards & subs waiting under *To show* |
| `/api/board/HT` · `/api/lineup/home` | Toggle a board (`KO HT FT`) / lineup |
| `/api/scorebug/toggle` · `/api/scorebug/clock/toggle` · `/api/hide-all` · `/api/undo` | |
| `/api/pens/home/scored` · `/api/pens/away/missed` · `/api/pens/toggle` | Penalty shootout |
| `/api/replay/now` · `/slow` · `/mark?tag=Goal` · `/abort` · `/play-all` | Replays |
| `/api/scene/<name>` | Switch OBS scene |
| `/api/action` | Any action, JSON body `{ "action": "card.add", "payload": { … } }` |

`GET /api/export.csv?pin=…` and `/api/export.json` give the event log, and `GET /api/health?pin=…` gives the pre-match check.

## 6. Remote access (Cloudflare Tunnel, optional)

Open the dock from anywhere at a fixed address such as `https://scores.yourdomain.com/dock`. It needs a domain
that's on a (free) Cloudflare account. Nothing is opened on your router.

**Once, in the Cloudflare dashboard** (names of menus may differ slightly):
1. **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared.** Name it e.g. `score-overlays`.
2. On the install step, **don't run their install command**. Just copy the long token after `--token` in it.
3. Add a **public hostname** (route): subdomain e.g. `scores`, your domain, service **HTTP** and URL
   `127.0.0.1:3080` (your `PORT`; use the numbers, not `localhost`). Save.
4. **Recommended: lock it to you.** Zero Trust → **Access → Applications → Add an application → Self-hosted**, the
   same hostname, with a policy *Allow* → *Emails* → your email. Visitors then have to log in with a code sent to
   your email before they even see the PIN screen.

**On the streaming PC:** add to `.env`
```
CLOUDFLARE_TUNNEL_TOKEN=<the token>
PUBLIC_URL=https://scores.yourdomain.com
```
then run `update.bat`. The first time it installs `cloudflared` (Windows may ask to allow it), and after that every
`update.bat` updates it to the latest version (the pre-match check shows which version is running). From then on the
tunnel starts and stops with the server (`start.bat` and `update.bat`), the Score Overlays window shows the address, and
the pre-match check shows **remote access on** under *Graphics server*. If the tunnel drops it reconnects by itself;
the graphics never depend on it.

The PIN still protects every control. A visitor guessing PINs only locks themselves out, not you.

### Offline page (optional)

When the streaming PC or the score server is off, the remote address would show Cloudflare's "Error 1033". A small
Cloudflare Worker (free) shows our own page instead: *Match Control is offline*, with how to bring it back. It checks
every 10 seconds and opens the dock by itself once the server is running again. When the server is up, the Worker
just passes everything through.

1. Cloudflare dashboard → **Compute → Workers & Pages → Create → Create Worker** (the *Hello World* one). Name it
   e.g. `score-offline` and **Deploy**.
2. **Edit code**, delete everything there, paste the whole of `cloudflare/offline-worker.js` from this folder, and
   **Deploy** again.
3. In the Worker: **Settings → Domains & Routes → Add → Route**. Zone: your domain. Route: your address followed by
   `/*`, e.g. `score.example.com/*`. Failure mode: **Fail open** (if Workers ever had a problem, visitors
   still reach the dock). **Add route**.

To test: close the score server window and open the address; start it again and the page should switch to the dock
within 10 seconds. A dock that's already open keeps showing its own *Disconnected* banner until the server is back.

## Troubleshooting

Start with **Settings → Pre-match check**: it catches most setup problems and says how to fix them.

- **Dock shows DISCONNECTED:** the server isn't running. Run `update.bat`. Pages reconnect by themselves.
- **"ANOTHER PROGRAM IS USING PORT" in the server window,** or "connection was reset" in the browser: another app is on
  that port. Set e.g. `PORT=3080` in `.env`, restart, and change the overlay/dock URLs in OBS to `:3080`.
- **"Port … is already in use":** the server is already running in another window.
- **Start completely fresh:** stop the server and delete `data/state.json`.

## For developers

```
server/    index.js (HTTP + WebSocket), store.js + actions.js (match state, undo), obs.js (obs-websocket),
           replays.js (replays), health.js (pre-match check), api.js, demo.js, build.js
public/    overlay/, dock/, setup/, shared/ (code used by server and pages), assets/ (fonts, logos)
config/    default theme, example teams        data/  live state, theme, replays (not in git)
scripts/   update.ps1 (used by update.bat), launcher.js + launcher.html (the Score Overlays window)     test/  npm test, plus updater.ps1 (Windows dry run)
```

`npm test` runs the test suite (simulated OBS instances). GitHub Actions runs it on Windows and Linux on
every push, along with a dry run of the updater in Windows PowerShell.
