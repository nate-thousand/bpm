import assert from "node:assert/strict";
import test from "node:test";
import {
  ANALYSIS_SECONDS,
  createOnsetDetector,
  LiveTempoTracker,
  ONSET_HOP,
} from "../app/tempo-engine.ts";

const SAMPLE_RATE = 44100;

// A four-on-the-floor loop: kick on every beat, hat on the off-beats, a bass
// note on beats 2 and 4, plus room noise. Deterministic noise keeps it stable.
function renderTrack({ bpm, seconds, noise = 0.02, offsetBeats = 0.37 }) {
  const samples = new Float32Array(Math.round(SAMPLE_RATE * seconds));
  const beat = 60 / bpm;
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296 - 0.5;
  };
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / SAMPLE_RATE + offsetBeats * beat;
    const beatPos = t / beat;
    const sinceBeat = (beatPos % 1) * beat;
    const sinceOff = ((beatPos + 0.5) % 1) * beat;
    const beatIndex = Math.floor(beatPos);
    const kickFreq = 50 + 90 * Math.exp(-sinceBeat * 30);
    const kick =
      0.8 * Math.exp(-sinceBeat * 9) * Math.sin(2 * Math.PI * kickFreq * sinceBeat);
    const hat = 0.15 * Math.exp(-sinceOff * 60) * random() * 2;
    const bass =
      beatIndex % 2 === 1
        ? 0.2 * Math.exp(-sinceBeat * 3) * Math.sin(2 * Math.PI * 110 * t)
        : 0;
    const pad = 0.05 * Math.sin(2 * Math.PI * 330 * t);
    samples[i] = kick + hat + bass + pad + noise * random();
  }
  return samples;
}

function runTracker(samples, range = null) {
  const fps = SAMPLE_RATE / ONSET_HOP;
  const push = createOnsetDetector(SAMPLE_RATE, ONSET_HOP);
  const tracker = new LiveTempoTracker(fps);
  tracker.setRange(range);
  const analyzeEvery = Math.round(fps * ANALYSIS_SECONDS);
  let frames = 0;
  let reading = null;
  for (const sample of samples) {
    const result = push(sample);
    if (!result) continue;
    tracker.push(result[0], result[1], result.slice(2));
    frames += 1;
    if (frames % analyzeEvery === 0) reading = tracker.analyze();
  }
  return { reading, tracker };
}

for (const bpm of [96, 110, 124, 128, 140, 150]) {
  test(`locks to ${bpm} BPM from a mic-like signal`, () => {
    const { reading } = runTracker(renderTrack({ bpm, seconds: 12 }));
    assert.ok(reading, "expected a reading");
    assert.ok(reading.locked, `expected a lock, got ${JSON.stringify(reading)}`);
    assert.ok(
      Math.abs(reading.exactBpm - bpm) <= 0.75,
      `expected ${bpm}, got ${reading.exactBpm}`,
    );
    assert.equal(reading.bpm, bpm);
  });
}

test("does not read a two-step break at 2/3 tempo", async () => {
  const { SYNTH_CASES } = await import("../bench/synth.mjs");
  for (const id of ["dnb-174", "breakbeat-136", "jazz-swing-160"]) {
    const item = SYNTH_CASES.find((entry) => entry.id === id);
    const { reading } = runTracker(item.audio());
    const ratio = reading.exactBpm / item.truth;
    const sameFamily = [0.5, 1, 2].some((m) => Math.abs(ratio - m) / m < 0.04);
    assert.ok(sameFamily, `${id}: read ${reading.exactBpm?.toFixed(1)} for ${item.truth}`);
  }
});

test("stays steady under heavy room noise", () => {
  const { reading } = runTracker(
    renderTrack({ bpm: 126, seconds: 14, noise: 0.25 }),
  );
  assert.ok(reading?.bpm !== null);
  assert.ok(Math.abs(reading.exactBpm - 126) <= 1.5, `got ${reading.exactBpm}`);
});

