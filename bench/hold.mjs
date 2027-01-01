// Does a locked number hold still? Replays the minute-long songs from
// build-long.mjs and compares every locked reading with the beats themselves.
//
//   node bench/hold.mjs [--engine other-engine.ts] [--show]

import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NEURAL_FPS, tempoFromBeatLogits } from "../app/neural-beats.ts";

const DIR = fileURLToPath(new URL(`./local/${process.env.BENCH_LONG ?? "long"}/`, import.meta.url));
const RATE = 44100;
const args = process.argv.slice(2);
const engine = await import(pathToFileURL(resolve(args.includes("--engine")
  ? args[args.indexOf("--engine") + 1]
  : fileURLToPath(new URL("../app/tempo-engine.ts", import.meta.url)))));
if (process.env.BENCH_TUNING) Object.assign(engine.TEMPO_TUNING, JSON.parse(process.env.BENCH_TUNING));
const { createOnsetDetector, LiveTempoTracker, ONSET_HOP, ANALYSIS_SECONDS } = engine;
const fps = RATE / ONSET_HOP;

/** The song's own tempo over the 20 s up to `t`, or null where it is unclear. */
function truthAt(reference, t) {
  const end = Math.round(t * NEURAL_FPS);
  const beats = tempoFromBeatLogits(Float32Array.from(reference.slice(Math.max(0, end - 20 * NEURAL_FPS), end)));
  return beats && beats.confidence >= 0.85 ? beats.bpm : null;
}

const rows = [];
for (const file of readdirSync(DIR).filter((n) => /^\d+\.json$/.test(n)).sort((a, b) => parseInt(a) - parseInt(b))) {
  const item = JSON.parse(readFileSync(DIR + file, "utf8"));
  const bytes = readFileSync(`${DIR}${item.index}.pcm`);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const push = createOnsetDetector(RATE, ONSET_HOP);
  const tracker = new LiveTempoTracker(fps);
  const shown = [];
  let frames = 0;
  let nextRead = ANALYSIS_SECONDS;
  let nextNeural = 3;
  let locked = false;
  for (const v of pcm) {
    const frame = push(v / 32767);
    if (!frame) continue;
    tracker.push(frame[0], frame[1], frame.slice(2));
    frames += 1;
    const t = frames / fps;
    if (t >= nextNeural + 0.5) {
      // As in the app: every second until there is a lock, then every four.
      if (item.neural[nextNeural]) tracker.setNeural(tempoFromBeatLogits(Float32Array.from(item.neural[nextNeural])));
      nextNeural += locked ? 4 - (nextNeural % 2) : 1;
    }
    if (t < nextRead) continue;
    nextRead += ANALYSIS_SECONDS;
    const r = tracker.analyze();
    locked = r.locked;
    if (r.locked) shown.push([t, r.bpm, truthAt(item.reference, t), r.exactBpm]);
  }
  let changes = 0;
  shown.forEach(([, bpm], i) => { if (i && bpm !== shown[i - 1][1]) changes += 1; });
  const errors = shown.filter((s) => s[2]).map(([, bpm, truth]) => {
    const m = [0.25, 0.5, 1, 2, 4].reduce((a, b) => (Math.abs(Math.log(bpm / truth / b)) < Math.abs(Math.log(bpm / truth / a)) ? b : a));
    return Math.abs(bpm / m - truth);
  });
  const minutes = shown.length * ANALYSIS_SECONDS / 60;
  rows.push({ item, shown, changes, minutes, errors });
}
for (const { item, shown, changes, errors } of args.includes("--show") ? rows : []) {
  const steps = shown.filter((s, i) => !i || s[1] !== shown[i - 1][1]).map((s) => `${s[0].toFixed(0)}s:${s[1]}(${s[2]?.toFixed(1) ?? "?"})`);
  console.log(`${String(changes).padStart(3)} ${basename(item.path).slice(0, 34).padEnd(34)} ${item.room ? "room " : "clean"} off>1.5 ${errors.length ? Math.round(100 * errors.filter((e) => e > 1.5).length / errors.length) : "-"}% | ${steps.join(" ")}`);
}
const minutes = rows.reduce((s, r) => s + r.minutes, 0);
const errors = rows.flatMap((r) => r.errors).sort((a, b) => a - b);
const share = (max) => `${Math.round((100 * errors.filter((e) => e <= max).length) / errors.length)}%`;
console.log(`${rows.length} songs, locked ${minutes.toFixed(1)} min. Number changes: ${(rows.reduce((s, r) => s + r.changes, 0) / minutes).toFixed(1)} a minute. Within 1 BPM of the beats ${share(1)}, 1.5 ${share(1.5)}, 3 ${share(3)}`);
