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

## Starting

Double-click **`start.bat`** (or the **Score Overlays** icon on the Desktop) before every match. In order, it:

1. makes sure Node.js (the latest LTS version) and Git (the latest) are installed and up to date, installing or
   updating them with winget if not (Windows may ask for permission). Node.js waits if Score Overlays is open;
2. downloads any update (if that fails, e.g. no internet, it offers to start the version you have). Just before an
   update it saves your settings to `data\backups` (the last 5); **Settings → General → Backups from before updates…**
   puts one back;
3. runs the match-day checks:
   - **Charger:** on battery it asks you to plug in (and carries on by itself once you do). Windows' power plan goes
     to full performance while the app is open, and closing a laptop's lid does nothing (so the stream carries on
     with the lid shut); both go back as they were when you close the app.
   - **Windows Update:** offers (once) to stop it restarting the laptop between 8am and 11pm, and says if it's
     waiting to restart for an update.
   - **Apps that compete with the stream:** OneDrive, Dropbox, Google Drive, Teams, Zoom, Steam, torrents and the
     like use the upload or can take the webcam. It lists them and offers to close them: Enter closes them all, **n**
     none, or type the numbers of the ones to close (e.g. `1 3`) to keep the others open.
   - **Connection:** cable or Wi-Fi, with the Wi-Fi signal (weak under 70%).
   - **Upload speed:** a 10-second test (with Cloudflare's speed test). If the upload can't carry the 6000 kbps stream,
     it offers to lower the main OBS's stream bitrate for the day, and puts it back up when the upload allows;
4. checks this PC and both OBS, and sets up anything missing (on a new laptop, that's everything). It warns if OBS
   has no stream key (Settings → Stream), which it can't fill in for you;
   it also deletes uploaded pictures (badges, logos, the camera swipe picture) that nothing uses any more;
5. opens OBS and the Replay OBS, with the Replay Buffer running;
6. opens the **Score Overlays** window, which runs the graphics, and waits for Enter before its own window closes,
   so you can read through everything it checked (closing it doesn't close the app).

Anything it couldn't sort out (✗) or thinks you should know (!) also shows at the top of the dock's pre-match
check, for 12 hours, in case its window has been closed.

To update the app without starting it (or checking anything else), double-click **`update.bat`**: it downloads the
latest version (after the same settings backup) and installs anything new it needs, then stops.

It only asks questions when something is missing or different, so on a normal match day it ticks through by
itself. To go through every question again (e.g. to change camera or frame rate), run `start.bat setup`.

Leave the Score Overlays window open during the match. While it's open the laptop won't sleep or dim its screen
(or when its lid is closed). Closing the window stops the graphics (it asks first).

**Remote access** (if you've set it up, [SETUP.md](SETUP.md#remote-access-optional)) is switched on or off in the dock:
**Settings → General → Remote access**. It changes straight away, without restarting, and stays that way next time.

The window shows the addresses to use, for example:
```
 Overlay (OBS Browser Source):  http://localhost:3080/overlay
 Control dock (browser):        http://localhost:3080/dock
 From your phone:               http://192.168.1.20:3080/dock
```

## The dock

- **Live:** score, clock, graphics, cards & subs, match events and replays.
- **Cameras** (Live tab, under the clock): the cameras in OBS's Main scene (webcams, capture cards, SRT Link, NDI).
  With two or more you can switch between them. Each one shows a picture from OBS, updated every 2 seconds. Tap one, or press its
  number key, to switch to it (drag a camera onto another to change the numbers: press and hold first on a phone;
  the order is kept by the app and nothing moves in OBS): the others are hidden and the graphics stay on top. **Switch with** picks Cut, Fade
  (a one-second crossfade) or Swipe (the replay swipe, with "Ross County TV" in place of REPLAY: change the word in
  Theme → on-screen words, "Camera swipe", or choose a picture in Theme → Camera swipe to show instead of the badge and words). A camera added above the graphics (SRT
  Link adds new cameras at the top) is moved under them. Replays still come from the main camera. SRT Link is kept
  out of the Replay OBS, because only one OBS on a PC can use its network ports.
- **Sound** (its own tab, and a Sound box on the Live tab under Cameras): every source with sound in OBS's Main scene,
  with a live level meter, volume, mute and a headphones button (listen on the PC running OBS, not on the stream).
  These are the same as OBS's Audio Mixer. Camera rows show the camera's picture: tap it, or press its number key
  (as on the Live tab), to switch to it. Each camera has **Sound**: With picture (heard only while it's on air),
  Always on (heard whichever camera is on air: the app puts it in an "Always-on sound" scene that sits in Main outside
  the picture; **Except while on air** picks cameras that silence it while they're on air) or Off. **Delay** holds a source's sound back; "Match camera 2" lines a mic up with an SRT Link camera
  that's about a second behind. **During replays** sets the replay sound and can lower the live sound while a replay
  plays (a "Replay dip" gain filter, turned off again afterwards). **Warnings** (each can be turned off): no sound
  going out for 10 seconds while live, a source clipping (hitting 0 dB), and all the live sound muted while live.
  The Live tab's box shows what can be heard now, with mute buttons and any warning. The Advert Player (in its own
  "Adverts" scene) is listed too once the adverts have played once: its slider is the Adverts tab's Advert sound.
- **Camera keys**: on the PC running OBS, **Ctrl+1–8** or **Numpad 1–8** switch to cameras 1–8 (the numbers on the
  Cameras card's tiles) and **Ctrl+9** or **Numpad 9** plays the adverts, from any window. They're OBS hotkeys:
  start.bat adds them (OBS is reopened once the first time), through a scene "Camera keys" it keeps in OBS with nine
  hidden blank sources (leave it alone; it's never on air). Change them in OBS **Settings → Hotkeys** ("Camera keys"
  → Show 'Camera key N'). They don't work if OBS is set to ignore hotkeys when it isn't the window in front.
- **Adverts** (its own tab, and an **Adverts** tile in the Cameras card, after the cameras, marked 9: tap it to play
  them; tap a camera while they play to stop them and come back on that camera. The camera that comes back on when
  they finish by themselves is marked AFTER ADVERTS. The Adverts tab has the same Cameras card): sponsors' videos for before the match
  and half time. **＋ Add adverts…** uploads them (kept in `data/adverts` on that PC). Drag the list to change the
  order (or use the arrows), rename them, untick one to skip it, or ✕ to delete it. **Play adverts** plays the ticked
  ones in order in their own OBS scene, "Adverts" (made by the app), so they're never in the Clean feed or a replay.
  **Once through** goes back to the scene that was on after the last one; **Loop until stopped** keeps going until
  you press Stop. Skip moves to the next one. Options: in and out with the camera swipe (the same picture or words as switching cameras), silence Mic/Aux and Desktop Audio while they play (unmuted again afterwards; the cameras' sound stops
  anyway, as their scene isn't on), and the advert sound level. The match graphics hide while an advert is on. A
  **sponsor tag** ("In partnership with" and the advert's name, bottom left) is off unless you turn it on; change the
  first words in Theme → on-screen words. No replay can start while they play.
- **Lower third (text)** (Live tab): shortcuts for Man of the Match, Attendance, Next home match and any player or
  manager fill in the boxes and the badge, with a preview underneath; nothing goes on air until you press Show. Save
  ones you use often (they're kept between matches and shared by every device). It hides by itself after the lower
  third time in Theme, and a green strip shows what's on air until then.
- **Goals elsewhere** (Live tab): today's games in the scores board competitions. Tap a game to see its goals and
  tap one to show it as a lower third (the scoreline, with the scorer underneath), or show the game's latest score.
  Goals that come in while the dock is open are marked NEW, and pop up in the bottom corner with Show it and See the
  game (Settings › Options turns the pop-ups off on that device).
- **Top bar:** whether the main OBS is live and recording, and a health check that turns amber or red if frames are
  being dropped (internet, encoder or graphics), the frame rate falls, OBS is using most of the CPU, or the disk is
  filling up. Click it for the details.
- **Stream warning:** a red banner and three beeps when the stream is reconnecting, OBS gives up reconnecting, OBS
  goes away while live, or the stream health turns red while live or recording. It turns green once it's fine again.
  The beep can be turned off, and tested, per device in Settings › Options.
- **Lineups:** teams, starting XI, captain, formation, competition, and **Start NEW match**.
- **Settings:**
  - **General:** pre-match check, options, scores board & league table, and **Match & data** (reset, demo, match
    reports, backup).
  - **Test video** (in General): for testing on a PC without a camera. Choose a video (or a picture, shown as an
    Image source; it has no sound) and switch it on: OBS loops it as a camera called "Test video" in the Main scene (just above the other cameras, so under the graphics), it
    goes on air and shows in the Cameras box, and replays use it too: it's in the Clean feed, and on top of the Replay OBS's camera
    (the same file, started together), whichever camera that records. Switched off, the first camera goes back on air
    and the source is deleted from both OBS. Muted unless you tick Play its sound. The
    video is kept in the `data` folder on that PC.
  - **Replays**, **Teams** and **Theme** (colours, badge, a corner logo, fonts, on-screen words, timings). The corner logo sits in the
    top-right of the picture all the time; it moves aside while a replay plays (the REPLAY bug goes there) and while a
    full-screen board is up. The Theme tab shows the basics first (club, three main colours with ready-made sets or
    colours taken from the badge, fonts as samples, logos); the words on screen, more colours, scorebug and timings
    are folded away. A live preview beside it shows the real graphics (scorebug and goal, HT board, lineup, swipe)
    with this match's teams, and follows what you're changing. Nothing in the preview goes on air.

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
| `CONTROL_PIN` | The PIN for the dock (`start.bat` asks for one the first time) |
| `OBS_…`, `REPLAY_OBS_…` | OBS WebSocket ports and passwords (`start.bat` fills these in) |
| `CLOUDFLARE_TUNNEL_TOKEN`, `PUBLIC_URL` | Remote access ([SETUP.md](SETUP.md#remote-access-optional)) |

## Backup and moving to another PC

**Settings → General → Match & data → ⬇ Export settings…** saves one file with your teams, badges, theme, options,
replay settings (with the replay keyboard shortcuts), the Sound tab's settings, the current match and the remote access
key. Sound settings go by OBS source name, so on the other PC they apply to sources with the same names. It's locked with a password you choose, so nobody
can read it without that. **⬆ Import settings…** on the other PC asks for the password and loads it. Delete the file
once it's imported.

Or double-click **`export_data.bat`** in the app's folder: it saves the same file to the Desktop
("Score Overlays settings <date and time>.json"), asking for the password twice. It reads the app's saved files, so
the app can be open or closed. **`import_data.bat`** brings a file back in, with the same choices as the dock (add or
replace teams, load the match, set up remote access): it lists the settings files on the Desktop and in Downloads, or
drag a file onto it. With the app open the settings are in use straight away; with it closed, they're there next time.

The PIN and OBS passwords aren't in the file: `start.bat` sets those up on each PC (it asks for a PIN if there isn't
one, and reads the OBS WebSocket ports and passwords from OBS itself). The adverts aren't in it either: the videos can
be big, so add them on each PC. Nor are each PC's camera order and test video.

## OBS settings it looks after

`start.bat` (and **Settings → General → Set up OBS…** in the dock, for the scenes and sources) makes sure of:

- **Main OBS:** WebSocket on; 1920×1080 at 25, 30 or 50 fps; the live scene with your camera and sound; `Match
  Graphics` on top of the live and REPLAY scenes; the REPLAY scene with its Replay Player; Desktop Audio muted, so
  Windows sounds stay off the stream.
- **Stream and recording:** the graphics card's encoder (NVIDIA, AMD or Intel) at 6000 kbps. The full match records
  to `Recordings\Full matches` as MKV (safe if the laptop crashes), with an MP4 made when recording stops. With an
  NVIDIA card the recording is a separate, higher-quality one. It shows what it would change and asks first; a "no"
  isn't asked again.
- **One camera:** the main OBS shares it with the Replay OBS through its Virtual Camera (a `Clean feed` scene), and
  opens with the Virtual Camera running.
- **Replay OBS:** a portable copy of OBS with your clean camera and a 20-second Replay Buffer saving to `Recordings`,
  on the graphics card, starting by itself, hidden in the system tray (its icon by the clock opens it).

After the match, **Exit** in the Score Overlays window closes both OBS (stopping any stream or recording first) and
Score Overlays.

If OBS is set to *Advanced* output mode, its stream and recording settings are left alone.

## Troubleshooting

Start with **Settings → General → Pre-match check**. It names each problem and how to fix it, and some lines have a
button that fixes it for you.

- **Dock says DISCONNECTED:** the Score Overlays window is closed. Run `start.bat`.
- **"ANOTHER PROGRAM IS USING PORT":** set another `PORT` in `.env` (e.g. 3090), restart, and change
  the port in the URL of the `Match Graphics` source in OBS.
- **Phone can't connect:** Windows Security → Firewall → *Allow an app through firewall* → tick **Private** for
  **Node.js**.
- **Start completely fresh:** stop the server and delete `data/state.json`.

## Uninstalling

Double-click **`uninstall.bat`** in the app folder. It lists everything the app and `start.bat` put on this PC, each
marked as here or not (with its size):

1. replay clips and full-match recordings; 2. teams, badges, theme, adverts, backups and match data; 3. this PC's
settings (the PIN and remote-access key); 4. the app's scenes and sources in your main OBS (your own scenes and
cameras stay); 5. the Replay OBS; 6. the Desktop shortcuts; 7. Windows Update's active hours (back to automatic);
8. cloudflared; 9. OBS Studio; 10. OBS's settings and scenes; 11. Node.js; 12. Git; 13. the app folder itself.

Type the numbers of the ones to remove (e.g. `1 5 6`), or `all`; Enter cancels. It shows what will go, and removes it
only when you type **UNINSTALL**. If your data is on the list, it first offers to save an Export settings file to the
Desktop. It closes the app, the Replay OBS and (if needed) OBS first, and removes the app folder last, once its window
has closed. Anything on your Cloudflare account (the tunnel, the web address) has to be deleted there; it says how.
The OBS settings `start.bat` changed (encoder, bitrate, WebSocket) aren't put back: remove 10 for a clean OBS.

## For developers

```
server/    index.js (HTTP + WebSocket), store.js + actions.js (match state, undo), obs.js, replays.js,
           health.js (pre-match check), obs-setup.js, api.js, demo.js, build.js (older browsers)
public/    overlay/, dock/, setup/, shared/ (used by server and pages), assets/ (fonts, logos)
scripts/   start.js (checks and sets up OBS), update.ps1, launcher.js (the Score Overlays window), keep-awake.js
config/    default theme, example teams        data/  live state, theme, replays (not in git)
```

`npm test` runs the tests against simulated OBS instances. GitHub Actions runs them on Windows and Linux on every
push.