test("reports no signal on silence and moves to a new song", () => {
  const silence = new Float32Array(SAMPLE_RATE * 8);
  const { reading: quiet } = runTracker(silence);
  assert.equal(quiet.hasSignal, false);
  assert.equal(quiet.bpm, null);

  const first = renderTrack({ bpm: 100, seconds: 10 });
  const second = renderTrack({ bpm: 132, seconds: 14 });
  const both = new Float32Array(first.length + second.length);
  both.set(first);
  both.set(second, first.length);
  const { reading } = runTracker(both);
  assert.equal(reading.bpm, 132);
});

test("tempo ranges fold half and double time like a DJ mixer", async () => {
  const { foldToRange, TEMPO_RANGES } = await import("../app/tempo-engine.ts");
  const dnb = TEMPO_RANGES.find((entry) => entry.label === "90-179").range;
  const low = TEMPO_RANGES.find((entry) => entry.label === "70-139").range;
  assert.equal(foldToRange(87, dnb), 174);
  assert.equal(foldToRange(174, dnb), 174);
  assert.equal(foldToRange(140, low), 70);
  assert.equal(foldToRange(180, dnb), 90);
  assert.equal(foldToRange(96, null), 96);

  // The tracker reports the range's octave for a two-step break.
  const { SYNTH_CASES } = await import("../bench/synth.mjs");
  const item = SYNTH_CASES.find((entry) => entry.id === "dnb-174");
  const { reading } = runTracker(item.audio(), dnb);
  assert.ok(Math.abs(reading.exactBpm - 174) <= 1, `read ${reading.exactBpm}`);
});

test("steady taps settle the octave and lock fast; audio overrules wrong taps", async () => {
  const { SYNTH_CASES } = await import("../bench/synth.mjs");
  const fps = SAMPLE_RATE / ONSET_HOP;
  const run = (samples, hint) => {
    const push = createOnsetDetector(SAMPLE_RATE, ONSET_HOP);
    const tracker = new LiveTempoTracker(fps);
    const every = Math.round(fps * ANALYSIS_SECONDS);
    let frames = 0;
    let firstLock = null;
    let reading = null;
    for (const sample of samples) {
      const result = push(sample);
      if (!result) continue;
      tracker.push(result[0], result[1], result.slice(2));
      frames += 1;
      if (frames === Math.round(fps * 2)) tracker.setHint(hint);
      if (frames % every === 0) {
        reading = tracker.analyze();
        if (reading.locked && firstLock === null) firstLock = frames / fps;
      }
    }
    return { reading, firstLock };
  };
  // Half-time readings without taps; taps 2% fast fix them.
  for (const id of ["trap-140", "dnb-174", "reggae-one-drop-75"]) {
    const item = SYNTH_CASES.find((entry) => entry.id === id);
    const { reading, firstLock } = run(item.audio(), item.truth * 1.02);
    assert.ok(Math.abs(reading.exactBpm - item.truth) <= 1, `${id}: ${reading.exactBpm}`);
    assert.ok(firstLock !== null && firstLock <= 5, `${id}: locked at ${firstLock}`);
  }
  // Taps at 2/3 tempo on a clear break are ignored.
  const item = SYNTH_CASES.find((entry) => entry.id === "breakbeat-136");
  const { reading } = run(item.audio(), (item.truth * 2) / 3);
  // Without taps or the neural tracker, half time is a fair reading of a break.
  const nearest = [136, 68].some((bpm) => Math.abs(reading.exactBpm - bpm) <= 0.5);
  assert.ok(nearest, `read ${reading.exactBpm}`);
});

test("shows no number for silence, hiss, hum, pads or random knocks", async () => {
  const { NO_BEAT_CASES } = await import("../bench/sweep.mjs");
  for (const id of ["silence", "hiss", "hum", "pad", "random-knocks"]) {
    const { reading } = runTracker(NO_BEAT_CASES.find((c) => c.id === id).audio());
    assert.equal(reading.bpm, null, `${id}: ${reading.exactBpm}`);
  }
});

