// Simulated human taps through the real app code (app/tap-tempo.ts), next to
// the math Tap BPM (bpm-v2) uses. Run: node bench/sim/tap.mjs
import { TapTempo } from "../../app/tap-tempo.ts";

const RUNS = 4000;
let seed = 7;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const gauss = () =>
  Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const pct = (n, d) => `${((100 * n) / d).toFixed(1)}%`;

function oldReading(all) {
  const taps = all.slice(-8);
  const gaps = taps.slice(1).map((t, i) => t - taps[i]).slice(-6);
  const average = mean(gaps);
  const even = 1 - mean(gaps.map((g) => Math.abs(g - average))) / average;
  return {
    bpm: Math.round(60000 / average),
    locked: taps.length >= 6 && even >= 0.93,
  };
}
const newReading = (taps) => {
  const tempo = new TapTempo();
  let reading;
  for (const t of taps) reading = tempo.tap(t);
  return reading;
};
const beats = (n, bpm, jitter) =>
  Array.from({ length: n }, (_, i) => 1000 + (i * 60000) / bpm + gauss() * jitter);

console.log("Average error in BPM, old > new");
for (const jitter of [12, 20, 30]) {
  for (const bpm of [70, 90, 128, 174]) {
    const cells = [];
    const compare = (name, make) => {
      let before = 0;
      let after = 0;
      for (let k = 0; k < RUNS; k += 1) {
        const taps = make();
        before += Math.abs(oldReading(taps).bpm - bpm);
        after += Math.abs(newReading(taps).bpm - bpm);
      }
      cells.push(`${name} ${(before / RUNS).toFixed(1)} > ${(after / RUNS).toFixed(1)}`);
    };
    for (const n of [4, 8, 16, 32]) compare(`${n} taps`, () => beats(n, bpm, jitter));
    compare("missed", () => beats(12, bpm, jitter).filter((_, i) => i !== 8));
    compare("stray", () => {
      const taps = beats(12, bpm, jitter);
      taps.push((taps[7] + taps[8]) / 2);
      return taps.sort((a, b) => a - b);
    });
    console.log(`  ${jitter} ms at ${bpm}: ${cells.join(" | ")}`);
  }
}

console.log("First lock, new math (old lock 2+ BPM off in brackets)");
for (const jitter of [12, 20, 30]) {
  for (const bpm of [70, 90, 128, 174]) {
    let locks = 0, wrong = 0, taken = 0, oldLocks = 0, oldWrong = 0, restarts = 0;
    for (let k = 0; k < RUNS; k += 1) {
      const taps = beats(40, bpm, jitter);
      const tempo = new TapTempo();
      let found = false;
      taps.forEach((t, i) => {
        const reading = tempo.tap(t);
        if (i > 0 && reading.result === "started") restarts += 1;
        if (!found && reading.locked) {
          found = true;
          locks += 1;
          taken += i + 1;
          if (Math.abs(reading.bpm - bpm) >= 2) wrong += 1;
        }
      });
      for (let i = 6; i <= 40; i += 1) {
        const reading = oldReading(taps.slice(0, i));
        if (!reading.locked) continue;
        oldLocks += 1;
        if (Math.abs(reading.bpm - bpm) >= 2) oldWrong += 1;
        break;
      }
    }
    console.log(
      `  ${jitter} ms at ${bpm}: 2+ off ${pct(wrong, locks)} (${pct(oldWrong, oldLocks)}), after ${(taken / locks).toFixed(1)} taps, locked ${pct(locks, RUNS)}, false restarts ${pct(restarts, RUNS)}`,
    );
  }
}

