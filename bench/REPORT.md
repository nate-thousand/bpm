# Tempo benchmark

How well listen mode reads tempo, measured with the same engine the app ships (`app/tempo-engine.ts`). Run it with `npm run bench`.

## What it runs

- **Synthetic genre suite** (`bench/synth.mjs`). Eleven 20-second sketches: easy cases (house, techno), timing that drifts or swings (live rock, boom bap, jazz), rhythms where the strongest hits are not the beat (trap, drum and bass, breakbeat, one-drop reggae, kick-less downtempo), and a 120 to 128 transition.
- **Real tracks** (`bench/local/manifest.json`, gitignored). Built by `npm run bench:import -- <folders>` from files that carry a BPM tag. Three 20-second clips per track, at 30%, 55% and 80% of the way in.
- **Two conditions per clip.** Clean, and "phone in room" (`bench/room.mjs`): bass below 150 Hz rolled off like a phone mic, room reverb, crowd noise about 15 dB under the music, and input gain with soft clipping.

## How it scores

The engine is fed audio exactly as the app would hear it and asked for a reading every half second. The final display after 20 seconds is scored:

- **Exact:** within 1 BPM of the label. This is the DJ bar.
- **Octave error:** off by exactly ½× or 2×. Defensible but not what a DJ wants on screen.
- **Meter error:** off by ⅔×, 3⁄2×, ¾× or 4⁄3×. Always wrong.
- **Locked on a wrong value:** the app says BPM LOCKED and the number is wrong. The worst outcome, since it looks trustworthy.
- **Time to right answer:** from clip start until the display is right and stays right.

## Labels

Real-track labels come from ID3 tags, so they are only as good as whatever tagged the files. Drum and bass and jungle tags under 100 are treated as half time (87 means 174) and both readings count. A label checked by ear is marked `"source": "nate"` in the manifest.

The current real set is 34 tracks, 30 of them drum and bass, so it says a lot about one genre and little about the rest.

## Engine rebuild, before and after (2026-12-31)

580 runs of 24 to 30 seconds: 290 clips, each clean and as a phone in a noisy room hears it. Every reading is checked, not only the last, and "right" means within 0.5 BPM. Run it with `node bench/score.mjs` after `node bench/build-set.mjs`.

| Measure | Before | After |
| --- | --- | --- |
| Locked on the right tempo at the end, clean | 71% | 80% |
| Locked on the right tempo at the end, phone in room | 72% | 77% |
| Whole songs: locked and right | 86% | 93% |
| Whole songs: locked on a wrong number at any moment | 42% | 16% |
| All clips: locked on a wrong number at any moment | 28% | 11% |
| No beat at all (speech, crowd, hiss): false lock at any moment | 44% | 6% |
| Tempos from 40 to 240 BPM: locked and right | 71% (48 runs) | 95% (40 runs) |
| Hard cuts between songs: wrong at any moment after 5 s | 63% | 29% |
| Median time to lock | 6.0 s | 4.8 s clean, 5.0 s in a room |
| Locked within 5 s | 32 to 35% | 43 to 48% |
| Median error when right | 0.04 BPM | 0.01 BPM |
| One analysis | 36 ms with the Mac busy | 2 to 5 ms |

Clips held out from tuning: 80% locked and right (was 70%), 12% wrong at any moment (was 27%).

