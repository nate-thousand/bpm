# Tap Sabbath: design notes

Written 2026-12-31 after the design pass. The look comes from Nate's design system. This file says what was decided on top of it, what was checked, and what is still weak.

## Decisions

- **The number leads.** On a phone it is 116 px when tapping and 187 px when listening. On a 1920 px screen it is 194 and 292. Everything else is small and quiet.
- **Helvetica Neue as drawn.** No custom letter spacing anywhere. Numbers use the font's own proportional figures, because its equal-width ones leave a gap after every 1.
- **One layout, three parts.** Name and color on top, the reading in the middle, buttons at the bottom. Each button has a fixed place, so nothing moves when a button appears. A phone on its side puts the record or the spectrum next to the number.
- **The dots are the beat.** They step with your taps, and with the song when the mic has a lock. The moment of each beat comes from the beat tracker, timed on the audio clock. They go dark when the app is not sure.
- **Every state has its own words and a next step.** All of them live in `app/reader-state.ts`. A filled lamp means locked, a ring means not yet, a crossed mic means a mic problem. None depends on color alone.
- **A lock is a clear moment.** The number goes from gray to full strength, the lamp fills, and phones that allow it give a short buzz. A locked number that moves later blinks once.
- **Motion answers something.** A tap, a beat, a lock or a change. Nothing loops for decoration. With reduced motion on, the dots stay dark and nothing animates.
- **Kept as they were:** the record, the water ripple, the color looks, the spectrum, tap anywhere, the name.

## Where values live

Type, space and motion come from `tokens.css`. The app's own values (the four looks, neon colors, sizes, ripple times) sit at the top of `globals.css`. Canvas and script code read them through `app/tokens.ts`, so no value is written twice.

`check_code` is clean on `page.tsx`. On `globals.css` it lists 15 raw colors and 2 gradients. The colors are the looks, which are not in the design system. The gradients draw the neon look.

## What was checked

Local build, sound fed in by script, in Chrome unless noted.

| Check | Result |
|---|---|
| Ten screen sizes, 320x568 to 1920x1080 | Nothing cut off or overlapping, buttons 44 px or more, Listen centered |
| axe, WCAG 2 A and AA rules | No violations: four looks at rest, three while listening (not neon) |
| Keyboard | Tab order, visible focus, Enter starts and stops, Space taps |
| Beat dots against drums at known times | Median within about 20 ms with one to three copies running. With five copies running at once, up to 47 ms early |
| Speed | 60 frames a second, worst frame 18 ms |
| First lock on a real clip | About 4 s in Chrome and WebKit |

Aqua and splash replaced red on 2027-01-01. The blue is 11.8 to 1 against black. Small text is 6 to 1 on aqua and 5.1 to 1 on splash. axe found nothing at rest, tapped or listening.

## Limits

- Not tried on a real phone or with a real mic. Bluetooth and some phone mics add a delay the browser does not always report, so the dots could run late there.
- Dots start with the first sure beat answer, 4 to 11 s after Listen in tests.
- Plain test drums at 126 often read 63 for the first 16 s, then correct. The version before this pass does the same. While it reads 63 the dots step at 63.
- iPhone browsers do not offer the buzz.
- axe finds only part of what WCAG asks for. No screen reader was tried, so this is not a claim of full AA.
- Firefox was not tested.
