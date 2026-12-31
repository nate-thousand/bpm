// Builds the wide test set used by bench/score.mjs, in bench/local/set/
// (gitignored: it holds audio from this machine).
//
//   node bench/build-set.mjs --loops <folder> --music <folder>
//
// - loops:  files named "... 124 bpm" whose length is a whole number of bars
//           at that tempo, so the tempo is proven, not just claimed.
// - music:  whole songs. The reference is worked out offline from 30 s and is
//           kept only when two unrelated methods agree within 0.4%.
//           It is right up to half or double time.
// - synth:  sketches from synth.mjs and sweep.mjs, tempo known exactly.
// - nobeat: speech, crowds, rain and hiss, where any locked tempo is wrong.
//
// Each clip is saved clean and as a phone in a noisy room hears it, with the
// neural tracker's answers for every second worked out once.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LogMelStream, NEURAL_FPS, NEURAL_MELS, Resampler, tempoFromBeatLogits,
} from "../app/neural-beats.ts";
import { createOnsetDetector, ONSET_HOP } from "../app/tempo-engine.ts";
import { phoneInRoom } from "./room.mjs";
import { SAMPLE_RATE, SYNTH_CASES } from "./synth.mjs";
import { NO_BEAT_CASES, SWEEP_CASES } from "./sweep.mjs";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const OUT = here("./local/set/");
const SECONDS = 24;
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

function walk(dir, found = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, found);
    else if (/\.(wav|aiff?|mp3|m4a|flac)$/i.test(name)) found.push(path);
  }
  return found;
}

function decode(path, start = 0, seconds = 0) {
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-ss", String(start), ...(seconds ? ["-t", String(seconds)] : []),
    "-i", path, "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-",
  ], { maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(String(result.stderr).trim());
  const bytes = result.stdout;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function repeat(loop, seconds) {
  const out = new Float32Array(Math.round(SAMPLE_RATE * seconds));
  for (let i = 0; i < out.length; i += 1) out[i] = loop[i % loop.length];
  return out;
}

/** Splits by name, so tuning never sees the held-out half. */
function half(id) {
  let hash = 7;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return hash % 2 ? "tune" : "held-out";
}

// ---------- list ----------

function list() {
  const items = [];
  const loops = [];
  if (flag("--loops")) {
    for (const path of walk(flag("--loops"))) {
      const bpm = Number(/(\d{2,3}(?:\.\d+)?) ?bpm/i.exec(basename(path))?.[1]);
      if (!bpm) continue;
      const seconds = decode(path).length / SAMPLE_RATE;
      const beats = (seconds * bpm) / 60;
      if (Math.abs(beats - Math.round(beats)) > 0.02 || Math.round(beats) % 4) continue;
      const part = relative(flag("--loops"), path).split(sep)[1] ?? "";
      loops.push({ id: `loop:${basename(path)}`, group: `loop ${part.toLowerCase()}`, path, truth: bpm, loop: true });
    }
    items.push(...loops);
    // Song changes: one full drum loop into another, cut or blended.
    const full = loops.filter((l) => l.group === "loop full");
    for (let i = 0; i < 24; i += 1) {
      const a = full[(i * 7) % full.length];
      const b = full[(i * 7 + 11 + i) % full.length];
      if (a.truth === b.truth) continue;
      items.push({
        id: `change:${i}`, group: i % 2 ? "change blend" : "change cut", paths: [a.path, b.path],
        before: a.truth, truth: b.truth, changeAt: 12, blend: i % 2 ? 4 : 0, seconds: 30,
      });
    }
  }
  if (flag("--music")) {
    const byFolder = new Map();
    for (const path of walk(flag("--music"))) {
      const key = relative(flag("--music"), path).split(sep).slice(0, 2).join("/");
      byFolder.set(key, [...(byFolder.get(key) ?? []), path]);
    }
    for (const paths of byFolder.values()) {
      const count = paths.length > 9 ? 3 : paths.length > 2 ? 2 : 1;
      for (let i = 0; i < count; i += 1) {
        const path = paths[Math.floor(((i + 0.5) * paths.length) / count)];
        items.push({ id: `music:${path}`, group: "music", path, truth: null });
      }
    }
  }
  for (const c of SYNTH_CASES) {
    items.push({ id: `synth:${c.id}`, group: c.changeAt ? "change cut" : "synth", synth: c.id, truth: c.truth, changeAt: c.changeAt });
  }
  for (const c of SWEEP_CASES) items.push({ id: `sweep:${c.id}`, group: c.group, sweep: c.id, truth: c.truth });
  for (const c of NO_BEAT_CASES) items.push({ id: `nobeat:${c.id}`, group: "no beat", nobeat: c.id, truth: null });
  for (const [i, item] of items.entries()) {
    item.index = i;
    item.half = half(item.id);
  }
  return items;
}

function audioFor(item) {
  if (item.synth) return SYNTH_CASES.find((c) => c.id === item.synth).audio();
  if (item.sweep) return SWEEP_CASES.find((c) => c.id === item.sweep).audio();
  if (item.nobeat) return NO_BEAT_CASES.find((c) => c.id === item.nobeat).audio(decode);
  if (item.paths) {
    const [a, b] = item.paths.map((path) => repeat(decode(path), item.seconds));
    const level = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) || 1;
    const [la, lb] = [level(a), level(b)];
    return a.map((v, i) => {
      const t = i / SAMPLE_RATE - item.changeAt;
      const mix = item.blend ? Math.min(1, Math.max(0, t / item.blend + 0.5)) : t >= 0 ? 1 : 0;
      const j = Math.max(0, i - Math.round((item.changeAt - item.blend / 2) * SAMPLE_RATE));
      return (0.12 * (Math.sqrt(1 - mix) * v)) / la + (0.12 * Math.sqrt(mix) * b[j]) / lb;
    });
  }
  if (item.loop) return repeat(decode(item.path), SECONDS);
  const { stdout } = spawnSync("ffprobe", ["-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", item.path]);
  return decode(item.path, Math.max(0, Number(stdout) * 0.45 - 15), 30);
}

