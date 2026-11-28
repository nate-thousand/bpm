// "Phone in a room" degradation. A phone mic rolls off the sub bass that
// carries most kicks, the room adds reverb, and people talk over it. Running
// every clip clean and through this tells us what the app hears in a club.

const SAMPLE_RATE = 44100;

function biquad(input, { type, freq, q = 0.707 }) {
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  let b0, b1, b2;
  if (type === "highpass") {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
  } else {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
  }
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

function reverb(input, wet) {
  // Schroeder: four parallel combs into two allpasses.
  const combs = [1557, 1617, 1491, 1422].map((delay) => ({
    buffer: new Float32Array(delay), index: 0, feedback: 0.8,
  }));
  const allpasses = [225, 556].map((delay) => ({
    buffer: new Float32Array(delay), index: 0,
  }));
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    let sum = 0;
    for (const comb of combs) {
      const delayed = comb.buffer[comb.index];
      comb.buffer[comb.index] = input[i] + delayed * comb.feedback;
      comb.index = (comb.index + 1) % comb.buffer.length;
      sum += delayed;
    }
    let y = sum * 0.25;
    for (const ap of allpasses) {
      const delayed = ap.buffer[ap.index];
      const v = y + delayed * 0.5;
      ap.buffer[ap.index] = v;
      ap.index = (ap.index + 1) % ap.buffer.length;
      y = delayed - v * 0.5;
    }
    out[i] = input[i] * (1 - wet) + y * wet;
  }
  return out;
}

function rms(samples) {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export function phoneInRoom(input, { seed = 1 } = {}) {
  let audio = biquad(input, { type: "highpass", freq: 150 });
  audio = biquad(audio, { type: "lowpass", freq: 7000 });
  audio = reverb(audio, 0.3);

  // Crowd: band-limited noise with a slow swell, about 15 dB under the music.
  let state = seed >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296 - 0.5;
  };
  const crowd = new Float32Array(audio.length);
  let low = 0;
  for (let i = 0; i < crowd.length; i += 1) {
    low += 0.08 * (random() - low);
    const swell = 0.7 + 0.3 * Math.sin((2 * Math.PI * i) / (44100 * 3.7));
    crowd[i] = low * swell;
  }
  const filteredCrowd = biquad(crowd, { type: "highpass", freq: 250 });
  const gain = (rms(audio) / Math.max(rms(filteredCrowd), 1e-9)) * 0.18;

  // Phone input gain: normalize toward a typical level and soft-clip.
  const out = new Float32Array(audio.length);
  const level = 0.12 / Math.max(rms(audio), 1e-9);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Math.tanh((audio[i] + filteredCrowd[i] * gain) * level);
  }
  return out;
}
