// Front end and read-out for the Beat This! neural beat tracker (CPJKU,
// MIT license; small model, ONNX). Pure code with no DOM or ONNX access, so
// the worker, the page and the Node tests share it.
//
// The model wants a log-mel spectrogram exactly like its training data:
// 22050 Hz mono, 1024-point periodic Hann STFT, hop 441 (50 frames a
// second), magnitude scaled by 1/sqrt(1024), 128 slaney mel bands from 30 to
// 11000 Hz (torchaudio, no band normalization), then log1p(1000 x). It
// returns beat and downbeat logits for every frame.

export const NEURAL_RATE = 22050;
export const NEURAL_FFT = 1024;
export const NEURAL_HOP = 441;
export const NEURAL_FPS = NEURAL_RATE / NEURAL_HOP;
export const NEURAL_MELS = 128;
const MEL_MIN_HZ = 30;
const MEL_MAX_HZ = 11000;

/** Streaming windowed-sinc resampler (any rate to any rate). */
export class Resampler {
  private readonly ratio: number;
  private readonly cutoff: number;
  private readonly taps = 16;
  private history: Float32Array;
  private filled = 0;
  /** Position of the next output sample, in input samples since start. */
  private position = 0;
  private consumed = 0;

  constructor(inputRate: number, outputRate = NEURAL_RATE) {
    this.ratio = inputRate / outputRate;
    // Keep a little below the lower Nyquist so nothing folds back.
    this.cutoff = Math.min(1, 1 / this.ratio) * 0.92;
    this.history = new Float32Array(4096);
  }

  /** Feeds input samples; returns the output samples now available. */
  process(input: Float32Array): Float32Array {
    // Append input to history (kept from `consumed`).
    if (this.filled + input.length > this.history.length) {
      const grown = new Float32Array(
        Math.max(this.history.length * 2, this.filled + input.length),
      );
      grown.set(this.history.subarray(0, this.filled));
      this.history = grown;
    }
    this.history.set(input, this.filled);
    this.filled += input.length;

    const out: number[] = [];
    const span = Math.ceil(this.taps / this.cutoff);
    while (this.position + span < this.consumed + this.filled) {
      const center = this.position - this.consumed;
      const first = Math.max(0, Math.ceil(center - span));
      const last = Math.min(this.filled - 1, Math.floor(center + span));
      let sum = 0;
      for (let i = first; i <= last; i += 1) {
        const x = (i - center) * this.cutoff;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = (i - center) / span;
        const window = 0.5 + 0.5 * Math.cos(Math.PI * w);
        sum += this.history[i] * sinc * window;
      }
      out.push(sum * this.cutoff);
      this.position += this.ratio;
    }

    // Drop input that no future output needs.
    const keepFrom = Math.max(
      0,
      Math.floor(this.position - this.consumed - span) - 1,
    );
    if (keepFrom > 0) {
      this.history.copyWithin(0, keepFrom, this.filled);
      this.filled -= keepFrom;
      this.consumed += keepFrom;
    }
    return Float32Array.from(out);
  }
}

function hzToMel(hz: number) {
  // Slaney: linear below 1 kHz, logarithmic above.
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  return hz >= minLogHz
    ? minLogMel + Math.log(hz / minLogHz) / logStep
    : hz / fSp;
}

function melToHz(mel: number) {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  return mel >= minLogMel
    ? minLogHz * Math.exp(logStep * (mel - minLogMel))
    : fSp * mel;
}

/** torchaudio.functional.melscale_fbanks(norm=None, mel_scale="slaney"). */
export function melFilterbank() {
  const bins = NEURAL_FFT / 2 + 1;
  const freqs = Array.from(
    { length: bins },
    (_, i) => (i * (NEURAL_RATE / 2)) / (bins - 1),
  );
  const mMin = hzToMel(MEL_MIN_HZ);
  const mMax = hzToMel(MEL_MAX_HZ);
  const points = Array.from({ length: NEURAL_MELS + 2 }, (_, i) =>
    melToHz(mMin + ((mMax - mMin) * i) / (NEURAL_MELS + 1)),
  );
  // Sparse rows: [first bin, weights...] per mel band.
  return Array.from({ length: NEURAL_MELS }, (_, m) => {
    const lower = points[m];
    const center = points[m + 1];
    const upper = points[m + 2];
    const weights: number[] = [];
    let first = -1;
    for (let k = 0; k < bins; k += 1) {
      const down = (freqs[k] - lower) / (center - lower);
      const up = (upper - freqs[k]) / (upper - center);
      const w = Math.max(0, Math.min(down, up));
      if (w > 0) {
        if (first < 0) first = k;
        weights[k - first] = w;
      } else if (first >= 0) break;
    }
    return { first: Math.max(0, first), weights: Float32Array.from(weights) };
  });
}

