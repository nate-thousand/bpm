import assert from "node:assert/strict";
import test from "node:test";
import {
  FAST_FFT,
  SLOW_FFT,
  SPECTRUM_MARKS,
  SpectrumMeter,
  spectrumPosition,
} from "../app/spectrum.ts";

const RATE = 48000;

/** What an AnalyserNode reports: a Blackman window, then dB per bin. */
function analyse(size, sample) {
  const out = new Float32Array(size / 2);
  const input = Float64Array.from({ length: size }, (_, n) => {
    const a = (2 * Math.PI * n) / size;
    return sample(n) * (0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a));
  });
  // A plain transform, only for the bins a test needs to be quick.
  return { input, out };
}
function spectrum(size, sample) {
  const { input } = analyse(size, sample);
  const re = Float64Array.from(input);
  const im = new Float64Array(size);
  for (let i = 1, j = 0; i < size; i += 1) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= size; len <<= 1) {
    const half = len / 2;
    for (let s = 0; s < size; s += len) {
      for (let k = 0; k < half; k += 1) {
        const c = Math.cos((-2 * Math.PI * k) / len);
        const d = Math.sin((-2 * Math.PI * k) / len);
        const b = s + k + half;
        const tr = re[b] * c - im[b] * d;
        const ti = re[b] * d + im[b] * c;
        re[b] = re[s + k] - tr;
        im[b] = im[s + k] - ti;
        re[s + k] += tr;
        im[s + k] += ti;
      }
    }
  }
  return Float32Array.from({ length: size / 2 }, (_, k) =>
    20 * Math.log10(Math.hypot(re[k], im[k]) / size),
  );
}
const both = (sample) => [spectrum(FAST_FFT, sample), spectrum(SLOW_FFT, sample)];
const tone = (hz, gain = 0.3) => (n) => gain * Math.sin((2 * Math.PI * hz * n) / RATE);
const settle = (meter, [fast, slow], frames = 120) => {
  for (let i = 0; i < frames; i += 1) meter.update(fast, slow, 1000 / 60);
};
const tallest = (meter) => meter.levels.indexOf(Math.max(...meter.levels));

test("each marked tone lights the bar at its place", () => {
  for (const count of [48, 96]) {
    for (const { hz } of SPECTRUM_MARKS) {
      const meter = new SpectrumMeter(count, RATE);
      settle(meter, both(tone(hz)));
      const place = Math.floor(spectrumPosition(hz) * count);
      assert.ok(Math.abs(tallest(meter) - place) <= 1, `${hz} Hz in ${count} bars`);
      assert.ok(meter.levels[tallest(meter)] > 0.85);
    }
  }
});

test("a kick at 55 Hz and a bass note at 110 Hz show as two bumps", () => {
  const meter = new SpectrumMeter(48, RATE);
  const [kick, bass] = [tone(55), tone(110)];
  settle(meter, both((n) => kick(n) + bass(n)));
  const at = (hz) => meter.levels[Math.floor(spectrumPosition(hz) * 48)];
  assert.ok(at(78) < Math.min(at(55), at(110)) - 0.3);
});

test("the change between the two analyses leaves no step", () => {
  let seed = 5;
  const noise = Float64Array.from({ length: SLOW_FFT }, () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * 0.4;
  });
  // Average several windows of noise so only the step would be left.
  const fast = new Float64Array(FAST_FFT / 2);
  const slow = spectrum(SLOW_FFT, (n) => noise[n]);
  for (let w = 0; w < 4; w += 1) {
    spectrum(FAST_FFT, (n) => noise[n + w * FAST_FFT]).forEach((db, k) => {
      fast[k] += 10 ** (db / 10) / 4;
    });
  }
  const power = (bins, width, lo, hi) => {
    let sum = 0;
    for (let k = Math.ceil(lo / width); k < hi / width; k += 1) sum += bins[k];
    return 10 * Math.log10(sum);
  };
  const a = power(fast, RATE / FAST_FFT, 400, 6000);
  const b = power(slow.map((db) => 10 ** (db / 10)), RATE / SLOW_FFT, 400, 6000);
  assert.ok(Math.abs(a - b) < 1, `${a} and ${b} dB`);
});

test("quiet and loud music fill the display alike, silence does not", () => {
  const heights = [0.004, 0.5].map((gain) => {
    const meter = new SpectrumMeter(48, RATE);
    settle(meter, both(tone(1000, gain)));
    return Math.max(...meter.levels);
  });
  assert.ok(Math.abs(heights[0] - heights[1]) < 0.05, String(heights));
  const silent = new SpectrumMeter(48, RATE);
  settle(silent, both(() => 0));
  assert.equal(Math.max(...silent.levels), 0);
});

test("bars fall slowly and peaks hold, at any frame rate", () => {
  const after = [60, 120].map((fps) => {
    const meter = new SpectrumMeter(48, RATE);
    settle(meter, both(tone(1000)));
    const bar = tallest(meter);
    const quiet = both(() => 0);
    for (let i = 0; i < fps * 0.3; i += 1) meter.update(...quiet, 1000 / fps);
    return [meter.levels[bar], meter.peaks[bar]];
  });
  assert.ok(Math.abs(after[0][0] - after[1][0]) < 0.02);
  assert.ok(after[0][0] < 0.3 && after[0][1] > 0.85, String(after));
});

test("the beat lifts only the lows", () => {
  const meter = new SpectrumMeter(48, RATE);
  const [low, high] = [tone(60, 0.1), tone(4000, 0.3)];
  const sound = both((n) => low(n) + high(n));
  settle(meter, sound);
  const at = (hz) => Math.floor(spectrumPosition(hz) * 48);
  const before = [meter.levels[at(60)], meter.levels[at(4000)]];
  meter.beat();
  for (let i = 0; i < 3; i += 1) meter.update(...sound, 1000 / 60);
  assert.ok(meter.levels[at(60)] > before[0] + 0.03);
  assert.ok(Math.abs(meter.levels[at(4000)] - before[1]) < 0.01);
});
