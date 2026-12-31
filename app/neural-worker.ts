/// <reference lib="webworker" />
// Runs the Beat This! neural beat tracker (small model) on the last ten
// seconds of mic audio, every second until there is a lock and then every
// four, in its own worker so the main
// tempo analysis never waits on it. Each result goes to the page, which
// passes it to the tempo worker as a steer for rhythm and octave.

import * as ort from "onnxruntime-web/wasm";
import {
  LogMelStream,
  NEURAL_FPS,
  NEURAL_MELS,
  Resampler,
  tempoFromBeatLogits,
  type NeuralTempo,
} from "./neural-beats";
import { NEURAL_START } from "./tempo-engine";

export type NeuralWorkerIn =
  /** Starts loading, so the model is ready soon after the mic is. */
  | { type: "load"; base: string }
  | { type: "listen"; sampleRate: number; audioPort: MessagePort }
  /** With a lock it only has to check now and then. */
  | { type: "locked"; locked: boolean }
  | { type: "reset" };

export type NeuralWorkerOut =
  | { type: "ready" }
  | { type: "tempo"; tempo: NeuralTempo | null; ms: number }
  | { type: "error"; message: string };

const TICK_MS = 250;
const SEARCHING_SECONDS = 1;
const LOCKED_SECONDS = 4;
/** Runs take at most this share of the time, however slow the phone. */
const BUSY_SHARE = 0.4;
const WINDOW_FRAMES = Math.round(NEURAL_FPS * 10);
const MIN_FRAMES = Math.round(NEURAL_FPS * NEURAL_START) - 2;

let session: ort.InferenceSession | null = null;
let resampler: Resampler | null = null;
const mel = new LogMelStream(WINDOW_FRAMES);
let busy = false;
let lastRunTotal = 0;
let lastRunMs = 0;
let locked = false;

function post(message: NeuralWorkerOut) {
  postMessage(message);
}

async function run() {
  if (!session || busy || mel.length < MIN_FRAMES) return;
  const wait = Math.max(
    locked ? LOCKED_SECONDS : SEARCHING_SECONDS,
    lastRunMs / 1000 / BUSY_SHARE,
  );
  if (mel.total - lastRunTotal < NEURAL_FPS * wait) return;
  busy = true;
  lastRunTotal = mel.total;
  try {
    const frames = mel.length;
    const input = new ort.Tensor("float32", mel.latest(frames), [
      1,
      frames,
      NEURAL_MELS,
    ]);
    const started = performance.now();
    const output = await session.run({ [session.inputNames[0]]: input });
    lastRunMs = performance.now() - started;
    const beat = output.beat?.data as Float32Array | undefined;
    post({
      type: "tempo",
      tempo: beat ? tempoFromBeatLogits(beat) : null,
      ms: lastRunMs,
    });
  } catch (error) {
    post({ type: "error", message: String(error) });
  } finally {
    busy = false;
  }
}

addEventListener("message", async (event: MessageEvent<NeuralWorkerIn>) => {
  const message = event.data;
  if (message.type === "listen") {
    resampler = new Resampler(message.sampleRate);
    message.audioPort.onmessage = (chunk: MessageEvent<Float32Array>) => {
      if (resampler) mel.push(resampler.process(chunk.data));
    };
  } else if (message.type === "locked") {
    locked = message.locked;
  } else if (message.type === "load") {
    try {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = `${message.base}ort/`;
      session = await ort.InferenceSession.create(
        `${message.base}models/beat-this-small.onnx`,
        { executionProviders: ["wasm"], graphOptimizationLevel: "all" },
      );
      post({ type: "ready" });
      setInterval(run, TICK_MS);
    } catch (error) {
      post({ type: "error", message: String(error) });
    }
  } else if (message.type === "reset") {
    mel.reset();
    lastRunTotal = 0;
    locked = false;
  }
});
