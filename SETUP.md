# Setting up a new PC

About 20 minutes on a Windows 10 or 11 PC with internet. After that, [MATCHDAY.md](MATCHDAY.md) is all you need.

## 1. Download the app

Open **PowerShell** (Start, type PowerShell, Enter), paste this and press Enter:
```
winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements; & "$env:ProgramFiles\Git\cmd\git.exe" clone https://github.com/bobchomp/score-overlays.git "$HOME\Desktop\score-overlays"
```
It installs Git (click *Yes* if Windows asks) and makes a **score-overlays** folder on the Desktop. Downloading with
Git (not as a ZIP) lets the app update itself. You don't need to install Node.js: `start.bat` does that, and keeps
both up to date. If `winget` isn't recognised, install Git from <https://git-scm.com/download/win>, open a new
PowerShell window and run `git clone https://github.com/bobchomp/score-overlays.git "$HOME\Desktop\score-overlays"`.

## 2. Double-click `start.bat`

Plug the cameras in, then double-click **`start.bat`** in the score-overlays folder. On a new laptop it sets everything up, asking as it goes:

- a **PIN** for the dock (4 to 8 digits; everyone who controls the graphics needs it);
- it installs **OBS** if it isn't there (click *Yes* if Windows asks), and makes the **Replay OBS**, a second copy
  for instant replays;
- the recommended **stream and recording settings** for this laptop's graphics card (it lists them; Enter takes them all, or type the numbers of the ones you want);
- your **camera**, **live sound**, the **clean camera** for replays and the **frame rate**. Plug the cameras in first;
  one plugged in while it's asking appears in the list. With only one camera, pick **Share the main OBS camera** for
  the clean feed (it's offered first); OBS is reopened once to finish.

It then opens both OBS and the **Score Overlays** window. It also puts a **Score Overlays** icon and a **Replay OBS**
icon on the Desktop.

From now on, use `start.bat` (or the Desktop icon) every time. It updates the app, checks everything is still set up,
and only asks when something's missing.

## 3. Tell OBS where to stream

In OBS, **Settings → Stream**: pick your service (e.g. YouTube) and paste the stream key. This is the one thing
`start.bat` can't do for you.

## 4. Open the dock

Click **Open the dock** in the Score Overlays window (or go to `http://localhost:3080/dock`) and enter your PIN.
A big browser window on a second screen works best.

## 5. Add your look and teams

- **Settings → Theme:** your club badge, colours, and any on-screen words you want to change.
- **Settings → Teams → + New team:** name, short name (e.g. ROS), badge, manager, colours and squad. The quickest
  way to add a squad is *Paste a squad list*, one player per line: `9 Dan Kerr FWD`.

Teams are kept, so you only do this once per club.

## 6. Check it works

1. **Settings → General → Pre-match check → Run check now.** Fix anything amber or red until it says **All good:
   ready for kick-off**.
2. **Settings → General → Run demo match** plays every graphic. Watch it in OBS, then press **Stop demo**.

That's it. Before each match, follow [MATCHDAY.md](MATCHDAY.md).

---

## Moving from another PC

Do steps 1 to 3 on the new PC. Then, in the dock on the **old** PC, use **Settings → General → Match & data → ⬇
Export settings…** and choose a password. Copy the file across, and on the new PC use **⬆ Import settings…** with
that password. Your teams, badges, theme, options, match and remote access come across. Run `start.bat` once more if you use remote access.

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
3. **Connect the PC.** Add to `.env`, then run `start.bat`:
   ```ini
   CLOUDFLARE_TUNNEL_TOKEN=the token
   PUBLIC_URL=https://score.yourdomain.co.uk
   ```
   Remote access now starts and stops with the app. Each time, `start.bat` asks whether to use it (Enter gives the
   same answer as last time); say no and it stays off until the next start. Through this address, every page needs
   the PIN, even just to see the match.
4. **Lock it to you (recommended).** **Zero Trust → Access → Applications → Add an application → Self-hosted**, same
   address, policy **Allow → Emails → your email**. Anyone else is stopped before the PIN screen.
5. **Offline page (optional).** When the PC is off, the address shows a Cloudflare error. To show *Match Control is
   offline* instead: **Compute → Workers & Pages → Create → Create Worker**, paste in `cloudflare/offline-worker.js`
   and deploy. Then in the Worker, **Settings → Domains & Routes → Add → Route**: `score.yourdomain.co.uk/*`, failure
   mode **Fail open**.

If the address shows "Bad gateway", check the hostname's URL is `127.0.0.1:3080` with type HTTP.
