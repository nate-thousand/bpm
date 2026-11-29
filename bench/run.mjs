// Tempo benchmark. Runs the live engine (the same code the app ships) over
// the synthetic genre suite and, when present, a local manifest of real
// tracks, each clean and through a simulated phone-in-a-room mic.
//
//   node bench/run.mjs                 # synthetic + local (if manifest exists)
//   node bench/run.mjs --suite synth   # synthetic only
//   node bench/run.mjs --suite local --limit 10
//
// Writes bench/local/results.json (gitignored: it names local files) and
// prints a summary. bench/REPORT.md is regenerated from the summary only.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createOnsetDetector,
  LiveTempoTracker,
  ONSET_HOP,
  TEMPO_TUNING,
} from "../app/tempo-engine.ts";
import { phoneInRoom } from "./room.mjs";
import {
  LogMelStream,
  NEURAL_FPS,
  NEURAL_MELS,
  Resampler,
  tempoFromBeatLogits,
} from "../app/neural-beats.ts";
import { SAMPLE_RATE, SYNTH_CASES } from "./synth.mjs";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const LOCAL_DIR = here("./local/");
const MANIFEST = here("./local/manifest.json");
const CLIP_SECONDS = 20;
const CLIP_POSITIONS = [0.3, 0.55, 0.8];
const ANALYSIS_SECONDS = 0.5;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const suite = flag("suite", "all");
const limit = Number(flag("limit", "0")) || Infinity;
const writeReport = !args.includes("--no-report");
// Try a scoring variant without editing the engine:
//   BENCH_TUNING='{"weights":[1,1,0,1]}' node bench/run.mjs --no-report
if (process.env.BENCH_TUNING) {
  Object.assign(TEMPO_TUNING, JSON.parse(process.env.BENCH_TUNING));
}

// ---------- engine run ----------

// --range dj: simulate a DJ who set the mixer-style range for their set
// (the octave-wide range that contains the tempo they want on screen).
const djRange = args.includes("--range");
function rangeFor(truth) {
  if (!djRange) return null;
  return [[70, 140], [90, 180]].find(([lo, hi]) => truth >= lo && truth < hi) ?? null;
}

// --neural: also run the Beat This! model every 2 s, as the app does.
const useNeural = args.includes("--neural");
let neuralSession = null;
let ort = null;
if (useNeural) {
  ort = await import("../node_modules/onnxruntime-web/dist/ort.node.min.mjs");
  ort.env.wasm.numThreads = 1;
  neuralSession = await ort.InferenceSession.create(
    here("../public/models/beat-this-small.onnx"),
  );
}
const NEURAL_EVERY = 2;
const NEURAL_START = 4;
const NEURAL_WINDOW = Math.round(NEURAL_FPS * 10);

async function neuralTempo(mel) {
  const frames = mel.length;
  const output = await neuralSession.run({
    [neuralSession.inputNames[0]]: new ort.Tensor(
      "float32",
      mel.latest(frames),
      [1, frames, NEURAL_MELS],
    ),
  });
  return tempoFromBeatLogits(output.beat.data);
}

async function track(samples, range = null) {
  const fps = SAMPLE_RATE / ONSET_HOP;
  const detector = process.env.BENCH_DETECTOR
    ? JSON.parse(process.env.BENCH_DETECTOR)
    : {};
  const push = createOnsetDetector(
    SAMPLE_RATE,
    ONSET_HOP,
    detector.crossovers,
  );
  const tracker = new LiveTempoTracker(fps);
  tracker.setRange(range);
  const every = Math.round(fps * ANALYSIS_SECONDS);
  const timeline = [];
  let frames = 0;
  const resampler = useNeural ? new Resampler(SAMPLE_RATE) : null;
  const mel = useNeural ? new LogMelStream(NEURAL_WINDOW) : null;
  const block = 2048;
  for (let i = 0; i < samples.length; i += 1) {
    if (useNeural && i % block === 0) {
      mel.push(resampler.process(samples.subarray(i, i + block)));
      const t = i / SAMPLE_RATE;
      const due = Math.floor((t - NEURAL_START) / NEURAL_EVERY);
      const prevDue = Math.floor((t - block / SAMPLE_RATE - NEURAL_START) / NEURAL_EVERY);
      if (t >= NEURAL_START && due !== prevDue) {
        const tempo = await neuralTempo(mel);
        if (tempo && tempo.confidence >= 0.6) tracker.setNeural(tempo.bpm);
      }
    }
    const result = push(samples[i]);
    if (!result) continue;
    tracker.push(result[0], result[1], process.env.BENCH_NO_BANDS ? undefined : result.slice(2));
    frames += 1;
    if (frames % every === 0) {
      const reading = tracker.analyze();
      timeline.push({
        t: frames / fps,
        bpm: reading.bpm,
        exact: reading.exactBpm,
        locked: reading.locked,
      });
    }
  }
  return timeline;
}

