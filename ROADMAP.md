# Tap Sabbath: roadmap and plan

A fork of `bpm-v2` (Tap BPM), taken at `db16572` on 2026-12-29. The live app at bpm-ten.vercel.app stays as it is while this is built.

## Status

- **Now:** the tempo engine is rebuilt (2026-12-31): fewer wrong locks, faster, 40 to 240 BPM. Numbers and limits in `bench/REPORT.md`. Live. A locked number also holds still on hand-played songs. A second pass that slows the last creeping is live too (`95fddd3`).
- **Address:** tapsabbath.app since 2027-01-01 (www redirects to it). bpm-ten.vercel.app keeps working and must not redirect, so apps installed from it do not break.
- **Live since 2027-01-01:** full install support (`8490262`): an Install app button, iPhone launch images, offline mic, updates without reinstalling, mic recovery. See `INSTALL.md`.
- **Live since 2026-12-31:** the design pass (`866baf5`). See `DESIGN.md`.
- **Done before:** Phases 1 to 3 (2026-12-29): the name, design system, new tap math and large spectrum.
- **Released:** it replaces the old app at bpm-ten.vercel.app. Nate chose to go live before the phone check.
- **Phone check:** done by Nate on his iPhone (2027-01-01), all five steps in `INSTALL.md` work.
- **Next:** nothing planned.
- **Blocked:** nothing.
- **Last reviewed:** 2027-01-01

## What changes and what stays

| Part | Plan |
|---|---|
| Signal-9-Live logo | Removed. The name is real text: "BPM Reader" at first, "Tap Sabbath" since 2027-01-01. |
| Look | Rebuilt on Nate's design system, portfolio theme. |
| Tap for BPM | Stays, same gesture. New math, honest readout, stricter lock. |
| Mic mode BPM engine | Stayed in Phases 1 to 3. Rebuilt 2026-12-31. |
| Mic mode screen | Gets a large live spectrum. |
| Tempo range, theme and reset buttons | Stay, restyled. The theme button steps through five looks: white, paper, aqua (blue on black), splash (black on blue) and neon. White, paper and neon come from Nah DJ. Aqua and splash use Pantone 14-4812 TCX Aqua Splash, `#86ced1`, and took the place of red on 2027-01-01. |

## Phase 1: Name and design system (done 2026-12-29)

`check_code` went from 67 to fix to clean. Checked at 375x812, 812x375 and 1280x800: taps at 120 locked on 120, and a test signal at 174 locked on 174 in mic mode. Not checked on a real phone, which is Phase 4.

**Plan**
1. Install, run the tests and both builds, and give the fork its own dev port. This is the baseline.
2. Replace the logo image with "BPM Reader" in text. Update the page title, labels, favicon and the two tests that look for "Tap BPM". Delete `s9-logo.svg`.
3. Copy in the design system files: `tokens.css`, `components.css`, `additions.css`.
4. Move the screen onto tokens: colors, type, spacing, corners and timing. Helvetica Neue replaces Instrument Sans, with Inter as the fallback.
5. Go from four themes to two: dark (default) and light. The orange themes go, because the system allows one accent.
6. Swap the hand-drawn icons for Lucide, and bring back the visible keyboard focus ring.
7. Remove the old Figma node ids and the leftover starter files that nothing uses.

**Done when**
- "Signal 9" appears nowhere in the app, page title or files served.
- `check_code` has nothing to fix. The current app has 67 items to fix and 8 to look at.
- Dark and light both work at 375px and on desktop, with every button at least 44px.
- Tap and mic mode behave as they did before.

## Phase 2: Better tap tuning (done 2026-12-29)

The math is in `app/tap-tempo.ts`, with 11 tests. `node bench/sim/tap.mjs` runs that code against the old math. With taps about 20 ms off the beat:

- 16 taps: average error 0.2 BPM at 128 (was 1.0) and 0.5 at 174 (was 1.8).
- One missed tap at 128: 0.4 BPM off (was 18.3).
- First locks 2 BPM or more off: 0.5% at 128 (was 33%) and 0.5% at 174 (was 62%). The lock comes after about 11 and 17 taps.

