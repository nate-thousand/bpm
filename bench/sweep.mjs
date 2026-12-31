// More synthetic cases: every tempo from 40 to 240, records that wobble, loose
// live drumming, cross rhythms, quiet and clipped input, and sounds with no
// beat at all. Rendered the same way every time.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAMPLE_RATE, render, steady, swing, k, s, h, oh, sh, rm, b, st } from "./synth.mjs";

const SECONDS = 24;
const eighths = Array.from({ length: 8 }, (_, i) => i * 0.5);

const PATTERNS = {
  house: () => [...[0, 1, 2, 3].map((x) => [x, k()]), ...[0.5, 1.5, 2.5, 3.5].map((x) => [x, oh()]), [1, s(0.5)], [3, s(0.5)], [0.5, b(55)], [2.5, b(65)]],
  disco: () => [...[0, 1, 2, 3].map((x) => [x, k()]), [1, s()], [3, s()], ...Array.from({ length: 16 }, (_, i) => [i / 4, h(i % 4 === 2 ? 1 : 0.5)]), ...[0, 1, 2, 3].flatMap((x) => [[x, b(49, 0.3, 0.2)], [x + 0.5, b(98, 0.3, 0.2)]])],
  backbeat: () => [[0, k()], [2, k()], [2.5, k(0.7)], [1, s()], [3, s()], ...eighths.map((x) => [x, h(0.7)]), [0, b(41, 0.4)], [2, b(49, 0.4)]],
  funk: (bar) => [[0, k()], [0.75, k(0.7)], [2.5, k(0.9)], ...(bar % 2 ? [[1.75, k(0.6)]] : []), [1, s()], [3, s()], [1.75, s(0.25)], [2.25, s(0.25)], [3.75, s(0.3)], ...Array.from({ length: 16 }, (_, i) => [i / 4, h(i % 2 ? 0.35 : 0.7)]), [0, b(49, 0.4, 0.2)], [0.75, b(58, 0.35, 0.15)], [2.5, b(65, 0.35, 0.2)], [3.25, b(73, 0.3, 0.15)]],
  soulBallad: () => [[0, k()], [2, k(0.9)], [1, s(0.8)], [3, s(0.8)], ...eighths.map((x) => [x, h(0.5)]), [0, b(41, 0.4, 0.9)], [2, b(55, 0.4, 0.9)], [1, st(262, 0.08)], [3, st(262, 0.08)]],
  steppers: () => [...[0, 1, 2, 3].map((x) => [x, k()]), [2, rm()], ...[0.5, 1.5, 2.5, 3.5].map((x) => [x, st(220)]), [0, b(55, 0.4, 0.5)], [1.5, b(49, 0.35, 0.3)]],
  threeTwoClave: () => [[0, k(0.8)], [2, k(0.8)], ...[0, 0.75, 1.5, 2.5, 3].map((x) => [x, rm(1.2)]), ...eighths.map((x) => [x, sh()]), ...[0.5, 1.5, 2.5, 3.5].map((x) => [x, h(0.7)]), [1.5, b(55, 0.35)], [3, b(65, 0.35)]],
  threeOverFour: () => [[0, k()], [1, k(0.8)], [2, k()], [3, k(0.8)], [1, s(0.7)], [3, s(0.7)], ...Array.from({ length: 6 }, (_, i) => [(i * 2) / 3, rm(0.7)]), [0, b(55)]],
  dnb: () => [[0, k()], [2.5, k(0.9)], [1, s()], [3, s()], ...eighths.map((x) => [x, h(0.7)]), [0, b(43.6, 0.45, 0.9)]],
};

/** A small tempo wave, like a record with an off-center hole. */
const wobble = (bpm, percent, seconds = 1.8) => (beat) => {
  const t = (beat - 0.2) * (60 / bpm);
  return t + (percent / 100) * (seconds / (2 * Math.PI)) * Math.sin((2 * Math.PI * t) / seconds);
};
const make = (pattern, bpm, more = {}) => () =>
  render({ seconds: SECONDS, seed: Math.round(bpm * 7), bars: Math.ceil((SECONDS * bpm) / 240) + 1, beatAt: steady(bpm), eventsPerBar: PATTERNS[pattern], ...more });
const scaled = (audio, gain, limit = 1) => () => audio().map((v) => Math.max(-limit, Math.min(limit, v * gain)));