// ---------- scoring ----------

const near = (value, target, tolerance) =>
  value != null && Math.abs(value - target) <= tolerance;

function score(timeline, { truth, accept = [truth], from = 0 }) {
  const last = timeline.at(-1) ?? {};
  const exactOk = (entry) =>
    accept.some((target) => near(entry.bpm, target, 1));
  const octaveOk = (entry) =>
    entry.exact != null &&
    [1 / 3, 1 / 2, 1, 2, 3].some((m) =>
      near(entry.exact, truth * m, truth * m * 0.04),
    );

  const meterOk = (entry) =>
    entry.exact != null &&
    [2 / 3, 3 / 2, 3 / 4, 4 / 3].some((m) =>
      near(entry.exact, truth * m, truth * m * 0.03),
    );

  // First moment after `from` from which the display stays right to the end.
  let settled = null;
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    if (timeline[i].t < from) break;
    if (!exactOk(timeline[i])) break;
    settled = timeline[i].t - from;
  }
  const firstLock = timeline.find((entry) => entry.t >= from && entry.locked);

  return {
    final: last.bpm ?? null,
    finalExact: last.exact != null ? Number(last.exact.toFixed(2)) : null,
    locked: Boolean(last.locked),
    exact: exactOk(last),
    // The first accepted value is the one a DJ wants on screen (174, not 87).
    preferred: near(last.bpm, accept[0], 1),
    octave: octaveOk(last),
    octaveError: octaveOk(last) && !exactOk(last),
    meterError: !octaveOk(last) && meterOk(last),
    wrongLock: Boolean(last.locked) && !exactOk(last),
    noReading: last.bpm == null,
    timeToCorrect: settled,
    timeToLock: firstLock ? firstLock.t - from : null,
  };
}

// ---------- sources ----------

function decodeClip(path, start, seconds) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-v", "error", "-ss", String(start), "-t", String(seconds), "-i", path,
      "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-",
    ],
    { maxBuffer: 1024 * 1024 * 64 },
  );
  if (result.status !== 0) throw new Error(String(result.stderr).trim());
  const bytes = result.stdout;
  return new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

async function runCase({ id, group, truth, accept, from, clips }) {
  const runs = [];
  for (const [clipIndex, audio] of clips.entries()) {
    for (const condition of ["clean", "room"]) {
      const samples =
        condition === "room" ? phoneInRoom(audio, { seed: clipIndex + 3 }) : audio;
      runs.push({
        id,
        group,
        clip: clipIndex,
        condition,
        truth,
        ...score(await track(samples, rangeFor(accept[0])), { truth, accept, from }),
      });
    }
  }
  if (process.env.BENCH_SHOW_WRONG) {
    for (const run of runs) {
      if (run.wrongLock) {
        process.stderr.write(
          `\n  wrong lock ${run.id} clip ${run.clip} ${run.condition}: ${run.finalExact} for ${run.truth}\n`,
        );
      }
    }
  }
  return runs;
}

// ---------- summary ----------

const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : "–");
function median(values) {
  const list = values.filter((v) => v != null).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}
const secs = (v) => (v == null ? "–" : `${v.toFixed(1)}s`);

function summarize(runs) {
  return {
    runs: runs.length,
    exact: pct(runs.filter((r) => r.exact).length, runs.length),
    preferred: pct(runs.filter((r) => r.preferred).length, runs.length),
    octave: pct(runs.filter((r) => r.octave).length, runs.length),
    octaveErrors: pct(runs.filter((r) => r.octaveError).length, runs.length),
    meterErrors: pct(runs.filter((r) => r.meterError).length, runs.length),
    wrongLocks: pct(runs.filter((r) => r.wrongLock).length, runs.length),
    locked: pct(runs.filter((r) => r.locked).length, runs.length),
    noReading: pct(runs.filter((r) => r.noReading).length, runs.length),
    medianTimeToCorrect: secs(median(runs.map((r) => r.timeToCorrect))),
  };
}

function table(rows, columns) {
  const head = `| ${columns.map((c) => c[0]).join(" | ")} |`;
  const rule = `| ${columns.map(() => "---").join(" | ")} |`;
  return [head, rule, ...rows.map((row) => `| ${columns.map((c) => c[1](row)).join(" | ")} |`)].join("\n");
}

