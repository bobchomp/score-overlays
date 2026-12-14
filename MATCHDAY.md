# Match day

## Before kick-off (15 minutes before)

1. **Start everything:** plug in the cameras, then double-click **`start.bat`** (or the **Score Overlays** Desktop
   icon). It updates, checks OBS, opens OBS and the Replay OBS, then opens the Score Overlays window. Leave that
   window open all match. If it stops with a question or a ✗, sort that first.
2. **Lineups tab:**
   - Pick home, away and the competition.
   - Change a team's kit colours if they clash.
   - Tick **XI** / **SUB** for each player and pick the captain.
   - Pick the formation (tap two players on the small pitch to swap them).
   - For a two-legged tie, tick it and enter the first-leg score.
   - Click **Start NEW match**.
3. **Settings → General → Pre-match check** must say *All good: ready for kick-off*. Each line says how to fix it.
4. **Optional:** show **Board: KO**, then the lineups, from *Graphics* on the Live tab.

## During the match (Live tab)

| When | Do |
|---|---|
| Kick-off | **▶ KICK OFF (1H)**, and hide the kick-off board. |
| Goal | **+ GOAL**, then pick the scorer (or close the popup and add them later with **Edit**). Disallowed? Press **−** next to it. |
| Card / sub | **Cards & subs** → team → player. Then **▶ Show** under *To show* plays the graphics. |
| Replay | **REPLAY 100%** / **50%** now, or **Mark as…** to save it for later. **■ ABORT** if it goes wrong. |
| Added time | Type the minutes in **Added time** and press Enter. |
| Mistake | **⟲ Undo** or **Ctrl+Z**. Wrong scorer or minute: **Edit** in *Match events*. |
| Half time | **HT**, then **Board: HT**. **▶ Play all** plays the saved replays. |
| Second half | Hide the board, then **▶ START 2ND HALF**. |
| Extra time / penalties | **ET1** / **ET2**. For penalties pick **PEN**, log each kick with **✓ Scored / ✗ Missed**, and show them with **Penalties lower third**. |
| Other scores / league table | **Scores board** or **League table** in *Graphics*. Pages turn by themselves; **⚙** on the green bar picks the leagues. Needs internet. |
| Full time | **FT**, then **Board: FT**. |

## After the match

- Replay clips are in `Recordings\<date> <home> v <away>` in the app folder.
- The full match (if you recorded it in OBS) is in `Recordings\Full matches`, as MKV and MP4.
- **Settings → General → Match & data** has the match report (CSV / JSON).
- Close the Score Overlays window and answer **Yes**. Everything is saved for next time.

## If something goes wrong

- **Dock says DISCONNECTED:** run `start.bat` again. The match comes back as it was, clock included.
- **Graphics missing in OBS:** run the pre-match check. **Refresh overlay in OBS** fixes an out-of-date overlay.
- **Replay buttons greyed out:** the reason is shown above them. Everything else carries on as normal.