test("reads music 40 dB quieter, and survives a bad sample", () => {
  const quiet = renderTrack({ bpm: 126, seconds: 12 }).map((v) => v * 0.01);
  quiet[5000] = NaN;
  const { reading } = runTracker(quiet);
  assert.ok(reading.locked, JSON.stringify(reading));
  assert.ok(Math.abs(reading.exactBpm - 126) <= 0.5, `read ${reading.exactBpm}`);
});

test("the neural tracker has to be sure before it counts", () => {
  const { tracker } = runTracker(renderTrack({ bpm: 126, seconds: 12 }));
  for (let i = 0; i < 8; i += 1) {
    tracker.setNeural({ bpm: 84, confidence: 0.7, seconds: 10 });
    assert.equal(tracker.analyze().bpm, 126);
  }
});

// A drummer pushed and pulled by 1.2% every 16 s. Returns every locked number.
function playDrummer(average, seconds) {
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  let beat = 0;
  let seed = 7;
  for (let i = 0; i < samples.length; i += 1) {
    const bpm = average * (1 + 0.012 * Math.sin((2 * Math.PI * i) / SAMPLE_RATE / 16));
    beat += bpm / 60 / SAMPLE_RATE;
    const since = ((beat % 1) * 60) / bpm;
    const off = (((beat + 0.5) % 1) * 60) / bpm;
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    const noise = seed / 4294967296 - 0.5;
    samples[i] =
      0.8 * Math.exp(-since * 9) * Math.sin(2 * Math.PI * 60 * since) +
      (Math.floor(beat) % 2 ? 0.4 * Math.exp(-since * 25) * noise : 0) +
      0.3 * Math.exp(-off * 60) * noise;
  }
  const push = createOnsetDetector(SAMPLE_RATE, ONSET_HOP);
  const tracker = new LiveTempoTracker(SAMPLE_RATE / ONSET_HOP);
  const every = Math.round((SAMPLE_RATE / ONSET_HOP) * ANALYSIS_SECONDS);
  const shown = [];
  let frames = 0;
  for (const sample of samples) {
    const frame = push(sample);
    if (!frame) continue;
    tracker.push(frame[0], frame[1], frame.slice(2));
    frames += 1;
    if (frames % every) continue;
    const reading = tracker.analyze();
    if (reading.locked) shown.push(reading.bpm);
  }
  return shown;
}

test("holds one number while a drummer's tempo breathes", () => {
  const shown = playDrummer(130, 44);
  const settled = shown.slice(Math.round(10 / ANALYSIS_SECONDS));
  assert.ok(settled.length > 80, `locked for ${settled.length} readings`);
  const changes = settled.filter((bpm, i) => i && bpm !== settled[i - 1]).length;
  assert.ok(changes <= 1, `changed ${changes} times: ${[...new Set(settled)]}`);
  for (const bpm of settled) assert.ok(Math.abs(bpm - 130) <= 1, `showed ${bpm}`);
});

test("does not flip between two numbers when a drummer averages in between", () => {
  const shown = playDrummer(129.5, 60);
  const settled = shown.slice(Math.round(10 / ANALYSIS_SECONDS));
  assert.ok(settled.length > 120, `locked for ${settled.length} readings`);
  const changes = settled.filter((bpm, i) => i && bpm !== settled[i - 1]).length;
  assert.ok(changes <= 1, `changed ${changes} times: ${[...new Set(settled)]}`);
  for (const bpm of settled) assert.ok(Math.abs(bpm - 129.5) <= 1.5, `showed ${bpm}`);
});

test("a pitch move on programmed drums shows within 9 s", () => {
  const before = renderTrack({ bpm: 126, seconds: 14, offsetBeats: 0 });
  const after = renderTrack({ bpm: 128.5, seconds: 9, offsetBeats: 0 });
  const both = new Float32Array(before.length + after.length);
  both.set(before);
  both.set(after, before.length);
  const { reading } = runTracker(both);
  assert.ok(reading.locked);
  assert.ok(Math.abs(reading.bpm - 128.5) <= 1, `showed ${reading.bpm}`);
});