Three things the plan missed, found in the simulation and fixed:

- A song only a few BPM away kept the old lock for 30 taps. Now a 6 BPM change releases it after about 4 taps, and a 3 BPM change after about 7.
- A late first tap blocked the lock.
- Very ragged tapping could lock on a wrong number, because the bad taps were left out. Wrong locks there are now under 1%.

Limits: a tapper who drifts off the beat still gets a first lock 2 BPM or more off about 4% of the time. Simulated taps only, so real fingers are a Phase 4 check.

The original plan:

**What is wrong today** (from `app/page.tsx`)
- **The early digits are not real.** The screen shows "1XX" and then "12X" whatever you tap. At 87 BPM it still says "12X". The true number stays hidden until the lock.
- **One missed tap ruins the reading.** The gap counts as one long beat.
- **More taps do not help.** Only the last six gaps are averaged, and that average depends on just the first and last tap.
- **It locks too easily.** Lock means six taps with gaps within about 7% of each other.
- **Tap times are taken late.** They are read when the app gets round to the tap, not when the finger landed.

**Plan**
1. Move the tap math into its own file, `app/tap-tempo.ts`, with tests.
2. Use the time the browser recorded for the touch or key press.
3. Fit a straight line through up to 32 taps, so every tap improves the answer.
4. Count a skipped beat as a skipped beat, and ignore a double tap or one stray tap.
5. Show the real number from the second tap, with a clear "measuring" state until it settles.
6. Lock only after eight taps and when the likely error is under 1 BPM. Release the lock when the taps clearly move to a new tempo.
7. Show one decimal once the error is small enough to justify it.
8. Use the same math for the taps that steer mic mode.

**Simulated results** (`node bench/sim/tap.mjs`, 20,000 runs each, taps off by about 20 ms)

| Average error in BPM | Now | New math |
|---|---|---|
| 8 taps at 128 | 1.0 | 0.7 |
| 16 taps at 128 | 1.0 | 0.2 |
| 16 taps at 174 | 1.9 | 0.4 |
| 12 beats at 128 with one missed | 18.3 | 0.4 |

Today the first lock is 2 BPM or more off in 34% of runs at 128, and in 61% at 174. With four taps the new math is no better: that is the limit of the taps, so the screen has to say it is still measuring.

The stricter lock costs a few taps at fast tempos. With the same 20 ms taps it locks after about 8 taps at 90 BPM, 11 at 128 and 17 at 174, and under 1% of first locks are 2 BPM or more off.

**Done when**
- The simulation gives the numbers above with the real app code.
- At 90, 128 and 174, fewer than 1% of first locks are 2 BPM or more off with taps 20 ms out, and the lock comes within about 20 taps.
- Tests cover a missed tap, a double tap, a stray tap, a tempo change and a restart after a pause.

## Phase 3: Large spectrum in mic mode (done 2026-12-29)

The levels are worked out in `app/spectrum.ts` (6 tests) and drawn by `app/spectrum-canvas.ts`.

- Test tones at 60, 250, 1k, 4k and 12k light the right bars.
- 60 frames a second on the Mac with a real track playing, no frame over 25 ms (headless Chrome 159, 1280x800).
- The tempo benchmark (`node bench/run.mjs --range`) gives the same numbers as before.
- 12 real tracks fill the bars evenly from low to high, clean and through the simulated phone mic, so no tone correction was needed.

Fixed on the way: since Phase 1, light mode was black in Chrome versions that draw the ripple natively. The ripple looked for the page background on a class Phase 1 had renamed. Check visual changes in real Chrome, not only the app's browser pane.

**No more lag (2026-12-29).** The bars trailed the music. The browser's analyser weighs the middle of its window most, so a kick took about 44 ms to reach 90% of its height, plus the wait for the next frame. `app/fast-spectrum.ts` now does the analysis with windows that peak on the newest sound: about 10 ms for the lows and 4 ms for the rest. Bars jump straight up with no smoothing. The beat lift (step 5 below) is gone, because it followed a predicted beat and could land late.