/** In-place radix-2 FFT. */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const cos = Math.cos(step * k);
        const sin = Math.sin(step * k);
        const a = start + k;
        const b = a + half;
        const tr = re[b] * cos - im[b] * sin;
        const ti = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/**
 * Streaming log-mel spectrogram at 50 frames a second. Push 22050 Hz audio;
 * keeps the most recent `maxFrames` frames.
 */
export class LogMelStream {
  private readonly window: Float32Array;
  private readonly bank = melFilterbank();
  private readonly re = new Float32Array(NEURAL_FFT);
  private readonly im = new Float32Array(NEURAL_FFT);
  private readonly mag = new Float32Array(NEURAL_FFT / 2 + 1);
  private samples: Float32Array;
  private sampleCount = 0;
  private nextFrameStart = 0;
  private readonly frames: Float32Array;
  private frameCount = 0;

  readonly maxFrames: number;

  constructor(maxFrames: number) {
    this.maxFrames = maxFrames;
    this.window = Float32Array.from(
      { length: NEURAL_FFT },
      (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / NEURAL_FFT),
    );
    this.samples = new Float32Array(NEURAL_FFT * 4);
    this.frames = new Float32Array(maxFrames * NEURAL_MELS);
  }

  get length() {
    return Math.min(this.frameCount, this.maxFrames);
  }

  get total() {
    return this.frameCount;
  }

  reset() {
    this.sampleCount = 0;
    this.nextFrameStart = 0;
    this.frameCount = 0;
  }

  push(input: Float32Array) {
    for (let i = 0; i < input.length; i += 1) {
      if (this.sampleCount === this.samples.length) {
        // Keep the tail that the next frame still needs.
        const keep = this.sampleCount - this.nextFrameStart;
        this.samples.copyWithin(0, this.nextFrameStart, this.sampleCount);
        this.sampleCount = keep;
        this.nextFrameStart = 0;
      }
      this.samples[this.sampleCount++] = input[i];
      if (this.sampleCount - this.nextFrameStart >= NEURAL_FFT) {
        this.frame(this.nextFrameStart);
        this.nextFrameStart += NEURAL_HOP;
      }
    }
  }

  private frame(start: number) {
    const { re, im, mag, window } = this;
    for (let n = 0; n < NEURAL_FFT; n += 1) {
      re[n] = this.samples[start + n] * window[n];
      im[n] = 0;
    }
    fft(re, im);
    const scale = 1 / Math.sqrt(NEURAL_FFT);
    for (let k = 0; k < mag.length; k += 1) {
      mag[k] = Math.hypot(re[k], im[k]) * scale;
    }
    const row = (this.frameCount % this.maxFrames) * NEURAL_MELS;
    for (let m = 0; m < NEURAL_MELS; m += 1) {
      const { first, weights } = this.bank[m];
      let sum = 0;
      for (let j = 0; j < weights.length; j += 1) sum += weights[j] * mag[first + j];
      this.frames[row + m] = Math.log1p(1000 * sum);
    }
    this.frameCount += 1;
  }

  /** The most recent `count` frames, oldest first, as [count * 128]. */
  latest(count: number) {
    const n = Math.min(count, this.length);
    const out = new Float32Array(n * NEURAL_MELS);
    const start = this.frameCount - n;
    for (let i = 0; i < n; i += 1) {
      const row = ((start + i) % this.maxFrames) * NEURAL_MELS;
      out.set(this.frames.subarray(row, row + NEURAL_MELS), i * NEURAL_MELS);
    }
    return out;
  }
}

export type NeuralTempo = {
  bpm: number;
  /** 0 to 1: share of the window covered by an even run of beats. */
  confidence: number;
  beats: number;
  /** How much sound the answer rests on. */
  seconds: number;
};

/** Shorter looks at the latest sound, in seconds, for just after a change. */
const LATEST_SECONDS = [6, 4];
/** A look this even is good enough. */
const EVEN = 0.9;
/** How far beats may stray from an even line, as a share of a beat. */
const STRAIGHT = 0.035;