export const SWEEP_CASES = [
  // Each tempo with a rhythm that is really played at it.
  ...[["soulBallad", [40, 45, 50, 55, 60, 66, 72]], ["backbeat", [78, 84, 92, 104, 116.5]], ["house", [112, 118.3, 121.7, 126, 135, 148]], ["dnb", [155, 165, 172, 176.4, 186]], ["steppers", [196, 210, 225, 240]]].flatMap(([p, list]) =>
    list.map((bpm) => ({ id: `${p}-${bpm}`, group: "tempo 40-240", truth: bpm, audio: make(p, bpm) }))),
  ...[["disco", 113], ["disco", 122.4], ["funk", 98], ["funk", 107.5], ["steppers", 138], ["threeTwoClave", 100], ["threeTwoClave", 188], ["threeOverFour", 120], ["threeOverFour", 96]].map(([p, bpm]) => ({ id: `${p}-${bpm}`, group: "cross rhythm", truth: bpm, audio: make(p, bpm) })),
  ...[["backbeat", 93.4, 0.3], ["disco", 117.2, 0.4], ["funk", 102.6, 0.6], ["house", 124.8, 0.3]].map(([p, bpm, w]) => ({ id: `vinyl-${p}-${bpm}`, group: "vinyl", truth: bpm, audio: make(p, bpm, { beatAt: wobble(bpm, w) }) })),
  ...[["backbeat", 88, 14], ["funk", 104, 12], ["backbeat", 121, 18], ["soulBallad", 70, 20]].map(([p, bpm, ms]) => ({ id: `live-${p}-${bpm}`, group: "live", truth: bpm, audio: make(p, bpm, { jitterMs: ms, beatAt: (x) => (x - 0.2) * (60 / bpm) + 0.01 * Math.sin(x / 7) }) })),
  { id: "shuffle-94", group: "live", truth: 94, audio: make("backbeat", 94, { beatAt: swing(94, 0.64), jitterMs: 8 }) },
  ...[["house", 125], ["funk", 101], ["dnb", 174]].flatMap(([p, bpm]) => [
    { id: `quiet40-${p}`, group: "quiet", truth: bpm, audio: scaled(make(p, bpm), 0.01) },
    { id: `quiet54-${p}`, group: "quiet", truth: bpm, audio: scaled(make(p, bpm), 0.002) },
    { id: `clipped-${p}`, group: "clipped", truth: bpm, audio: scaled(make(p, bpm), 8) },
  ]),
];

function noise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296 - 0.5;
  };
}
const fill = (fn) => Float32Array.from({ length: SAMPLE_RATE * SECONDS }, (_, i) => fn(i / SAMPLE_RATE, i));

/** Speech from the Mac's own voices. */
function speech(decode, voice, rate) {
  const dir = mkdtempSync(join(tmpdir(), "bpm-speech-"));
  const file = join(dir, "s.aiff");
  const words = "So we got to the club about ten, and the first band was still setting up. Nobody knew where the sound desk was, which is pretty normal for that place. Anyway, I grabbed a drink and talked to Sam for a while about records. They said the new pressing sounds better than the old one, but I am not sure I agree. What do you think? Did you hear the second side? It gets really quiet in the middle, and then the drums come back in, and everyone turns around at once.";
  const made = spawnSync("say", ["-v", voice, "-r", String(rate), "-o", file, words]);
  if (made.status !== 0) throw new Error(`no voice ${voice}`);
  const audio = decode(file, 0, SECONDS);
  rmSync(dir, { recursive: true, force: true });
  return audio;
}
const several = (parts) => {
  const out = new Float32Array(SAMPLE_RATE * SECONDS);
  parts.forEach((part, n) => {
    for (let i = 0; i < out.length; i += 1) out[i] += 0.5 * part[(i + n * SAMPLE_RATE * 5) % part.length];
  });
  return out;
};

export const NO_BEAT_CASES = [
  { id: "speech-1", audio: (decode) => speech(decode, "Samantha", 180) },
  { id: "speech-2", audio: (decode) => speech(decode, "Daniel", 210) },
  { id: "crowd", audio: (decode) => several([speech(decode, "Samantha", 170), speech(decode, "Daniel", 200), speech(decode, "Karen", 190), speech(decode, "Moira", 215)]) },
  { id: "hiss", audio: () => { const r = noise(3); return fill(() => 0.1 * r()); } },
  { id: "hum", audio: () => { const r = noise(4); return fill((t) => 0.1 * Math.sin(2 * Math.PI * 60 * t) + 0.05 * Math.sin(2 * Math.PI * 180 * t) + 0.004 * r()); } },
  { id: "pad", audio: () => { const r = noise(5); return fill((t) => (0.1 + 0.05 * Math.sin(t * 1.3)) * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t)) + 0.002 * r()); } },
  { id: "random-knocks", audio: () => { const r = noise(6); let next = 0.3; let from = 0; return fill((t) => { if (t >= next) { from = next; next += 0.15 + Math.abs(r()) * 2.2; } const age = t - from; return 0.5 * Math.exp(-age * 40) * Math.sin(2 * Math.PI * 320 * age) + 0.004 * r(); }); } },
  { id: "silence", audio: () => { const r = noise(7); return fill(() => 0.0004 * r()); } },
];
