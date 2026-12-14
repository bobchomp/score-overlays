# Setting up Score Overlays from scratch

Everything from an empty Windows PC to a match-ready setup, in order. Allow about an hour, plus half an hour if you
set up replays. Steps marked *optional* can be skipped or done later.

Once it's set up, [MATCHDAY.md](MATCHDAY.md) is the checklist for each game, and [README.md](README.md) is the full
reference.

**You'll need:**
- A Windows 10 or 11 PC (the streaming PC) with an internet connection for setting up and updating.
- **OBS Studio 28 or newer**, already showing your camera or vision mixer (e.g. an ATEM).
- For replays (optional): a second feed of the clean camera into the PC, such as a capture card.
- For remote access (optional): a domain name on a free Cloudflare account.

---

## Part 1: Install the app

### Step 1: Install Node.js and Git
1. Go to <https://nodejs.org>, download the **LTS** version for Windows, and run the installer with the default
   options.
2. Go to <https://git-scm.com/download/win>, download Git for Windows, and run the installer with the default options.
3. Restart the PC, so Windows picks up both programs.

### Step 2: Download the app
1. Open **PowerShell** (Start menu, type *PowerShell*, press Enter).
2. Type these two lines, pressing Enter after each:
   ```
   cd $HOME\Documents
   git clone https://github.com/bobchomp/score-overlays.git
   ```
3. You now have a **score-overlays** folder in *Documents*. Close PowerShell.

Downloading it this way (rather than as a ZIP) is what lets the app update itself later.

### Step 3: Start it for the first time
1. Open the **score-overlays** folder and double-click **`update.bat`**.
2. The **Score Overlays** window opens. The first time, it installs what the app needs (a minute or two), creates a
   settings file called `.env`, and starts the server. When the status at the top says **Running**, it's ready.

From now on, **always start the app with `update.bat`**. It checks for updates, then starts everything.

### Step 4: Choose your PIN and port
1. In the score-overlays folder, open **`.env`** with Notepad (right-click → *Open with* → *Notepad*).
2. Set these lines:
   ```ini
   PORT=3080
   CONTROL_PIN=choose-a-pin
   ```
   - **PORT:** 3080 is a good choice; some programs already use 3000.
   - **CONTROL_PIN:** 4 to 8 digits. Everyone who controls the graphics needs it. Without one, the app makes up a
     new PIN every time it starts.
3. Save the file, then click **Restart server** in the Score Overlays window.

The window now lists the addresses you'll use, such as `http://localhost:3080/overlay` and
`http://localhost:3080/dock`. The rest of this guide uses port 3080; if you chose another port, use yours instead.

`.env` stays on this PC and is never uploaded anywhere.

---

## Part 2: Connect OBS

**The quick way: double-click `setup-obs.bat`** in the Score Overlays folder. It does Steps 5 and 6 (and Steps 13–15
if you use replays) for you, and you can run it again any time: it checks everything and fixes only what's missing.
- Installs OBS if it isn't installed, and makes the Replay OBS (a portable copy of OBS in your user folder, with a
  **Replay OBS** shortcut on the Desktop).
- Turns on both OBS's WebSocket server and puts the ports and passwords in `.env`. If OBS is open and needs a
  change it can only make while OBS is closed, it asks you to close it.
- Opens both OBS. It then asks for your camera / vision mixer, your live sound, the clean feed for replays and the
  frame rate (25, 30 or 50 fps), and makes the live scene, `Match Graphics`, the REPLAY scene with its Replay Player,
  the clean camera, and the Replay Buffer (20 s, saving to the `Recordings` folder in the Score Overlays folder).

The dock can do the same from **Settings → General → Set up OBS…**, once both OBS's WebSocket is on. The steps
below are the same thing by hand.

### Step 5: Turn on OBS's remote control
1. In OBS: **Tools → WebSocket Server Settings**.
2. Tick **Enable WebSocket server** (port **4455**) and **Enable Authentication**.
3. Click **Show Connect Info** and copy the **password**.
4. In `.env`, set:
   ```ini
   OBS_HOST=127.0.0.1
   OBS_PORT=4455
   OBS_PASSWORD=the password you copied
   ```
5. Save, and click **Restart server** in the Score Overlays window.

### Step 6: Add the graphics to your scenes
1. In your live scene, click **+** under *Sources* → **Browser**. Name it `Match Graphics`.
2. Set:
   - **URL:** `http://localhost:3080/overlay`
   - **Width** 1920, **Height** 1080
   - **Untick** *Shutdown source when not visible* and *Refresh browser when scene becomes active*
