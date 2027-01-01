# BPM Reader

Find the tempo of any song. Tap along, or let the microphone listen.

**[Open the live app](https://bpm-ten.vercel.app/)**

The plan and what was measured are in `ROADMAP.md`.

## Run locally

```bash
npm install
npm run dev
```

## Validate

```bash
npm run lint
npm test
```

## Stack

React · TypeScript · Next.js · Vinext · Vite · Web Audio · WebGL 2

## Installing it on a phone

BPM Reader can be added to a home screen and works with no connection. How it works, what was checked and what an iPhone does not allow: `INSTALL.md`. If `public/models` or `public/ort` changes, change `MIC_CACHE` in `public/sw.js`.
