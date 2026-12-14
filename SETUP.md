# Setting up a new PC

About 20 minutes on a Windows 10 or 11 PC with internet. After that, [MATCHDAY.md](MATCHDAY.md) is all you need.

## 1. Install Node.js and Git

Install the **LTS** version of Node.js from <https://nodejs.org> and Git from <https://git-scm.com/download/win>,
with the default options. Restart the PC afterwards.

## 2. Download the app

Open **PowerShell** and run:
```
cd $HOME\Desktop
git clone https://github.com/bobchomp/score-overlays.git
```
This makes a **score-overlays** folder on the Desktop. Downloading with Git (not as a ZIP) lets the app update
itself.

## 3. Start it and choose a PIN

1. Double-click **`update.bat`** in the folder. The first run installs what the app needs and makes a settings file
   called `.env`. Wait until the Score Overlays window says **Running**.
2. Open `.env` in Notepad and set:
   ```ini
   PORT=3080
   CONTROL_PIN=choose-a-pin
   ```
   Some programs already use 3000, the default port, so 3080 is safer. The PIN is 4 to 8 digits; without one, the
   app makes up a new PIN every time it starts.
3. Save, then click **Restart server** in the Score Overlays window.

## 4. Set up OBS

Double-click **`setup-obs.bat`** and answer its questions. It:
- installs OBS if it isn't there, and makes the **Replay OBS** (a second copy for instant replays, with a Desktop
  shortcut);
- turns on OBS's remote control and saves the passwords in `.env`;
- asks for your camera, live sound, the clean camera for replays and the frame rate;
- adds the graphics, the REPLAY scene and the Replay Buffer.

Run it again any time: it only fixes what's missing. The dock can do the scene part too, from **Settings → General
→ Set up OBS…**.

## 5. Open the dock

Click **Open the dock** in the Score Overlays window (or go to `http://localhost:3080/dock`) and enter your PIN.
A big browser window on a second screen works best.

## 6. Add your look and teams

- **Settings → Theme:** your club badge, colours, and any on-screen words you want to change.
- **Settings → Teams → + New team:** name, short name (e.g. ROS), badge, manager, colours and squad. The quickest
  way to add a squad is *Paste a squad list*, one player per line: `9 Dan Kerr FWD`.

Teams are kept, so you only do this once per club.

## 7. Check it works

1. **Settings → General → Pre-match check → Run check now.** Fix anything amber or red until it says **All good:
   ready for kick-off**.
2. **Settings → General → Run demo match** plays every graphic. Watch it in OBS, then press **Stop demo**.

That's it. Before each match, follow [MATCHDAY.md](MATCHDAY.md).

---

## Moving from another PC

Do steps 1 to 4 on the new PC. Then, in the dock on the **old** PC, use **Settings → General → Match & data → ⬇
Export settings…** and choose a password. Copy the file across, and on the new PC use **⬆ Import settings…** with
that password. Your teams, badges, theme, options, match and remote access come across. Run `update.bat` once more if you use remote access.

Only run the server on one PC at a time if you use remote access.

## Phone and tablet (optional)

Open the *From your phone* address shown in the Score Overlays window, on the same Wi-Fi. If it won't load, open
Windows Security → Firewall → *Allow an app through firewall* and tick **Private** for **Node.js**.

## Remote access (optional)

This gives the dock an address that works from anywhere, like `https://score.yourdomain.co.uk/dock`. You need a
domain on a free Cloudflare account. Nothing is opened on your router.

1. **Make the tunnel.** In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels → Create a tunnel →
   Cloudflared**, named `score-overlays`. Don't run their install command; just copy the long token after
   `--token`.
2. **Add an address.** In the tunnel, add a **public hostname**: a subdomain like `score` (one level only), your
   domain, service **HTTP**, URL **`127.0.0.1:3080`**.
3. **Connect the PC.** Add to `.env`, then run `update.bat`:
   ```ini
   CLOUDFLARE_TUNNEL_TOKEN=the token
   PUBLIC_URL=https://score.yourdomain.co.uk
   ```
   Remote access now starts and stops with the app. Through this address, every page needs the PIN, even just to
   see the match.
4. **Lock it to you (recommended).** **Zero Trust → Access → Applications → Add an application → Self-hosted**, same
   address, policy **Allow → Emails → your email**. Anyone else is stopped before the PIN screen.
5. **Offline page (optional).** When the PC is off, the address shows a Cloudflare error. To show *Match Control is
   offline* instead: **Compute → Workers & Pages → Create → Create Worker**, paste in `cloudflare/offline-worker.js`
   and deploy. Then in the Worker, **Settings → Domains & Routes → Add → Route**: `score.yourdomain.co.uk/*`, failure
   mode **Fail open**.

If the address shows "Bad gateway", check the hostname's URL is `127.0.0.1:3080` with type HTTP.