3. Click OK, then drag `Match Graphics` to the **top** of the source list, so nothing covers it.
4. For every other scene that should show graphics: right-click `Match Graphics` → **Copy**, go to that scene,
   right-click in *Sources* → **Paste (Reference)**, and move it to the top. (Reference keeps every scene showing the
   same graphics.)

### Step 7: Add the control dock to OBS
1. In OBS: **Docks → Custom Browser Docks…** (on OBS 28/29: *View → Docks → Custom Browser Docks*).
2. Name it `Match Control`, with URL `http://localhost:3080/dock`. Click *Apply*.
3. The dock appears. Enter your PIN once; it remembers it.

You can also open `http://localhost:3080/dock` in a normal browser window, which is roomier on a second screen.

---

## Part 3: Your teams and look

### Step 8: Set your club's look
In the dock: **Settings → Theme**.
1. **Club badge:** click *Upload…* and pick your badge (PNG or SVG works best). It shows on the scorebug and text
   lower thirds.
2. **Colours:** set the graphics' colours. The overlay updates as you go.
3. **Titles & labels:** change any on-screen word if you like ("GOAL!", "HALF TIME", and so on).
4. **Timings:** how long lower thirds stay up (6 seconds by default) and the length of the GOAL! sting.

Everything on this page saves by itself; a pill in the top corner says *All changes saved*.

### Step 9: Add your teams
In the dock: **Settings → Teams → + New team**.
1. Type the **full name** and **short name** (3 letters, e.g. ROS), then click **Create team**.
2. Add the **badge** (*Upload…*), the **manager**, and the team's **colours**.
3. Add the **squad**. The quickest way is *Paste a squad list*, with one player per line: number, name, position (GK,
   DEF, MID or FWD), e.g.
   ```
   1 Sam Carter GK
   9 Dan Kerr FWD
   ```
   then *Add pasted players*.
4. Repeat for every team you play. Teams are kept for future matches, so this is a one-off for each club.

### Step 10: Set up a match
In the dock: **Lineups**.
1. Choose the **home** and **away** teams, and the **competition** name (and badge, if you have one).
2. If the kits clash, change one team's colours here (only for this match).
3. For each team, tick **XI** for the eleven starters and **SUB** for the substitutes, then pick the **captain** (C).
4. Pick the **formation**. Check the small pitch, and tap two players to swap them if they're in the wrong spots.
5. For a two-legged tie, tick it and enter the first-leg score.
6. Click **Start NEW match**.

Changes on this page save by themselves and go straight to the match.

---

## Part 4: Check it all works

### Step 11: Run the pre-match check
In the dock: **Settings → General → Pre-match check → Run check now**. It checks the server, OBS, the graphics in
your scenes, sound, replays and both lineups. Anything amber or red says how to fix it, and some lines have a
button that fixes it for you. Keep going until it says **All good: ready for kick-off**.

### Step 12: Try the demo match
**Settings → General → Run demo match** plays a three-minute pretend match through every graphic. Watch it in
OBS, then press **Stop demo**. Your real match comes back exactly as it was.

The basic setup is done. The rest is optional.

---

## Part 5 (optional): Instant replays

Replays need a second copy of OBS that records the clean camera. The full details are in [REPLAYS.md](REPLAYS.md);
here are the steps in order. **`setup-obs.bat` does Steps 13–15 for you** (see Part 2); these are the same steps by
hand.

### Step 13: Set up the Replay OBS
1. Make a **portable** copy of OBS in its own folder, and a shortcut that starts it with
   `obs64.exe --portable --multi`.
2. In it, add **one source**: the clean camera (Video Capture Device).
3. **Settings → Output → Replay Buffer:** tick *Enable Replay Buffer*, *Maximum Replay Time* **20 s**.
4. **Settings → Output → Recording:** set the *Recording Path* to the `Recordings` folder in the Score Overlays
   folder. Each match's clips are saved in their own folder there.
5. **Tools → WebSocket Server Settings:** enable it on port **4456**, with a password. Put the password in `.env`
   as `REPLAY_OBS_PASSWORD=…` and click **Restart server**.
6. Click **Start Replay Buffer**.

### Step 14: Prepare the main OBS
1. Create a scene called **REPLAY**.
2. In it, add a **Media Source** called **Replay Player** (*Local file*, any video file to start).
3. Add `Match Graphics` to the REPLAY scene too (**Paste (Reference)**, at the top), so the REPLAY bug and wipe show.

### Step 15: Connect them
1. In the dock: **Settings → Replays**. Check **Use instant replays** is ticked.
2. Both OBS connections come from `.env` (`OBS_…` for the main OBS, `REPLAY_OBS_…` for the Replay OBS); the tab
   shows the addresses in use.