**Less lag again (2026-12-30).** Chrome's Web Audio holds mic sound for another 10 to 15 ms, so `app/mic-samples.ts` reads the mic's own chunks where the browser allows it (Chrome; Safari still uses Web Audio). In a full browser run a low bar starts 21 ms after the sound, against 33 ms through Web Audio. The peak lines are gone and bars fall about twice as fast, because anything that lingers looks late. That replaces step 3 below.

The original plan:

**Layout.** In mic mode the record gives way to the spectrum. The BPM number and lock state sit above it. The spectrum runs the full width and takes about 45% of the screen height. The buttons stay at the bottom. Tapping anywhere, spectrum included, still steers the reading. Tap mode keeps the record.

```
 BPM Reader
 174.0
 BPM LOCKED
 ▂▅█▇▅▃▅▆▄▃▅▃▂▃▂▁▂▁   full width, about 45% of the height
 60   250   1k   4k   12k
 theme   mic   range   reset
```

**Plan**
1. Draw on one canvas in place of today's 24 small bars: about 48 bars on a phone and 96 on a desktop, from 40 Hz to 16 kHz.
2. Read the lows with a finer analysis. Today each step is about 23 Hz wide, too coarse to separate kick from bass. The plan is about 6 Hz for the lows and the current fast one for the rest.
3. Bars rise fast and fall slowly, with a thin peak line that holds and then drops.
4. Set the level automatically, so a quiet room and a loud booth both fill the display.
5. Mark the beat with a short lift in the low bars, only when the app has a steady beat.
6. Label the frequencies: 60, 250, 1k, 4k, 12k.
7. Cover every state: opening the mic, no signal, listening, locked, mic blocked.
8. Keep it outside the tap ripple effect, so it does not force that effect to redraw every frame.
9. With reduced motion on, update slowly and drop the peaks and beat lift.

The design system has no live spectrum. This is a new part, built from its tokens in one color (`--chart-main`). If it works well it can be added to the system.

**Done when**
- Test tones at 60, 250, 1k, 4k and 12k light the right bars.
- It holds 60 frames a second on the Mac, and the phone result is measured in Phase 4.
- The tempo benchmark gives the same accuracy as before the change.

## Tap animation rebuilt (2026-12-29)

Nate tried two versions and kept the water. The first one, from `bpm-v2`, bent the whole page, number included, and only ran in recent Chrome.

- One hit per tap: the record gives and springs back in 220 ms, and a wave spreads from the finger and bends the record like liquid. Text and buttons never bend.
- `app/water-canvas.ts` draws the record in a shader from its shape, so it needs no copy of the page and runs in Chrome and Safari's engine. The bend is capped, so fast taps do not pile up. `BEND` sets how much it wobbles.
- The number never moves. The lock gets the one big moment: the ring fills in with a single pulse.
- In mic mode the low bars carry the beat, so the number no longer pulses.
- It uses the browser's own animations (`app/tap-motion.ts`). GSAP, the canvas ripple and its screenshot library are gone.
- Without WebGL 2 a soft light ripple shows instead. It is the one gradient in the app. The design system has none, so this is a deliberate exception.

## Phase 4: Phone check and release

1. Try it on Nate's phone with real music: tap accuracy, spectrum smoothness, time to lock.
2. Fix what that shows.
3. It replaces the live app (Nate, 2026-12-29), from `bpm-v2` `main`, so existing links keep working and there is one app to look after. The last version before it is `511cf41`.
4. Every later deploy still needs Nate's go.

## Defaults chosen, easy to change

- **Theme:** portfolio, the system's base: black page, white text. It is closest to the current look. Loop Wall (pink accent) is the alternative made for performance tools, but it has no light mode.
- **Order:** look, then tap, then spectrum, so the spectrum is built once in the final style.
- **Not included:** gig log, rekordbox label testing, and changes to the mic BPM engine.

## Rules for this repo

- Pushing `main` deploys production. Ask Nate first, every time.
- Local track lists stay in `bench/local/`, which git ignores.
