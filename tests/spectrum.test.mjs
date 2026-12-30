import assert from "node:assert/strict";
import test from "node:test";
import { BANDS, FastSpectrum, SPECTRUM_SAMPLES } from "../app/fast-spectrum.ts";
import {
  SPECTRUM_MARKS,
  SpectrumMeter,
  spectrumPosition,
} from "../app/spectrum.ts";

const RATE = 48000;

const analyser = new FastSpectrum(RATE);
/** The power in each window for the sound that ends at sample `end`. */
const hear = (sample, end = SPECTRUM_SAMPLES) =>
  analyser.analyse(
    Float32Array.from({ length: SPECTRUM_SAMPLES }, (_, n) =>
      sample(end - SPECTRUM_SAMPLES + n),
    ),
  );
const tone = (hz, gain = 0.3) => (n) => gain * Math.sin((2 * Math.PI * hz * n) / RATE);
const settle = (meter, powers, frames = 120) => {
  for (let i = 0; i < frames; i += 1) meter.update(powers, 1000 / 60);
};
const tallest = (meter) => meter.levels.indexOf(Math.max(...meter.levels));

test("each marked tone lights the bar at its place", () => {
  for (const count of [48, 96]) {
    for (const { hz } of SPECTRUM_MARKS) {
      const meter = new SpectrumMeter(count, RATE);
      settle(meter, hear(tone(hz)));
      const place = Math.floor(spectrumPosition(hz) * count);
      assert.ok(Math.abs(tallest(meter) - place) <= 1, `${hz} Hz in ${count} bars`);
      assert.ok(meter.levels[tallest(meter)] > 0.85);
    }
  }
});

test("a kick at 55 Hz and a bass note at 110 Hz show as two bumps", () => {
  const meter = new SpectrumMeter(48, RATE);
  const [kick, bass] = [tone(55), tone(110)];
  settle(meter, hear((n) => kick(n) + bass(n)));
  const at = (hz) => meter.levels[Math.floor(spectrumPosition(hz) * 48)];
  assert.ok(at(78) < Math.min(at(55), at(110)) - 0.15);
});

test("the change between windows leaves no step", () => {
  let seed = 5;
  const noise = Float32Array.from({ length: RATE * 4 }, () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  });
  // Average many looks at the noise so only a step would be left.
  const sums = BANDS.map(() => 0);
  for (let end = SPECTRUM_SAMPLES; end < noise.length; end += 480) {
    analyser.analyse(noise.subarray(0, end)).forEach((power, band) => {
      const width = RATE / BANDS[band].fftSize;
      for (let k = Math.ceil(1000 / width); k < 8000 / width; k += 1) {
        sums[band] += power[k];
      }
    });
  }
  const decibels = sums.map((sum) => 10 * Math.log10(sum));
  const spread = Math.max(...decibels) - Math.min(...decibels);
  assert.ok(spread < 1, String(decibels));
});

test("quiet and loud music fill the display alike, silence does not", () => {
  const heights = [0.004, 0.5].map((gain) => {
    const meter = new SpectrumMeter(48, RATE);
    settle(meter, hear(tone(1000, gain)));
    return Math.max(...meter.levels);
  });
  assert.ok(Math.abs(heights[0] - heights[1]) < 0.05, String(heights));
  const silent = new SpectrumMeter(48, RATE);
  settle(silent, hear(() => 0));
  assert.equal(Math.max(...silent.levels), 0);
});

test("bars fall slowly and peaks hold, at any frame rate", () => {
  const after = [60, 120].map((fps) => {
    const meter = new SpectrumMeter(48, RATE);
    settle(meter, hear(tone(1000)));
    const bar = tallest(meter);
    const quiet = hear(() => 0);
    for (let i = 0; i < fps * 0.3; i += 1) meter.update(quiet, 1000 / fps);
    return [meter.levels[bar], meter.peaks[bar]];
  });
  assert.ok(Math.abs(after[0][0] - after[1][0]) < 0.02);
  assert.ok(after[0][0] < 0.3 && after[0][1] > 0.85, String(after));
});

test("a new sound is on screen within one frame", () => {
  for (const hz of [55, 110, 400, 1500, 9000]) {
    const meter = new SpectrumMeter(48, RATE);
    const start = RATE;
    const note = tone(hz);
    const sound = (n) => (n >= start ? note(n - start) : 0);
    const bar = Math.floor(spectrumPosition(hz) * 48);
    settle(meter, hear(() => 0));
    meter.update(hear(sound, start + Math.round(RATE / 60)), 1000 / 60);
    const first = meter.levels[bar];
    for (let ms = 20; ms <= 200; ms += 4) {
      meter.update(hear(sound, start + (ms * RATE) / 1000), 4);
    }
    assert.ok(first > 0.9 * meter.levels[bar], `${hz} Hz: ${first}`);
  }
});