3. On the **Live** tab, the dots at the top of *Replays* turn green: Main OBS, Replay OBS and
   Buffer: running.
4. Run the **pre-match check** again. It also makes sure your live sound keeps playing during replays, and offers a
   button to fix it if not.
5. Try **REPLAY 100%** and **● MARK**.

---

## Part 6 (optional): Phone and iPad

### Step 16: On the same Wi-Fi
1. Open the *From your phone* address shown in the Score Overlays window (like `http://192.168.1.20:3080/dock`) on
   the phone or iPad, and enter your PIN.
2. If it won't load, Windows Firewall is blocking it: open *Windows Security → Firewall → Allow an app through
   firewall*, and tick **Private** for **Node.js**.
3. **iPad:** in Safari, **Share → Add to Home Screen** gives the dock its own icon and opens it full screen. Older
   iPads (iOS 12) work too.

---

## Part 7 (optional): Use the dock from anywhere

This gives the dock a web address like `https://score.yourdomain.co.uk/dock`, through Cloudflare. Nothing is
opened on your router. You need a domain on a free Cloudflare account.

### Step 17: Create the tunnel
In the Cloudflare dashboard (menu names may differ slightly):
1. **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared.** Name it `score-overlays`.
2. On the install step, **don't run their install command**. Copy only the long token after `--token`.
3. Add a **public hostname**: a subdomain like `score` (**one level only**: `score.yourdomain.co.uk` works,
   `score.something.yourdomain.co.uk` doesn't), your domain, service **HTTP**, URL **`127.0.0.1:3080`**. Save.

### Step 18: Connect the PC
1. Add to `.env`:
   ```ini
   CLOUDFLARE_TUNNEL_TOKEN=the token
   PUBLIC_URL=https://score.yourdomain.co.uk
   ```
2. Run **`update.bat`**. The first time, it installs Cloudflare's connector (click *Yes* if Windows asks). From
   then on, remote access starts and stops with the app.
3. Open `https://score.yourdomain.co.uk/dock` on your phone's mobile data to try it.

### Step 19: Lock it to you (recommended)
Cloudflare dashboard → **Zero Trust → Access → Applications → Add an application → Self-hosted**, with the same
address and a policy **Allow → Emails → your email**. Anyone else is stopped before they even reach the PIN screen.

### Step 20: Friendly offline page
When the PC is off, the address would show a Cloudflare error. To show *Match Control is offline* instead:
1. Cloudflare dashboard → **Compute → Workers & Pages → Create → Create Worker**. Name it `score-offline` and
   **Deploy**.
2. **Edit code**, delete what's there, paste the whole of `cloudflare/offline-worker.js` from the score-overlays
   folder, and **Deploy**.
3. In the Worker: **Settings → Domains & Routes → Add → Route**: your domain, route `score.yourdomain.co.uk/*`,
   failure mode **Fail open**. **Add route**.

---

## Moving to a new PC

Already set up on another PC? Do Part 1 on the new PC and double-click **`setup-obs.bat`** (it installs and sets up
both OBS), then on the **old** PC export everything: in the dock,
**Settings → General → Match & data → ⬇ Export settings**. Copy that file across (USB stick, email, cloud drive). On the
**new** PC: **Settings → General → Match & data → ⬆ Import settings…**, pick the file and press **Import**. Your teams,
badges, theme, options, replay settings, the match and remote access come across. Run **`update.bat`** once more so
it installs Cloudflare's connector on the new PC. The PIN isn't in the file, so set it again (step 4); `setup-obs.bat` sets the
OBS passwords. Keep the file private, as it contains the remote-access key, and only run the score server on
one PC at a time.

## Every match after this

1. Start OBS (and the Replay OBS, with **Start Replay Buffer**).
2. Double-click **`update.bat`** and leave the Score Overlays window open.
3. Follow [MATCHDAY.md](MATCHDAY.md).

When you're done, close the Score Overlays window and answer **Yes**. Everything is saved for next time.

## If something isn't working

- **Start with the pre-match check** (Settings → General). It names the problem and the fix.
- **Dock says DISCONNECTED:** the Score Overlays window isn't open. Run `update.bat`.
- **"ANOTHER PROGRAM IS USING PORT" in the window:** pick another `PORT` in `.env` (e.g. 3090), restart, and change
  `3080` to the new number in OBS's Browser Source and dock.
- **The remote address shows "Bad gateway":** in Cloudflare, the hostname's URL must be `127.0.0.1:3080` with type
  HTTP.
- **Anything else:** take a screenshot of the Score Overlays window and send it to whoever looks after the system.
