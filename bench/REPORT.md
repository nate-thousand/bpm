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

<!-- results -->

Tempo benchmark · 2026-11-28 · 60s

| Set | Runs | Exact (±1 BPM) | Exact, DJ octave | Right up to octave | Octave errors (½×, 2×) | Meter errors (⅔×, 3⁄2×, ¾×) | Locked on a wrong value | No reading | Median time to right answer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Synthetic · clean | 11 | 64% | 64% | 100% | 36% | 0% | 36% | 0% | 3.5s |
| Synthetic · phone in room | 11 | 73% | 73% | 100% | 27% | 0% | 18% | 0% | 3.5s |
| Real tracks · clean | 102 | 75% | 37% | 75% | 0% | 1% | 5% | 0% | 6.5s |
| Real tracks · phone in room | 102 | 77% | 37% | 78% | 1% | 2% | 9% | 0% | 5.5s |

Synthetic cases (final display after 20s):

| Case | Truth | Clean | Phone in room | Why it's here |
| --- | --- | --- | --- | --- |
| House (house-124) | 124 | 124 ✓ | 124 ✓ | Four on the floor. The easy case every counter should nail. |
| Techno (techno-132) | 132 | 132 ✓ | 132 ✓ | Relentless kick with a rolling sixteenth bass. |
| Hip-hop (boom-bap-90) | 90 | 90 ✓ | 90 ✓ | Swung hats, kick off the grid, snare on 2 and 4. |
| Trap (trap-140) | 140 | 70 (octave) | 70 (octave) | Half-time feel: snare on 3 only. Most counters say 70. |
| Drum & bass (dnb-174) | 174 | 87 (octave) | 87 (octave) · unlocked | Two-step break at 174. The half-time 87 trap. |
| Breakbeat (breakbeat-136) | 136 | 136 ✓ | 136 ✓ | Syncopated break: kicks and snares rarely land on the beat together. |
| Reggae (reggae-one-drop-75) | 75 | 150 (octave) | 75 ✓ | One drop: kick and rim only on 3, skank on the off-beats. |
| Live rock (rock-drift-118) | 118 | 118 ✓ · unlocked | 118 ✓ | Human drummer: tempo breathes ±1.5% and every hit is up to 12ms off. |
| Downtempo (downtempo-no-kick-96) | 96 | 189 (octave) | 96 ✓ | No kick at all. Shaker, rim and a bass line carry the pulse. |
| Jazz (jazz-swing-160) | 160 | 160 ✓ | 80 (octave) | Ride cymbal and walking bass, no backbeat. Felt at 160 or 80. |
| Mix transition (tempo-change-120-to-128) | 128 | 128 ✓ | 128 ✓ | Plays 120 for 8 seconds, then 128. Measures how fast it re-locks. |

Real tracks by genre, phone in room (34 tracks × 3 clips):

| Set | Runs | Exact (±1 BPM) | Exact, DJ octave | Right up to octave | Octave errors (½×, 2×) | Meter errors (⅔×, 3⁄2×, ¾×) | Locked on a wrong value | No reading | Median time to right answer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Drum & Bass | 90 | 79% | 36% | 79% | 0% | 0% | 9% | 0% | 5.5s |
| Rap & Hip-Hop | 3 | 0% | 0% | 0% | 0% | 67% | 33% | 0% | – |
| Breakbeat | 3 | 100% | 33% | 100% | 0% | 0% | 0% | 0% | 3.5s |
| Jazz | 3 | 67% | 67% | 100% | 33% | 0% | 0% | 0% | 8.7s |
| Dancehall/Ragga/Reggaeton | 3 | 100% | 100% | 100% | 0% | 0% | 0% | 0% | 10.0s |
