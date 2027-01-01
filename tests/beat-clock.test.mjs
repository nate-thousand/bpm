import assert from "node:assert/strict";
import test from "node:test";
import { BeatClock } from "../app/beat-clock.ts";
import { beatPhase, NEURAL_FPS } from "../app/neural-beats.ts";

/** Model output with a beat at every `bpm`, the last one `ago` frames before the end. */
function row(bpm, ago, frames = 500) {
  const period = (60 * NEURAL_FPS) / bpm;
  return Float32Array.from({ length: frames }, (_, i) => {
    const off = Math.abs(((frames - 1 - i - ago) / period) % 1);
    return 4 - 3 * Math.min(off, 1 - off) * period;
  });
}
/** Every moment the clock says "beat", asked 60 times a second. */
function beats(clock, from, to, each = () => {}) {
  const out = [];
  for (let t = from; t < to; t += 1000 / 60) {
    each(t);
    if (clock.tick(t)) out.push(t);
  }
  return out;
}

test("finds where the beats fall to within a few ms", () => {
  for (const [bpm, ago] of [[128, 7.25], [174, 3.5], [92, 20], [128, 0]]) {
    const { framesAgo, fit } = beatPhase(row(bpm, ago), bpm);
    const period = (60 * NEURAL_FPS) / bpm;
    const off = Math.abs(framesAgo - ago);
    assert.ok(Math.min(off, period - off) <= 0.75, `${bpm}: ${framesAgo} for ${ago}`);
    assert.ok(fit > 0.8, `fit ${fit}`);
  }
  assert.ok((beatPhase(new Float32Array(500).fill(-4), 128)?.fit ?? 0) < 0.1);
});

test("counts one beat at a time, and only while it knows", () => {
  const clock = new BeatClock();
  assert.equal(clock.tick(1000), false);
  clock.set({ at: 1000, bpm: 120, fit: 0.9 }, 120, 1000);
  const heard = beats(clock, 1000, 6000);
  assert.equal(heard.length, 10);
  for (const t of heard) assert.ok((t - 1000) % 500 < 17, `late by ${(t - 1000) % 500}`);
  // No news for 7 s: it stops and does not guess on.
  assert.equal(beats(clock, 8100, 12000).length, 0);
});

test("a small correction never counts a beat twice", () => {
  const clock = new BeatClock();
  let next = 1000;
  const heard = beats(clock, 1000, 9000, (t) => {
    if (t < next) return;
    const jitter = (next / 1000) % 2 ? 15 : -15;
    clock.set({ at: 1000 + jitter, bpm: 120, fit: 0.9 }, 120, t);
    next += 1000;
  });
  for (let i = 1; i < heard.length; i += 1) {
    assert.ok(heard[i] - heard[i - 1] > 400, `gap ${heard[i] - heard[i - 1]}`);
  }
  assert.ok(Math.abs(heard.length - 16) <= 1, `${heard.length} beats`);
});

test("follows the number on screen in half and double time", () => {
  const double = new BeatClock();
  double.set({ at: 0, bpm: 87, fit: 0.9 }, 174, 0);
  assert.ok(Math.abs(beats(double, 0, 6000).length - 17.4) <= 1);

  const half = new BeatClock();
  const beat = 60000 / 174;
  half.set({ at: 0, bpm: 174, fit: 0.9 }, 87, 0);
  const first = beats(half, 0, 3000);
  // The next answer names the beat in between. It stays on its own.
  half.set({ at: 9 * beat, bpm: 174, fit: 0.9 }, 87, 3000);
  const after = beats(half, 3000, 6000);
  const gap = (after[0] - first.at(-1)) / (2 * beat);
  assert.ok(Math.abs(gap - Math.round(gap)) < 0.1, `gap ${gap}`);
});

test("says nothing when unsure or at odds with the number", () => {
  const clock = new BeatClock();
  clock.set({ at: 0, bpm: 120, fit: 0.3 }, 120, 0);
  assert.equal(clock.running, false);
  clock.set({ at: 0, bpm: 120, fit: 0.9 }, 120, 0);
  clock.set({ at: 0, bpm: 90, fit: 0.9 }, 120, 0);
  assert.equal(clock.running, false);
});