const SUMMARY_COLUMNS = [
  ["Set", (r) => r.label],
  ["Runs", (r) => r.runs],
  ["Exact (±1 BPM)", (r) => r.exact],
  ["Exact, DJ octave", (r) => r.preferred],
  ["Right up to octave", (r) => r.octave],
  ["Octave errors (½×, 2×)", (r) => r.octaveErrors],
  ["Meter errors (⅔×, 3⁄2×, ¾×)", (r) => r.meterErrors],
  ["Locked", (r) => r.locked],
  ["Locked on a wrong value", (r) => r.wrongLocks],
  ["No reading", (r) => r.noReading],
  ["Median time to right answer", (r) => r.medianTimeToCorrect],
];

// ---------- main ----------

const allRuns = [];
const started = Date.now();

if (suite === "all" || suite === "synth") {
  for (const item of SYNTH_CASES) {
    allRuns.push(
      ...(await runCase({
        id: item.id,
        group: "synth",
        truth: item.truth,
        accept: [item.truth],
        from: item.changeAt ?? 0,
        clips: [item.audio()],
      })),
    );
  }
}

let localCount = 0;
if ((suite === "all" || suite === "local") && existsSync(MANIFEST)) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")).slice(0, limit);
  for (const [index, entry] of manifest.entries()) {
    process.stderr.write(`\r  local ${index + 1}/${manifest.length}`);
    try {
      const clips = CLIP_POSITIONS.map((position) =>
        decodeClip(entry.path, Math.max(0, entry.duration * position - CLIP_SECONDS / 2), CLIP_SECONDS),
      ).filter((clip) => clip.length > SAMPLE_RATE * 10);
      allRuns.push(
        ...(await runCase({
          id: entry.id,
          group: entry.genre || "local",
          truth: entry.truth,
          accept: entry.accept ?? [entry.truth],
          from: 0,
          clips,
        })),
      );
      localCount += 1;
    } catch (error) {
      process.stderr.write(`\n  skipped ${entry.id}: ${error.message}\n`);
    }
  }
  process.stderr.write("\n");
}

const synthRuns = allRuns.filter((r) => r.group === "synth");
const localRuns = allRuns.filter((r) => r.group !== "synth");
const summaryRows = [];
for (const [label, runs] of [
  ["Synthetic · clean", synthRuns.filter((r) => r.condition === "clean")],
  ["Synthetic · phone in room", synthRuns.filter((r) => r.condition === "room")],
  ["Real tracks · clean", localRuns.filter((r) => r.condition === "clean")],
  ["Real tracks · phone in room", localRuns.filter((r) => r.condition === "room")],
]) {
  if (runs.length) summaryRows.push({ label, ...summarize(runs) });
}

const caseRows = SYNTH_CASES.filter(() => synthRuns.length).map((item) => {
  const clean = synthRuns.find((r) => r.id === item.id && r.condition === "clean");
  const room = synthRuns.find((r) => r.id === item.id && r.condition === "room");
  const cell = (r) =>
    `${r.final ?? "–"}${r.exact ? " ✓" : r.octaveError ? " (octave)" : r.meterError ? " (meter)" : " ✗"}${r.locked ? "" : " · unlocked"}`;
  return { item, clean, room, cell };
});

const genreRows = [...new Set(localRuns.map((r) => r.group))].map((group) => ({
  label: group,
  ...summarize(localRuns.filter((r) => r.group === group && r.condition === "room")),
}));

const output = [
  `Tempo benchmark${djRange ? " · range set by DJ" : " · AUTO range"} · ${new Date().toISOString().slice(0, 10)} · ${((Date.now() - started) / 1000).toFixed(0)}s`,
  "",
  table(summaryRows, SUMMARY_COLUMNS),
  "",
];
if (caseRows.length) {
  output.push(
    "Synthetic cases (final display after 20s):",
    "",
    table(caseRows, [
      ["Case", (r) => `${r.item.genre} (${r.item.id})`],
      ["Truth", (r) => r.item.truth],
      ["Clean", (r) => r.cell(r.clean)],
      ["Phone in room", (r) => r.cell(r.room)],
      ["Why it's here", (r) => r.item.why],
    ]),
    "",
  );
}
if (genreRows.length) {
  output.push(
    `Real tracks by genre, phone in room (${localCount} tracks × ${CLIP_POSITIONS.length} clips):`,
    "",
    table(genreRows, SUMMARY_COLUMNS),
    "",
  );
}
const text = output.join("\n");
console.log(text);

mkdirSync(LOCAL_DIR, { recursive: true });
writeFileSync(here("./local/results.json"), JSON.stringify(allRuns, null, 2));

if (writeReport) {
  const reportPath = here("./REPORT.md");
  const intro = existsSync(reportPath)
    ? readFileSync(reportPath, "utf8").split("<!-- results -->")[0]
    : "# Tempo benchmark\n\n";
  writeFileSync(reportPath, `${intro}<!-- results -->\n\n${text}`);
}