// ---------- references for whole songs ----------

/** The tempo near `bpm` that makes the sound repeat best, from onsets only. */
function repeatTempo(audio, bpm) {
  const push = createOnsetDetector(SAMPLE_RATE, ONSET_HOP);
  const flux = [];
  for (const x of audio) {
    const frame = push(x);
    if (frame) flux.push(frame[0]);
  }
  const mean = flux.reduce((s, v) => s + v, 0) / flux.length;
  const o = flux.map((v) => v - mean);
  const fps = SAMPLE_RATE / ONSET_HOP;
  const beats = 16;
  const at = (lag) => {
    let sum = 0;
    for (let i = lag; i < o.length; i += 1) sum += o[i] * o[i - lag];
    return sum / (o.length - lag);
  };
  const center = (beats * 60 * fps) / bpm;
  let best = [-Infinity, 0];
  for (let lag = Math.floor(center * 0.985); lag <= center * 1.015; lag += 1) {
    const value = at(lag);
    if (value > best[0]) best = [value, lag];
  }
  return { bpm: (beats * 60 * fps) / best[1], strength: best[0] / at(0) };
}

// ---------- worker ----------

async function work(shard, shards) {
  const ort = await import("../node_modules/onnxruntime-web/dist/ort.node.min.mjs");
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(here("../public/models/beat-this-small.onnx"));
  const logits = async (mel) => {
    const input = new ort.Tensor("float32", mel.latest(mel.length), [1, mel.length, NEURAL_MELS]);
    return (await session.run({ [session.inputNames[0]]: input })).beat.data;
  };
  const items = JSON.parse(readFileSync(`${OUT}list.json`, "utf8"));
  for (const item of items.filter((x) => x.index % shards === shard).reverse()) {
    if (existsSync(`${OUT}${item.index}.json`)) continue;
    try {
      let audio = audioFor(item);
      if (item.group === "music") {
        const mel = new LogMelStream(NEURAL_FPS * 40);
        mel.push(new Resampler(SAMPLE_RATE).process(audio));
        const beats = tempoFromBeatLogits(await logits(mel));
        const repeated = beats && repeatTempo(audio, beats.bpm);
        const gap = beats ? Math.abs(repeated.bpm / beats.bpm - 1) : 1;
        if (!beats || beats.confidence < 0.8 || gap > 0.004 || repeated.strength < 0.1) {
          writeFileSync(`${OUT}${item.index}.json`, JSON.stringify({ ...item, dropped: true }));
          continue;
        }
        item.truth = Number(((beats.bpm + repeated.bpm) / 2).toFixed(2));
        item.octaveFree = true;
        audio = audio.subarray(Math.round(SAMPLE_RATE * 3), Math.round(SAMPLE_RATE * (3 + SECONDS)));
      }
      const neural = {};
      for (const condition of ["clean", "room"]) {
        const samples = condition === "room" ? phoneInRoom(audio, { seed: item.index + 3 }) : audio;
        writeFileSync(`${OUT}${item.index}.${condition}.pcm`,
          Int16Array.from(samples, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))));
        const mel = new LogMelStream(Math.round(NEURAL_FPS * 10));
        const resampler = new Resampler(SAMPLE_RATE);
        neural[condition] = {};
        for (let t = 1; t * SAMPLE_RATE <= samples.length; t += 1) {
          mel.push(resampler.process(samples.subarray((t - 1) * SAMPLE_RATE, t * SAMPLE_RATE)));
          // Every second at first, then every other: enough to replay any schedule.
          if (t < 3 || (t > 8 && t % 2)) continue;
          const beat = await logits(mel);
          neural[condition][t] = Array.from(beat, (v) => Number(v.toFixed(2)));
        }
      }
      writeFileSync(`${OUT}${item.index}.json`, JSON.stringify({ ...item, neural }));
    } catch (error) {
      process.stderr.write(`${item.id}: ${error.message}\n`);
    }
  }
}

if (flag("--shard")) {
  const [shard, shards] = flag("--shard").split("/").map(Number);
  await work(shard, shards);
} else {
  if (args.includes("--fresh")) rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const items = list();
  writeFileSync(`${OUT}list.json`, JSON.stringify(items));
  console.log(`${items.length} clips`);
  const shards = 5;
  await Promise.all(Array.from({ length: shards }, (_, i) => new Promise((done) => {
    spawn(process.execPath, [fileURLToPath(import.meta.url), "--shard", `${i}/${shards}`], { stdio: "inherit" }).on("exit", done);
  })));
  const made = items.filter((x) => existsSync(`${OUT}${x.index}.json`))
    .map((x) => JSON.parse(readFileSync(`${OUT}${x.index}.json`, "utf8")));
  console.log(`${made.length} ready, ${made.filter((x) => x.dropped).length} songs without a sure reference left out`);
}
