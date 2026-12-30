import assert from "node:assert/strict";
import test from "node:test";
import { TapTempo } from "../app/tap-tempo.ts";

let seed = 11;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
/** Human taps: up to `jitter` ms early or late. */
const taps = (count, bpm, jitter = 0, start = 1000) =>
  Array.from(
    { length: count },
    (_, i) => start + (i * 60000) / bpm + (random() * 2 - 1) * jitter,
  );
const play = (times, tempo = new TapTempo()) =>
  times.map((time) => tempo.tap(time));
const near = (actual, expected, by) =>
  assert.ok(Math.abs(actual - expected) <= by, `${actual} is not near ${expected}`);

test("shows the real tempo from the second tap", () => {
  const readings = play(taps(3, 87));
  assert.equal(readings[0].bpm, null);
  near(readings[1].bpm, 87, 0.01);
  near(readings[2].bpm, 87, 0.01);
});

test("even taps lock at the eighth, with a decimal", () => {
  const readings = play(taps(8, 127.5));
  assert.equal(readings[6].locked, false);
  assert.equal(readings[7].locked, true);
  assert.equal(readings[7].precise, true);
  near(readings[7].bpm, 127.5, 0.01);
});

test("human taps lock close to the tempo, slow and fast", () => {
  for (const bpm of [70, 90, 128, 174]) {
    const readings = play(taps(32, bpm, 30));
    const first = readings.find((reading) => reading.locked);
    assert.ok(first, `${bpm} never locked`);
    near(first.bpm, bpm, 2);
    near(readings.at(-1).bpm, bpm, 0.6);
  }
});

test("ragged taps almost never lock on a wrong tempo", () => {
  const runs = 300;
  let wrong = 0;
  for (let run = 0; run < runs; run += 1) {
    const readings = play(taps(24, 128, 200));
    if (readings.some((r) => r.locked && Math.abs(r.bpm - 128) >= 2)) wrong += 1;
  }
  assert.ok(wrong / runs < 0.03, `${wrong} of ${runs} runs`);
});

test("a missed tap does not move the reading", () => {
  near(play(taps(12, 128).filter((_, i) => i !== 8)).at(-1).bpm, 128, 0.01);
  near(play(taps(12, 128).filter((_, i) => i !== 2)).at(-1).bpm, 128, 0.01);
});

test("a double tap is one tap", () => {
  const times = taps(10, 128);
  const readings = play([...times.slice(0, 6), times[5] + 70, ...times.slice(6)]);
  assert.equal(readings[6].result, "ignored");
  near(readings.at(-1).bpm, 128, 0.01);
});

test("a stray tap between beats is left out", () => {
  const times = taps(12, 128, 10);
  const stray = (times[8] + times[9]) / 2;
  const readings = play([...times.slice(0, 9), stray, ...times.slice(9)]);
  assert.equal(readings[9].result, "ignored");
  assert.equal(readings[9].locked, true);
  near(readings.at(-1).bpm, 128, 1);
});

test("a late first tap is dropped once the rest agree", () => {
  const times = taps(16, 128, 8);
  times[0] += 150;
  const last = play(times).at(-1);
  assert.equal(last.locked, true);
  near(last.bpm, 128, 0.7);
});

test("follows a new tempo, large or small", () => {
  for (const [from, to] of [[128, 174], [174, 87], [87, 174], [120, 126], [126, 120]]) {
    const tempo = new TapTempo();
    const before = taps(20, from, 15);
    play(before, tempo);
    const after = play(taps(26, to, 15, 1000 + (19 * 60000) / from + 60000 / to), tempo);
    assert.ok(after.some((reading) => reading.result === "started"), `${from} to ${to}`);
    near(after.at(-1).bpm, to, 1);
    assert.equal(after.at(-1).locked, true);
  }
});

test("a pause starts over", () => {
  const tempo = new TapTempo();
  play(taps(10, 128), tempo);
  const reading = tempo.tap(20000);
  assert.equal(reading.result, "started");
  assert.equal(reading.bpm, null);
  assert.equal(reading.taps, 1);
});

test("reset forgets everything", () => {
  const tempo = new TapTempo();
  play(taps(10, 128), tempo);
  tempo.reset();
  assert.equal(tempo.tap(6000).bpm, null);
});
