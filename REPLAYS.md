# Instant replays

A second copy of OBS, the **Replay OBS**, keeps the last 20 seconds of the clean camera. When you press REPLAY, the
app saves that clip and plays it in the main OBS behind a wipe with a **REPLAY** bug, then goes back to live by
itself.

```
Camera / vision mixer ──► Main OBS    stream, graphics, REPLAY scene
Clean camera          ──► Replay OBS  Replay Buffer only
                              ▲
                              └── both controlled by the score server, which the dock talks to
```

**With only one camera**, the main OBS shares it: a **Clean feed** scene (just the camera) goes out through OBS's
Virtual Camera, and the Replay OBS records that. A camera can only be open in one OBS at a time, so this is how both
get a picture. `start.bat` sets it up when it sees one camera, and opens OBS with the Virtual Camera running.

Replays never affect the graphics. If the Replay OBS is closed or something goes wrong, the replay buttons grey out
with the reason, and the scorebug and stream carry on.

## Setting up

**`start.bat` does all of it** (see [SETUP.md](SETUP.md)): the Replay OBS and its Desktop shortcut, the clean
camera, the Replay Buffer, and the REPLAY scene with its **Replay Player** in the main OBS.

Before each match, `start.bat` opens the Replay OBS with its Replay Buffer already running (so does its Desktop
shortcut). It starts hidden in the system tray: its OBS icon by the clock (under the ^ arrow if it isn't showing)
opens the window, and right-clicking it gives Exit. After the match, **Exit** in the Score Overlays window closes both
OBS and Score Overlays in one go. The dots at the top of *Replays* on the Live tab turn green when everything's connected.

On days without replays, untick **Use instant replays** in **Settings → Replays**. The replay buttons are hidden and
the app stops looking for the Replay OBS.

## Using it

| Button | What happens |
|---|---|
| **REPLAY 100%** / **REPLAY 50%** | Plays the last few seconds now, then goes back to live. The clip also goes in the queue. |
| **● MARK** | Saves the clip to the queue without going to air. **Mark as: Goal / Chance / Save…** names it, e.g. *31' Chance - Airdrie* (pick the team after). |
| **+ GOAL**, cards, **Sub** | Each also saves a clip the moment you press it, named from the match: *23' Goal - Ross County - Dan Kerr (1-0)*, *44' Red card - Airdrie - Tom Reid*, *60' Substitution - Ross County - Sam Smith on, Dan Kerr off*. The scorer goes in when you pick them. A goal taken off becomes *23' Disallowed goal - Ross County - Dan Kerr*. Undo straight after removes the clip. |
| **■ ABORT / BACK TO LIVE** | Goes straight back to live, at any point. While a replay is on air it's also in a red bar at the top of the dock. |
| Queue **▶ 100 / ▶ 50**, **✎ ↑ ↓ ✕** | Play, rename, reorder or remove one clip (removing keeps the file). |
| **▶ Play all** | Plays the whole queue in order, then goes back to live. |
| **▶ HT reel / ▶ FT reel** | Plays this match's clips of the kinds ticked in Settings → Replays (goals, disallowed goals, chances and red cards to start with), in match order, with the swipe between them. Each clip says what it is beside REPLAY, e.g. *GOAL · 23' · Dan Kerr*. HT: the first half's clips; FT: the whole match or the second half (a setting). |
| **🔊 Replay sound** | The replay's volume (50% by default). Your live sound keeps playing underneath. |

Pressing a button twice can't break anything, and pressing REPLAY while a replay is on air saves the new clip to
the queue instead.

**Clips** are saved in the `Recordings` folder in the app folder, in a folder for each match (e.g. `2026-11-24 Ross
County v Airdrie`), with the same names as in the queue. Names start with the minute, so the folder reads in match order. They're ready to drop into an editor such as DaVinci
Resolve.

## Settings (Settings → Replays)

- **Replay length** (8 s) and **slow-motion speed** (50%).
- **Stinger:** by default a wipe in the home team's colours plays over the cut, so you don't need a video. Its
  speed can be changed. To use your own stinger video instead, make an OBS *Stinger* transition and choose **OBS
  Stinger transition** here. For the full stinger between clips in *Play all*, also make a scene **REPLAY 2** with a
  media source **Replay Player 2**.
- **Between clips** in Play all: fade (default), full stinger or cut.
- **Clips saved by themselves:** goals, cards and subs (each can be turned off).
- **Half-time and full-time reel:** the kinds of clip that go in, and whether the full-time reel is the whole match or the second half.
- Scene and source names, if yours differ from **REPLAY** and **Replay Player**.

## If something's wrong

Run **Settings → General → Pre-match check**. It checks the Replay OBS, its Replay Buffer, the scene and source
names, the graphics, live sound and disk space, and says how to fix each one. If that doesn't sort it:

| Message | Fix |
|---|---|
| *Replay OBS not connected* | Open the Replay OBS from the Desktop shortcut. If it still won't connect, run `start.bat`. |
| *Replay Buffer is not running* | Close the Replay OBS (right-click its icon by the clock → Exit) and open it again. |
| *Saving the replay timed out* | Check the disk isn't full. |
| You can see the cut behind the wipe | Run `start.bat`: `Match Graphics` must be at the top of both the live and REPLAY scenes. |
| Stuck on the REPLAY scene | Press **ABORT / BACK TO LIVE**, or switch scenes in OBS. |
