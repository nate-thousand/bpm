// Synthetic genre suite. Each case is a short drum-and-bass-line sketch of a
// style that tempo trackers find easy or hard, rendered deterministically so
// results are comparable run to run. Truth is the tempo a DJ would call it.

export const SAMPLE_RATE = 44100;

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296 - 0.5;
  };
}

// --- instruments: each returns a Float32Array to mix in at the event time ---

function kick(vel, random) {
  const n = Math.round(SAMPLE_RATE * 0.35);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    phase += (2 * Math.PI * (48 + 110 * Math.exp(-t * 32))) / SAMPLE_RATE;
    const click = i < 90 ? random() * 0.3 : 0;
    out[i] = vel * (0.9 * Math.exp(-t * 8) * Math.sin(phase) + click);
  }
  return out;
}

function snare(vel, random) {
  const n = Math.round(SAMPLE_RATE * 0.25);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    out[i] =
      vel *
      (0.45 * Math.exp(-t * 22) * random() * 2 +
        0.3 * Math.exp(-t * 30) * Math.sin(2 * Math.PI * 185 * t));
  }
  return out;
}

function highNoise(vel, random, seconds, decay) {
  const n = Math.round(SAMPLE_RATE * seconds);
  const out = new Float32Array(n);
  let low = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const x = random() * 2;
    low += 0.35 * (x - low);
    out[i] = vel * Math.exp(-t * decay) * (x - low);
  }
  return out;
}

const hat = (vel, random) => highNoise(vel * 0.35, random, 0.06, 70);
const openHat = (vel, random) => highNoise(vel * 0.3, random, 0.3, 12);
const shaker = (vel, random) => highNoise(vel * 0.18, random, 0.09, 40);
const ride = (vel, random) => {
  const out = highNoise(vel * 0.22, random, 0.5, 6);
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    out[i] += vel * 0.08 * Math.exp(-t * 5) * Math.sin(2 * Math.PI * 3150 * t);
  }
  return out;
};

function rim(vel) {
  const n = Math.round(SAMPLE_RATE * 0.05);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    out[i] = vel * 0.4 * Math.exp(-t * 90) * Math.sin(2 * Math.PI * 1700 * t);
  }
  return out;
}

function tone(freq, vel, seconds, decay, harmonics = 1) {
  const n = Math.round(SAMPLE_RATE * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const attack = Math.min(1, t / 0.008);
    let v = 0;
    for (let h = 1; h <= harmonics; h += 1) {
      v += Math.sin(2 * Math.PI * freq * h * t) / h;
    }
    out[i] = vel * attack * Math.exp(-t * decay) * v;
  }
  return out;
}

const bass = (freq, vel = 0.35, seconds = 0.4) => tone(freq, vel, seconds, 4, 3);
const stab = (freq, vel = 0.12) => {
  const a = tone(freq, vel, 0.18, 14, 4);
  const b = tone(freq * 1.26, vel, 0.18, 14, 4);
  const c = tone(freq * 1.5, vel, 0.18, 14, 4);
  return a.map((v, i) => v + b[i] + c[i]);
};

// --- pattern rendering ---

/**
 * `beatAt(n)` maps a beat number (can be fractional) to seconds, which lets a
 * case drift, swing or change tempo. Events are [beat, instrument, ...args].
 */
export function render({ seconds, beatAt, bars, eventsPerBar, beatsPerBar = 4, seed, pad = 0.04, jitterMs = 0 }) {
  const random = rng(seed);
  const out = new Float32Array(Math.round(SAMPLE_RATE * seconds));
  const jitter = rng(seed + 7);
  for (let bar = 0; bar < bars; bar += 1) {
    for (const [beat, make] of eventsPerBar(bar)) {
      const time =
        beatAt(bar * beatsPerBar + beat) + (jitterMs * jitter() * 2) / 1000;
      if (time < 0 || time >= seconds) continue;
      const sound = make(random);
      const start = Math.round(time * SAMPLE_RATE);
      for (let i = 0; i < sound.length && start + i < out.length; i += 1) {
        out[start + i] += sound[i];
      }
    }
  }
  // A quiet sustained pad so the signal is never just isolated clicks.
  if (pad > 0) {
    for (let i = 0; i < out.length; i += 1) {
      const t = i / SAMPLE_RATE;
      out[i] +=
        pad *
        (Math.sin(2 * Math.PI * 220 * t) +
          0.7 * Math.sin(2 * Math.PI * 277.2 * t) +
          0.5 * Math.sin(2 * Math.PI * 329.6 * t));
    }
  }
  // Light noise floor.
  const noise = rng(seed + 99);
  for (let i = 0; i < out.length; i += 1) out[i] += 0.006 * noise();
  return out;
}