In the app, Chrome 159 on the Mac: first lock after 3.8 s on a real track, 60 frames a second, main thread 3.6% busy, taps handled and drawn in about 3 ms, no audio contexts or workers left after 20 quick starts and stops. WebKit (Safari's engine) also locks after 3.8 s, neural tracker included. Firefox was not tested. An hour of sound through the engine: no slowdown (2.1 to 2.4 ms per analysis) and no memory growth.

**What changed**

- A lock needs two unrelated methods to agree: hits that repeat (`app/periodicity.ts`) and the neural beat tracker. The repeats can also lock alone when they are very clear for 2.5 s.
- The neural tracker was believed from 60% confidence. Under 90% it is mostly wrong, so it is now ignored there. Its answer is also dropped when a song change bends the beats.
- The range is 40 to 240 BPM (was 60 to 200).
- Quiet sound is turned up before hits are looked for.
- No number shows until it is locked. A number in doubt turns grey and goes after 6 s.
- The neural tracker runs every second until there is a lock, then every four, and never more than about 40% of the time on a slow phone.

**What the numbers do not say**

- The reference tempos of whole songs were worked out offline by the same neural model and a second method that had to agree within 0.4%. Songs where they did not agree were left out, so those were probably the hard ones.
- "Before" was replayed with the new code that turns neural beats into a tempo, so the old engine did slightly better here than it did in the app.
- Everything is played back from files. No real phone, room or mic was used.

**Known limits**

- Half or double time: 11% of runs lock on it, mostly bare percussion loops, half-time trap and slow brushes. The range button or four taps settle it.
- Loose live drums move by more than 0.5 BPM on their own, and most of the remaining wrong moments are that.
- After a song change the right number takes about 6 s after a cut and 9 s in a blend.
- Synth and piano loops with no drums usually stay on "listening". The old engine often locked on a wrong number there.
- Until the 21 MB neural model has loaded for the first time, fewer songs lock.

## Holding still on hand-played songs (2026-12-31)

A live drummer pushes and pulls. On the clip that showed it, four beats at a time run from 127.6 to 131.4 BPM while 32 at a time stay within 129.5 to 129.9. The app followed every push. Now, when the latest beats keep straying from the last 10 seconds, the number is a slow average. Programmed music still follows at once.

A minute each of 24 real songs (`node bench/hold.mjs` after `node bench/build-long.mjs`). 11 of them were first played after the tuning was done:

| Measure | Before | After |
| --- | --- | --- |
| Times the locked number changes, per minute | 2.5 | 1.0 |
| Within 1 BPM of the song's last 20 s | 98% | 95% |
| Within 1.5 BPM | 99% | 97% |

On the 580 runs above: whole songs locked and right 93% to 96%, whole songs ever wrong 16% to 11%, all clips ever wrong 11% to 9%.

The cost: a band that really speeds up is followed more slowly (102 to 105 BPM over 20 s can run more than 1.5 BPM behind, never more than 3), and a 1% pitch move on programmed drums is right after 9 s, not 7. Moves of 1.5% and up are as fast as before.

**Second pass, same day.** Longer runs in the browser still crept 128, 129, 130 and could step back. On hand-played songs the number on screen now changes only after the average has been 0.9 BPM or more away from it for 4 s. Moves over 2.5%, and new paces the tracker detects, still show at once.

| Measure | Before | After |
| --- | --- | --- |
| Changes per minute, the 24 songs | 1.0 | 0.7 |
| Changes per minute, 12 unseen songs and 4 loops of the clip | 0.8 | 0.5 |
| Within 1 BPM, the 24 songs / the 16 | 95% / 92% | 94% / 91% |
| Changes in 55 s of the clip, in the browser | 3, 2, 5 | 1, 1, 1, 1 |

The cost: when the first number is a little off, it is corrected at about 19 s, not 14. Pitch moves on programmed drums show as fast as before. The settings were compared on both sets, so neither is fully unseen now.

The second set: `BENCH_LONG=long2 BENCH_SONGS=12 BENCH_FROM=0.5 node bench/build-long.mjs`, then `BENCH_LONG=long2 node bench/hold.mjs`.

<!-- results -->

Tempo benchmark · range set by DJ · 2026-11-28 · 170s

| Set | Runs | Exact (±1 BPM) | Exact, DJ octave | Right up to octave | Octave errors (½×, 2×) | Meter errors (⅔×, 3⁄2×, ¾×) | Locked | Locked on a wrong value | No reading | Median time to right answer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic · clean | 11 | 100% | 100% | 100% | 0% | 0% | 73% | 0% | 0% | 3.5s |
| Synthetic · phone in room | 11 | 100% | 100% | 100% | 0% | 0% | 82% | 0% | 0% | 3.5s |
| Real tracks · clean | 102 | 79% | 79% | 81% | 2% | 1% | 39% | 0% | 0% | 8.0s |
| Real tracks · phone in room | 102 | 79% | 79% | 79% | 0% | 2% | 49% | 0% | 0% | 5.5s |

Synthetic cases (final display after 20s):

| Case | Truth | Clean | Phone in room | Why it's here |
| --- | --- | --- | --- | --- |
| House (house-124) | 124 | 124 ✓ · unlocked | 124 ✓ · unlocked | Four on the floor. The easy case every counter should nail. |
| Techno (techno-132) | 132 | 132 ✓ | 132 ✓ | Relentless kick with a rolling sixteenth bass. |
| Hip-hop (boom-bap-90) | 90 | 90 ✓ | 90 ✓ | Swung hats, kick off the grid, snare on 2 and 4. |
| Trap (trap-140) | 140 | 140 ✓ | 140 ✓ | Half-time feel: snare on 3 only. Most counters say 70. |
| Drum & bass (dnb-174) | 174 | 174 ✓ | 174 ✓ | Two-step break at 174. The half-time 87 trap. |
| Breakbeat (breakbeat-136) | 136 | 136 ✓ | 136 ✓ | Syncopated break: kicks and snares rarely land on the beat together. |
| Reggae (reggae-one-drop-75) | 75 | 75 ✓ | 75 ✓ | One drop: kick and rim only on 3, skank on the off-beats. |
| Live rock (rock-drift-118) | 118 | 118 ✓ · unlocked | 118 ✓ · unlocked | Human drummer: tempo breathes ±1.5% and every hit is up to 12ms off. |
| Downtempo (downtempo-no-kick-96) | 96 | 96 ✓ · unlocked | 96 ✓ | No kick at all. Shaker, rim and a bass line carry the pulse. |
| Jazz (jazz-swing-160) | 160 | 160 ✓ | 161 ✓ | Ride cymbal and walking bass, no backbeat. Felt at 160 or 80. |
| Mix transition (tempo-change-120-to-128) | 128 | 128 ✓ | 128 ✓ | Plays 120 for 8 seconds, then 128. Measures how fast it re-locks. |

Real tracks by genre, phone in room (34 tracks × 3 clips):

| Set | Runs | Exact (±1 BPM) | Exact, DJ octave | Right up to octave | Octave errors (½×, 2×) | Meter errors (⅔×, 3⁄2×, ¾×) | Locked | Locked on a wrong value | No reading | Median time to right answer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Drum & Bass | 90 | 79% | 79% | 79% | 0% | 1% | 47% | 0% | 0% | 5.5s |
| Rap & Hip-Hop | 3 | 33% | 33% | 33% | 0% | 33% | 0% | 0% | 0% | 9.0s |
| Breakbeat | 3 | 100% | 100% | 100% | 0% | 0% | 100% | 0% | 0% | 3.5s |
| Jazz | 3 | 100% | 100% | 100% | 0% | 0% | 67% | 0% | 0% | 11.5s |
| Dancehall/Ragga/Reggaeton | 3 | 100% | 100% | 100% | 0% | 0% | 100% | 0% | 0% | 3.5s |
