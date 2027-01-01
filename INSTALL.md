# Tap Sabbath as an installed app

Written 2026-12-31. How installing, offline use and updates work, what was checked, and what an iPhone does not allow.

## How it works

- **Install app button.** Top right, only on the first screen and only where installing can work. Android and desktop Chrome or Edge open their own install window. iPhone and iPad show four steps, because Apple gives web apps no install window. "Do not show again" and a declined install are remembered. It never appears inside the installed app.
- **Icon.** The record, white on black, with no transparency. 180, 192 and 512 px. It fits inside the circle Android may cut, so the 512 file is also the maskable one.
- **Launch.** iPhones show white unless there is an image of the exact screen size. `public/launch` has one for 13 iPhone sizes, with the record where the app draws it. Make them again with `scripts/launch-images.mjs` when the first screen changes.
- **Offline.** `public/sw.js` saves the page and every build file it needs. The installed app also saves the microphone files (21 MB) about 5 seconds after it opens, unless the phone is set to save data. In a browser tab they are saved on first use.
- **Slow network.** After 1.5 seconds without an answer, the saved page opens.
- **Updates.** A normal start loads the newest version. An app left open looks for one when it comes back after 10 minutes, and reloads only if nothing is going on. Nobody has to install again.
- **Microphone.** After a lock screen, a call or another app, it checks that sound really arrives and opens the mic again if not. If the phone refuses, the screen says MIC PAUSED and a tap carries on.

If the files in `public/models` or `public/ort` change, change `MIC_CACHE` in `public/sw.js`.

## What was checked

On a Mac, with scripts. Chrome unless noted.

| Check | Result |
|---|---|
| Chrome's own install test | No manifest or install errors |
| Install button: offer, accept, decline, next visit | Works, and a decline is remembered |
| iPhone steps at 320, 390 and 844 px wide, and in WebKit | Fits, closes, taps count again after |
| Offline, mic never used before | Taps lock. The mic locks at 128 on a real clip, with the beat tracker |
| Network that takes 6 s | The app opens after 1.5 s |
| Server error | The saved page opens |
| New version while tapping, and while idle | Waits, then reloads by itself |
| Mic ended, muted or silent after the background | Opened again. Refused: a tap brings it back |
| 16 fast finger taps | No zoom, no scrolling. Pinch zoom still works by design |
| Launch image against the app, three sizes, WebKit | Same place within half a point |
| Speed and first lock | 60 frames a second, about 4 s, as before |

## Checked on an iPhone

Nate went through these steps on his iPhone with the live app and reported that it all works (2027-01-01). Repeat them after changes to installing, launch, offline use or the mic:

1. Add it from Safari, and look at the icon and the name.
2. Open it from the home screen: no white flash, no Safari bars, nothing under the Dynamic Island or the home bar.
3. Allow the mic and lock a song.
4. Lock the phone for a few seconds, come back, and see if the mic carries on.
5. Wait 30 seconds, turn on airplane mode, close the app, open it, then tap and listen.

## What an iPhone does not allow

- No install window. Only Share, then Add to Home Screen.
- The home screen app may not share saved files with Safari, so open it once while online.
- The mic stops in the background. It cannot listen with the screen locked.
- iPhone may ask for the mic again on a later start.
- No buzz on taps or locks.
- The launch image is always the black one, also if you picked paper or splash. Sideways starts and iPads have none.
- The status bar stays black in every look. Apple reads that setting only once, and white text would vanish on paper and splash.
- iPhone may clear saved files when space is very low. The next start online brings them back.