export const steady = (bpm, offset = 0.21) => (beat) => (beat - offset) * (60 / bpm);
export const swing = (bpm, amount, offset = 0.17) => (beat) => {
  // Delay every off-eighth: 0.5 is straight, 0.66 is triplet swing.
  const whole = Math.floor(beat);
  const swung = Math.abs(beat - whole - 0.5) < 1e-6 ? whole + amount : beat;
  return (swung - offset) * (60 / bpm);
};

export const k = (v = 1) => (r) => kick(v, r);
export const s = (v = 1) => (r) => snare(v, r);
export const h = (v = 1) => (r) => hat(v, r);
export const oh = (v = 1) => (r) => openHat(v, r);
export const sh = (v = 1) => (r) => shaker(v, r);
export const rd = (v = 1) => (r) => ride(v, r);
export const rm = (v = 1) => () => rim(v);
export const b = (f, v, len) => () => bass(f, v, len);
export const st = (f, v) => () => stab(f, v);

const SECONDS = 20;

/** Each case: { id, genre, truth, why, audio(): Float32Array, changeAt? } */
export const SYNTH_CASES = [
  {
    id: "house-124",
    genre: "House",
    truth: 124,
    why: "Four on the floor. The easy case every counter should nail.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 1, bars: 20, beatAt: steady(124),
        eventsPerBar: () => [
          [0, k()], [1, k()], [2, k()], [3, k()],
          [0.5, oh()], [1.5, oh()], [2.5, oh()], [3.5, oh()],
          [1, s(0.5)], [3, s(0.5)],
          [0.5, b(55)], [1.5, b(55)], [2.5, b(65)], [3.5, b(49)],
        ],
      }),
  },
  {
    id: "techno-132",
    genre: "Techno",
    truth: 132,
    why: "Relentless kick with a rolling sixteenth bass.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 2, bars: 22, beatAt: steady(132),
        eventsPerBar: () => [
          [0, k()], [1, k()], [2, k()], [3, k()],
          ...[0.25, 0.5, 0.75, 1.25, 1.5, 1.75, 2.25, 2.5, 2.75, 3.25, 3.5, 3.75].map(
            (beat) => [beat, b(41, 0.22, 0.12)],
          ),
          ...[0.5, 1.5, 2.5, 3.5].map((beat) => [beat, h()]),
        ],
      }),
  },
  {
    id: "boom-bap-90",
    genre: "Hip-hop",
    truth: 90,
    why: "Swung hats, kick off the grid, snare on 2 and 4.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 3, bars: 8, beatAt: swing(90, 0.62),
        eventsPerBar: (bar) => [
          [0, k()], [1.5, k(0.8)], [2.5, k(0.9)], ...(bar % 2 ? [[3.5, k(0.7)]] : []),
          [1, s()], [3, s()],
          ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((beat) => [beat, h(beat % 1 ? 0.6 : 1)]),
          [0, b(49, 0.4, 0.6)], [2.5, b(44, 0.4, 0.4)],
        ],
      }),
  },
  {
    id: "trap-140",
    genre: "Trap",
    truth: 140,
    why: "Half-time feel: snare on 3 only. Most counters say 70.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 4, bars: 12, beatAt: steady(140),
        eventsPerBar: (bar) => [
          [0, k()], [1.75, k(0.8)], ...(bar % 2 ? [[3.25, k(0.7)]] : [[2.5, k(0.7)]]),
          [2, s()],
          ...Array.from({ length: 8 }, (_, i) => [i * 0.5, h(0.8)]),
          ...(bar % 2 ? [3.5, 3.6667, 3.8333].map((beat) => [beat, h(0.6)]) : []),
          [0, b(36.7, 0.5, 1.2)],
        ],
      }),
  },
  {
    id: "dnb-174",
    genre: "Drum & bass",
    truth: 174,
    why: "Two-step break at 174. The half-time 87 trap.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 5, bars: 15, beatAt: steady(174),
        eventsPerBar: () => [
          [0, k()], [2.5, k(0.9)],
          [1, s()], [3, s()],
          ...Array.from({ length: 8 }, (_, i) => [i * 0.5, h(0.7)]),
          [0, b(43.6, 0.45, 0.9)], [2.5, b(49, 0.4, 0.6)],
        ],
      }),
  },
  {
    id: "breakbeat-136",
    genre: "Breakbeat",
    truth: 136,
    why: "Syncopated break: kicks and snares rarely land on the beat together.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 6, bars: 12, beatAt: steady(136),
        eventsPerBar: (bar) => [
          [0, k()], [0.5, k(0.8)], [2.25, k(0.85)], [2.5, k(0.7)],
          [1, s()], [1.75, s(0.5)], [3, s()], ...(bar % 4 === 3 ? [[3.5, s(0.7)], [3.75, s(0.6)]] : [[3.25, s(0.4)]]),
          ...Array.from({ length: 8 }, (_, i) => [i * 0.5, rd(0.5)]),
          [0, b(55, 0.35, 0.5)], [2.25, b(61.7, 0.35, 0.5)],
        ],
      }),
  },
  {
    id: "reggae-one-drop-75",
    genre: "Reggae",
    truth: 75,
    why: "One drop: kick and rim only on 3, skank on the off-beats.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 7, bars: 7, beatAt: steady(75),
        eventsPerBar: () => [
          [2, k()], [2, rm()],
          ...[0.5, 1.5, 2.5, 3.5].map((beat) => [beat, st(220)]),
          ...Array.from({ length: 8 }, (_, i) => [i * 0.5, h(0.5)]),
          [0, b(55, 0.4, 0.5)], [1, b(65.4, 0.35, 0.4)], [2.5, b(49, 0.35, 0.4)],
        ],
      }),
  },
  {
    id: "rock-drift-118",
    genre: "Live rock",
    truth: 118,
    why: "Human drummer: tempo breathes ±1.5% and every hit is up to 12ms off.",
    audio: () => {
      const base = 60 / 118;
      // Integrate a slowly varying tempo.
      const beatAt = (beat) =>
        (beat - 0.2) * base + Math.sin(beat / 6) * base * 0.015 * 6;
      return render({
        seconds: SECONDS, seed: 8, bars: 11, beatAt, jitterMs: 12,
        eventsPerBar: () => [
          [0, k()], [2, k()], [2.5, k(0.7)],
          [1, s()], [3, s()],
          ...Array.from({ length: 8 }, (_, i) => [i * 0.5, oh(0.5)]),
          [0, b(41.2, 0.4, 0.45)], [1, b(41.2, 0.35, 0.45)], [2, b(49, 0.4, 0.45)], [3, b(55, 0.35, 0.45)],
        ],
      });
    },
  },
  {
    id: "downtempo-no-kick-96",
    genre: "Downtempo",
    truth: 96,
    why: "No kick at all. Shaker, rim and a bass line carry the pulse.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 9, bars: 9, beatAt: steady(96), pad: 0.08,
        eventsPerBar: () => [
          [1, rm()], [3, rm()], [3.75, rm(0.5)],
          ...Array.from({ length: 16 }, (_, i) => [i * 0.25, sh(i % 2 ? 0.5 : 1)]),
          [0, b(55, 0.3, 1.2)], [2, b(61.7, 0.3, 1.2)],
        ],
      }),
  },
  {
    id: "jazz-swing-160",
    genre: "Jazz",
    truth: 160,
    why: "Ride cymbal and walking bass, no backbeat. Felt at 160 or 80.",
    audio: () =>
      render({
        seconds: SECONDS, seed: 10, bars: 14, beatAt: swing(160, 0.66),
        eventsPerBar: (bar) => [
          [0, rd()], [1, rd()], [1.5, rd(0.6)], [2, rd()], [3, rd()], [3.5, rd(0.6)],
          [1, h(0.6)], [3, h(0.6)],
          ...[0, 1, 2, 3].map((beat) => [beat, b([41.2, 46.2, 49, 55][(beat + bar) % 4], 0.35, 0.35)]),
        ],
      }),
  },
  {
    id: "tempo-change-120-to-128",
    genre: "Mix transition",
    truth: 128,
    changeAt: 8,
    why: "Plays 120 for 8 seconds, then 128. Measures how fast it re-locks.",
    audio: () => {
      const switchSeconds = 8;
      const switchBeat = switchSeconds / (60 / 120);
      const beatAt = (beat) =>
        beat < switchBeat
          ? beat * (60 / 120)
          : switchSeconds + (beat - switchBeat) * (60 / 128);
      return render({
        seconds: SECONDS, seed: 11, bars: 11, beatAt,
        eventsPerBar: () => [
          [0, k()], [1, k()], [2, k()], [3, k()],
          [1, s(0.6)], [3, s(0.6)],
          ...[0.5, 1.5, 2.5, 3.5].map((beat) => [beat, oh()]),
        ],
      });
    },
  },
];