console.log("Tempo change after 16 taps (20 ms): taps until within 2 BPM and locked");
for (const [from, to] of [[128, 174], [174, 87], [87, 174], [120, 126], [128, 131], [90, 140]]) {
  let total = 0, done = 0;
  for (let k = 0; k < RUNS / 4; k += 1) {
    const tempo = new TapTempo();
    let t = 1000;
    for (let i = 0; i < 16; i += 1) { tempo.tap(t + gauss() * 20); t += 60000 / from; }
    t += 60000 / to - 60000 / from;
    for (let i = 1; i <= 60; i += 1) {
      const reading = tempo.tap(t + gauss() * 20);
      t += 60000 / to;
      if (reading.locked && Math.abs(reading.bpm - to) < 2) { total += i; done += 1; break; }
    }
  }
  console.log(`  ${from} to ${to}: ${(total / done).toFixed(1)} taps, settled ${pct(done, RUNS / 4)}`);
}

console.log("Small tempo change after 24 taps (20 ms): taps spent locked on the wrong tempo (2+ BPM off)");
for (const [from, to] of [[120, 126], [126, 120], [128, 131], [170, 176], [120, 123]]) {
  let stale = 0, worst = 0, settled = 0;
  for (let k = 0; k < RUNS / 4; k += 1) {
    const tempo = new TapTempo();
    let t = 1000;
    for (let i = 0; i < 24; i += 1) { tempo.tap(t + gauss() * 20); t += 60000 / from; }
    t += 60000 / to - 60000 / from;
    let wrong = 0, ok = 0;
    for (let i = 1; i <= 60; i += 1) {
      const reading = tempo.tap(t + gauss() * 20);
      t += 60000 / to;
      if (reading.locked && Math.abs(reading.bpm - to) >= 2) wrong += 1;
      if (!ok && reading.locked && Math.abs(reading.bpm - to) < 1) ok = i;
    }
    stale += wrong; worst = Math.max(worst, wrong); settled += ok || 60;
  }
  console.log(`  ${from} to ${to}: ${(stale / (RUNS / 4)).toFixed(1)} on average, ${worst} at most, right within 1 BPM after ${(settled / (RUNS / 4)).toFixed(1)}`);
}

console.log("Messy starts and wandering taps (20 ms, 128 BPM): error after 16 taps, first locks 2+ off");
const messy = {
  "first tap 150 ms late": () => beats(16, 128, 20).map((t, i) => (i ? t : t + 150)),
  "stray after tap 2": () => { const b = beats(16, 128, 20); return [...b, (b[1] + b[2]) / 2].sort((x, y) => x - y); },
  "missed tap 3": () => beats(17, 128, 20).filter((_, i) => i !== 2),
  "double tap": () => { const b = beats(16, 128, 20); return [...b, b[9] + 80].sort((x, y) => x - y); },
  "wandering": () => { let drift = 0; return beats(16, 128, 0).map((t) => t + (drift = drift * 0.7 + gauss() * 15)); },
};
for (const [name, make] of Object.entries(messy)) {
  let error = 0, locks = 0, wrong = 0;
  for (let k = 0; k < RUNS; k += 1) {
    const tempo = new TapTempo();
    let reading, found = false;
    for (const t of make()) {
      reading = tempo.tap(t);
      if (!found && reading.locked) { found = true; locks += 1; if (Math.abs(reading.bpm - 128) >= 2) wrong += 1; }
    }
    error += Math.abs(reading.bpm - 128);
  }
  console.log(`  ${name}: ${(error / RUNS).toFixed(1)} BPM, ${pct(wrong, locks)} of ${pct(locks, RUNS)} locked`);
}

console.log("Ragged tapping (even spread, 32 taps at 128): runs that ever lock, and lock 2+ BPM off");
for (const spread of [60, 100, 160, 230]) {
  let locks = 0, wrong = 0;
  for (let k = 0; k < RUNS; k += 1) {
    const tempo = new TapTempo();
    let locked = false, off = false;
    for (let i = 0; i < 32; i += 1) {
      const reading = tempo.tap(1000 + i * 468.75 + (random() * 2 - 1) * spread);
      if (reading.locked) { locked = true; if (Math.abs(reading.bpm - 128) >= 2) off = true; }
    }
    locks += locked; wrong += off;
  }
  console.log(`  up to ${spread} ms off: ${pct(locks, RUNS)} lock, ${pct(wrong, RUNS)} wrong`);
}
