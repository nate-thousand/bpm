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

BPM Reader can be added to a home screen and works with no connection. `app/manifest.ts` names the app, `public/sw.js` keeps the offline copy, and `app/register-offline.tsx` turns it on in production builds only. The microphone model is saved the first time someone uses the microphone. If `public/models` or `public/ort` changes, raise `VERSION` in `public/sw.js`.
