// Scores a tempo engine on the wide test set (see build-set.mjs).
//
//   node bench/score.mjs                          # the app's engine
//   node bench/score.mjs --engine old-engine.ts   # any other version
//   node bench/score.mjs --half tune              # only the tuning half
//   node bench/score.mjs --no-neural --show       # list what went wrong
//
// It replays each clip the way the app does and checks every reading, not
// only the last one, because a DJ can look at any moment.

import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { tempoFromBeatLogits } from "../app/neural-beats.ts";

const SET = fileURLToPath(new URL("./local/set/", import.meta.url));
const RATE = 44100;
const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const enginePath = resolve(flag("--engine", fileURLToPath(new URL("../app/tempo-engine.ts", import.meta.url))));

async function work(shard, shards) {
  const engine = await import(pathToFileURL(enginePath));
  const { createOnsetDetector, LiveTempoTracker, ONSET_HOP } = engine;
  if (process.env.BENCH_TUNING) Object.assign(engine.TEMPO_TUNING, JSON.parse(process.env.BENCH_TUNING));
  const fps = RATE / ONSET_HOP;
  const every = engine.ANALYSIS_SECONDS ?? 0.5;
  const results = [];
  const files = readdirSync(SET).filter((n) => /^\d+\.json$/.test(n) && Number.parseInt(n, 10) % shards === shard);
  for (const file of files) {
    const item = JSON.parse(readFileSync(SET + file, "utf8"));
    if (item.dropped || (flag("--half") && item.half !== flag("--half"))) continue;
    if (flag("--group") && !item.group.includes(flag("--group"))) continue;
    for (const condition of ["clean", "room"]) {
      const bytes = readFileSync(`${SET}${item.index}.${condition}.pcm`);
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      const push = createOnsetDetector(RATE, ONSET_HOP);
      const tracker = new LiveTempoTracker(fps);
      const timeline = [];
      let frames = 0;
      let nextRead = every;
      let nextNeural = 3;
      let cost = 0;
      for (let i = 0; i < pcm.length; i += 1) {
        const frame = push(pcm[i] / 32767);
        if (!frame) continue;
        tracker.push(frame[0], frame[1], frame.slice(2));
        frames += 1;
        const t = frames / fps;
        // An answer arrives about half a second after the sound it used.
        if (!args.includes("--no-neural") && t >= nextNeural + 0.5) {
          const beats = item.neural[condition][nextNeural];
          if (beats && (engine.NEURAL_START ?? 4) <= nextNeural && (nextNeural % 2 === 0 || engine.NEURAL_START)) {
            const tempo = tempoFromBeatLogits(Float32Array.from(beats));
            if (engine.NEURAL_START) tracker.setNeural(tempo);
            else if (tempo && tempo.confidence >= 0.6) tracker.setNeural(tempo.bpm);
          }
          nextNeural += 1;
        }
        if (t >= nextRead) {
          nextRead += every;
          const started = performance.now();
          const r = tracker.analyze();
          cost += performance.now() - started;
          timeline.push([t, r.exactBpm, r.locked]);
        }
      }
      results.push({ id: item.id, index: item.index, group: item.group, half: item.half, condition, truth: item.truth, before: item.before ?? (item.changeAt ? 120 : null), changeAt: item.changeAt ?? 0, blend: item.blend ?? 0, octaveFree: item.octaveFree, timeline, cost: cost / timeline.length });
    }
  }
  process.stdout.write(JSON.stringify(results));
}

/** "yes", "octave" (half or double) or "no". */
function judge(bpm, truth, octaveFree) {
  if (bpm == null) return "none";
  if (Math.abs(bpm - truth) <= 0.5) return "yes";
  for (const m of [0.5, 2, 0.25, 4]) {
    if (Math.abs(bpm / m - truth) <= 0.5 * Math.max(1, 1 / m)) return octaveFree ? "yes" : "octave";
  }
  return "no";
}

const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : null);

