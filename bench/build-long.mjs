// Builds bench/local/long/ (gitignored): a minute of each of 30 whole songs,
// loose drummers included, to see whether a locked number holds still.
//
//   node bench/build-long.mjs [extra.wav ...]
//
// Needs bench/local/set/list.json from build-set.mjs. Read by hold.mjs.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LogMelStream, NEURAL_FPS, NEURAL_MELS, Resampler } from "../app/neural-beats.ts";
import { phoneInRoom } from "./room.mjs";
import { SAMPLE_RATE } from "./synth.mjs";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
// A second set: BENCH_LONG=long2 BENCH_SONGS=12 BENCH_FROM=0.5 picks songs between these.
const OUT = here(`./local/${process.env.BENCH_LONG ?? "long"}/`);
const SONGS = Number(process.env.BENCH_SONGS ?? 30);
const FROM = Number(process.env.BENCH_FROM ?? 0);
const SECONDS = 60;
const SHARDS = 6;

function decode(path, start) {
  const { stdout, status, stderr } = spawnSync("ffmpeg", [
    "-v", "error", "-ss", String(start), "-t", String(SECONDS), "-i", path,
    "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-",
  ], { maxBuffer: 1 << 28 });
  if (status !== 0) throw new Error(String(stderr).trim());
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
}

async function work(shard) {
  const ort = await import("../node_modules/onnxruntime-web/dist/ort.node.min.mjs");
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(here("../public/models/beat-this-small.onnx"));
  const logits = async (mel) => {
    const input = new ort.Tensor("float32", mel.latest(mel.length), [1, mel.length, NEURAL_MELS]);
    const { beat } = await session.run({ [session.inputNames[0]]: input });
    return Array.from(beat.data, (v) => Number(v.toFixed(2)));
  };
  for (const item of JSON.parse(readFileSync(`${OUT}list.json`, "utf8")).filter((x) => x.index % SHARDS === shard)) {
    if (existsSync(`${OUT}${item.index}.json`)) continue;
    const length = Number(spawnSync("ffprobe", ["-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", item.path]).stdout);
    const audio = decode(item.path, Math.max(0, length * 0.45 - SECONDS / 2));
    // The whole minute at once: where the beats really are.
    const all = new LogMelStream(NEURAL_FPS * (SECONDS + 1));
    all.push(new Resampler(SAMPLE_RATE).process(audio));
    const reference = await logits(all);
    // Every other song as a phone in a noisy room hears it.
    const samples = item.index % 2 ? phoneInRoom(audio, { seed: item.index + 3 }) : audio;
    const mel = new LogMelStream(NEURAL_FPS * 10);
    const resampler = new Resampler(SAMPLE_RATE);
    const neural = {};
    for (let t = 1; t * SAMPLE_RATE <= samples.length; t += 1) {
      mel.push(resampler.process(samples.subarray((t - 1) * SAMPLE_RATE, t * SAMPLE_RATE)));
      if (t >= 3 && (t < 8 || t % 2 === 0)) neural[t] = await logits(mel);
    }
    writeFileSync(`${OUT}${item.index}.pcm`, Int16Array.from(samples, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))));
    writeFileSync(`${OUT}${item.index}.json`, JSON.stringify({ ...item, room: item.index % 2 === 1, reference, neural }));
  }
}

if (process.argv[2] === "--shard") {
  await work(Number(process.argv[3]));
} else {
  mkdirSync(OUT, { recursive: true });
  const songs = JSON.parse(readFileSync(here("./local/set/list.json"), "utf8")).filter((x) => x.group === "music");
  const paths = [...process.argv.slice(2), ...Array.from({ length: SONGS }, (_, i) => songs[Math.floor(((i + FROM) * songs.length) / SONGS)].path)];
  writeFileSync(`${OUT}list.json`, JSON.stringify(paths.map((path, index) => ({ index, path }))));
  await Promise.all(Array.from({ length: SHARDS }, (_, i) => new Promise((done) => {
    spawn(process.execPath, [fileURLToPath(import.meta.url), "--shard", String(i)], { stdio: "inherit" }).on("exit", done);
  })));
  console.log(`${paths.filter((_, i) => existsSync(`${OUT}${i}.json`)).length} of ${paths.length} ready`);
}
