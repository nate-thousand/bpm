import assert from "node:assert/strict";
import test from "node:test";
import {
  LogMelStream,
  NEURAL_FPS,
  NEURAL_MELS,
  NEURAL_RATE,
  Resampler,
  tempoFromBeatLogits,
} from "../app/neural-beats.ts";

test("resampler keeps a tone's pitch and level", () => {
  const input = Float32Array.from({ length: 48000 }, (_, i) =>
    Math.sin((2 * Math.PI * 1000 * i) / 48000),
  );
  const resampler = new Resampler(48000);
  const parts = [];
  for (let i = 0; i < input.length; i += 1000) {
    parts.push(...resampler.process(input.subarray(i, i + 1000)));
  }
  const out = Float32Array.from(parts);
  assert.ok(Math.abs(out.length - NEURAL_RATE) < 200, `length ${out.length}`);
  // Zero crossings over the middle of the signal give the frequency.
  let crossings = 0;
  for (let i = 2000; i < 20000; i += 1) {
    if (out[i - 1] < 0 && out[i] >= 0) crossings += 1;
  }
  const hz = crossings / (18000 / NEURAL_RATE);
  assert.ok(Math.abs(hz - 1000) < 5, `${hz} Hz`);
  const peak = Math.max(...out.subarray(2000, 20000));
  assert.ok(peak > 0.9 && peak < 1.1, `peak ${peak}`);
});

test("log-mel stream makes 50 frames a second of 128 bands", () => {
  const mel = new LogMelStream(500);
  mel.push(new Float32Array(NEURAL_RATE * 2).map(() => Math.random() - 0.5));
  assert.ok(Math.abs(mel.length - 2 * NEURAL_FPS) <= 3, `${mel.length} frames`);
  const frames = mel.latest(10);
  assert.equal(frames.length, 10 * NEURAL_MELS);
  assert.ok(frames.every((v) => Number.isFinite(v) && v >= 0));
});

test("tempo from beat logits survives a missed beat", () => {
  const bpm = 174;
  const period = (60 * NEURAL_FPS) / bpm;
  const logits = new Float32Array(500).fill(-5);
  for (let k = 0; k * period < 495; k += 1) {
    if (k === 7) continue; // a dropout
    const at = Math.round(5 + k * period);
    logits[at] = 3;
    logits[at - 1] = 0.5;
    logits[at + 1] = 0.5;
  }
  const tempo = tempoFromBeatLogits(logits);
  assert.ok(tempo, "no tempo");
  assert.ok(Math.abs(tempo.bpm - bpm) < 0.5, `read ${tempo.bpm}`);
  assert.ok(tempo.confidence > 0.8, `confidence ${tempo.confidence}`);
  assert.equal(tempoFromBeatLogits(new Float32Array(500).fill(-5)), null);
});