function measure(r) {
  const settled = r.changeAt + r.blend / 2;
  let lockAt = null;
  let shownWrong = 0;
  let locked = 0;
  let after = 0;
  let jumps = 0;
  let last = null;
  for (const [t, bpm, isLocked] of r.timeline) {
    if (isLocked && last !== null && Math.abs(bpm - last) > 1) jumps += 1;
    if (isLocked) last = bpm;
    if (t < settled) continue;
    after += 1;
    if (!isLocked) continue;
    locked += 1;
    const verdict = r.truth ? judge(bpm, r.truth, r.octaveFree) : "no";
    // Within 5 s of a change the old song may still count.
    const old = r.before && t < settled + 5 && judge(bpm, r.before, true) === "yes";
    if (verdict === "no" && !old) shownWrong += 1;
    if (lockAt === null && verdict !== "no") lockAt = t - r.changeAt;
  }
  const [, bpm, isLocked] = r.timeline.at(-1);
  const verdict = r.truth ? judge(bpm, r.truth, r.octaveFree) : "none";
  return { ...r, final: bpm, isLocked, verdict, lockAt, wrongShare: after ? shownWrong / after : 0, everWrong: shownWrong > 0, lockedShare: after ? locked / after : 0, jumps, error: bpm && verdict === "yes" ? Math.min(...[1, 0.5, 2, 0.25, 4].map((m) => Math.abs(bpm * m - r.truth))) : null };
}

if (flag("--shard")) {
  const [shard, shards] = flag("--shard").split("/").map(Number);
  await work(shard, shards);
} else {
  const shards = Number(flag("--jobs", "6"));
  const outputs = await Promise.all(Array.from({ length: shards }, (_, i) => new Promise((done, fail) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args, "--shard", `${i}/${shards}`], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.on("exit", (code) => (code ? fail(new Error(`part ${i} failed`)) : done(JSON.parse(text))));
  })));
  const all = outputs.flat().map(measure);
  const share = (list, test) => (list.length ? `${Math.round((100 * list.filter(test).length) / list.length)}%` : "-");
  const row = (label, list) => {
    const times = list.map((r) => r.lockAt).filter((v) => v !== null);
    return `| ${[label, list.length, share(list, (r) => r.isLocked && r.verdict === "yes"), share(list, (r) => r.verdict === "yes"), share(list, (r) => r.verdict === "octave"), share(list, (r) => r.isLocked && r.verdict === "octave"), share(list, (r) => r.everWrong), times.length ? `${median(times).toFixed(1)}s` : "-", share(list, (r) => r.lockAt !== null && r.lockAt <= 5), median(list.map((r) => r.error).filter((v) => v !== null))?.toFixed(2) ?? "-"].join(" | ")} |`;
  };
  console.log("| Set | Runs | Locked and right (±0.5) | Right | Half or double | Locked on half or double | Ever locked wrong | Median time to lock | Locked in 5 s | Median error |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const beat = all.filter((r) => r.group !== "no beat");
  for (const condition of ["clean", "room"]) console.log(row(`All · ${condition === "room" ? "phone in room" : "clean"}`, beat.filter((r) => r.condition === condition)));
  for (const h of ["tune", "held-out"]) if (!flag("--half")) console.log(row(`All · ${h}`, beat.filter((r) => r.half === h)));
  for (const group of [...new Set(all.map((r) => r.group))].sort()) console.log(row(group, all.filter((r) => r.group === group)));
  console.log(`\nanalysis ${median(all.map((r) => r.cost)).toFixed(2)} ms each; jumps while locked: ${all.reduce((s, r) => s + r.jumps, 0)}`);
  if (args.includes("--show")) {
    for (const r of all.filter((r) => r.everWrong || (r.verdict !== "yes" && r.group !== "no beat") || !r.isLocked && r.group !== "no beat")) {
      console.log(`${r.everWrong ? "WRONG" : r.verdict.padEnd(5)} ${r.group} ${r.id.split("/").at(-1).slice(0, 50)} [${r.condition}] truth ${r.truth} read ${r.final?.toFixed(1)} ${r.isLocked ? "locked" : ""} lock ${r.lockAt?.toFixed(1)}`);
    }
  }
}