/**
 * Tempo from the model's beat logits. When the whole window has no even beat,
 * the latest part of it may: the song just changed or just started.
 */
export function tempoFromBeatLogits(
  logits: Float32Array,
  fps = NEURAL_FPS,
): NeuralTempo | null {
  const whole = evenBeats(logits, fps);
  if (whole && whole.confidence >= EVEN) return whole;
  for (const seconds of LATEST_SECONDS) {
    if (logits.length <= seconds * fps) continue;
    const latest = evenBeats(logits.subarray(-Math.round(seconds * fps)), fps);
    if (latest && latest.confidence >= EVEN) return latest;
  }
  return whole;
}

/**
 * Picks the beats, then fits one straight line through their times. Missed
 * beats count as two intervals, so one dropout does not halve the tempo.
 */
function evenBeats(logits: Float32Array, fps: number): NeuralTempo | null {
  const peaks: number[] = [];
  for (let i = 0; i < logits.length; i += 1) {
    if (logits[i] <= 0) continue;
    let isMax = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(logits.length - 1, i + 3); j += 1) {
      if (logits[j] > logits[i] || (logits[j] === logits[i] && j < i)) {
        isMax = false;
        break;
      }
    }
    if (isMax) {
      // Sub-frame position from the neighbours.
      const a = logits[i - 1] ?? logits[i];
      const c = logits[i + 1] ?? logits[i];
      const d = a - 2 * logits[i] + c;
      const offset = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
      peaks.push(i + offset);
    }
  }
  if (peaks.length < 4) return null;
  const intervals = peaks.slice(1).map((p, i) => p - peaks[i]);
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median <= 0) return null;

  // Beat index for every peak, allowing for missed beats.
  const index = [0];
  let regular = 0;
  for (const gap of intervals) {
    const steps = Math.max(1, Math.round(gap / median));
    if (Math.abs(gap / (steps * median) - 1) < 0.15) regular += 1;
    index.push(index[index.length - 1] + steps);
  }
  // Least-squares slope of time against beat index = beat period in frames.
  const n = peaks.length;
  const meanI = index.reduce((s, v) => s + v, 0) / n;
  const meanT = peaks.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let k = 0; k < n; k += 1) {
    num += (index[k] - meanI) * (peaks[k] - meanT);
    den += (index[k] - meanI) ** 2;
  }
  if (den <= 0) return null;
  const period = num / den;
  // A change of tempo bends the line: every gap can look even while the beats
  // drift off it, and the slope is then a tempo nobody played.
  const squares = peaks.reduce(
    (sum, peak, k) => sum + (peak - meanT - period * (index[k] - meanI)) ** 2,
    0,
  );
  const straight = Math.sqrt(squares / n) < STRAIGHT * period;
  // The beats cover the time around them too, up to half a beat each side.
  const span = Math.min(1, (peaks[n - 1] - peaks[0] + 1.5 * median) / logits.length);
  return {
    bpm: (60 * fps) / period,
    confidence: Math.max(0, Math.min(straight ? 1 : EVEN / 2, (regular / intervals.length) * span)),
    beats: n,
    seconds: logits.length / fps,
  };
}

/** Seconds of sound the beat's position is read from. */
const PHASE_SECONDS = 5;

/**
 * Where the beats fall, for a tempo that is already known: slides an even row
 * of beats along the latest sound and keeps the place that fits best. Returns
 * how many frames before the end the last beat was, and how well the row fits
 * (0 to 1).
 */
export function beatPhase(logits: Float32Array, bpm: number, fps = NEURAL_FPS) {
  const period = (60 * fps) / bpm;
  const last = logits.length - 1;
  const reach = Math.min(last, PHASE_SECONDS * fps);
  if (!(period > 1) || reach < period * 4) return null;
  const likely = (at: number) => {
    const i = Math.floor(at);
    const p = (k: number) => 1 / (1 + Math.exp(-logits[Math.min(last, k)]));
    return p(i) + (p(i + 1) - p(i)) * (at - i);
  };
  let best = { framesAgo: 0, fit: 0 };
  for (let ago = 0; ago < period; ago += 0.25) {
    let sum = 0;
    let count = 0;
    for (let at = last - ago; at >= last - reach; at -= period) {
      sum += likely(at);
      count += 1;
    }
    if (sum / count > best.fit) best = { framesAgo: ago, fit: sum / count };
  }
  return best;
}
