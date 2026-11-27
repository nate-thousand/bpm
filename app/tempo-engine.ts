// Live tempo engine. Pure functions and classes with no DOM access, so the
// same code runs in the audio worklet, the page, and the Node tests.

export const ONSET_HOP = 256;
export const MIN_BPM = 60;
export const MAX_BPM = 200;
const WINDOW_SECONDS = 8;
const MIN_SECONDS = 3;
const PHASE_SECONDS = 4;

/**
 * Splits audio into low, mid and high bands with one-pole filters and returns
 * a push function. Every `hop` samples it returns [onsetFlux, rms]; otherwise
 * null. Self-contained on purpose: it is stringified into the worklet.
 */
export function createOnsetDetector(sampleRate: number, hop: number) {
  const coef = (fc: number) => 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  const aLow = coef(160);
  const aMid = coef(2500);
  let low1 = 0;
  let low2 = 0;
  let mid = 0;
  let eLow = 0;
  let eMid = 0;
  let eHigh = 0;
  let count = 0;
  let pLow = 0;
  let pMid = 0;
  let pHigh = 0;

  return function push(x: number): number[] | null {
    low1 += aLow * (x - low1);
    low2 += aLow * (low1 - low2);
    mid += aMid * (x - mid);
    const l = low2;
    const m = mid - low2;
    const h = x - mid;
    eLow += l * l;
    eMid += m * m;
    eHigh += h * h;
    count += 1;
    if (count < hop) return null;

    const lLow = Math.log1p((eLow / hop) * 1e4);
    const lMid = Math.log1p((eMid / hop) * 1e4);
    const lHigh = Math.log1p((eHigh / hop) * 1e4);
    const flux =
      Math.max(0, lLow - pLow) * 1.5 +
      Math.max(0, lMid - pMid) +
      Math.max(0, lHigh - pHigh) * 0.7;
    const rms = Math.sqrt((eLow + eMid + eHigh) / hop);
    pLow = lLow;
    pMid = lMid;
    pHigh = lHigh;
    eLow = 0;
    eMid = 0;
    eHigh = 0;
    count = 0;
    return [flux, rms];
  };
}

export type TempoReading = {
  /** Smoothed tempo, rounded for display. Null until there is a beat. */
  bpm: number | null;
  /** Smoothed tempo with decimals. */
  exactBpm: number | null;
  /** True once several readings in a row agree. */
  locked: boolean;
  /** 0 to 1, how periodic the onset envelope is. */
  confidence: number;
  /** True while the input is louder than the room-noise floor. */
  hasSignal: boolean;
  /** Milliseconds since the most recent beat, measured at analysis time. */
  lastBeatAgoMs: number | null;
};

type RawEstimate = {
  bpm: number;
  confidence: number;
  periodFrames: number;
};

function autocorrelate(o: Float32Array, lag: number) {
  let sum = 0;
  for (let i = lag; i < o.length; i += 1) sum += o[i] * o[i - lag];
  return sum / (o.length - lag);
}

function parabolicPeak(a: number, b: number, c: number) {
  const denominator = a - 2 * b + c;
  if (denominator >= 0) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denominator));
}

export class LiveTempoTracker {
  readonly fps: number;
  private readonly buffer: Float32Array;
  private written = 0;
  private quietFrames = 0;
  private recentRms = 0;
  private current: number | null = null;
  private displayed: number | null = null;
  private disagree = 0;
  private octaveDisagree = 0;
  private history: number[] = [];
  private lastConfidence = 0;
  private lastPeriodFrames: number | null = null;

  constructor(fps: number) {
    this.fps = fps;
    this.buffer = new Float32Array(Math.ceil(fps * WINDOW_SECONDS));
  }

  push(flux: number, rms: number) {
    this.buffer[this.written % this.buffer.length] = flux;
    this.written += 1;
    this.recentRms = this.recentRms * 0.98 + rms * 0.02;
    if (rms < 0.004) this.quietFrames += 1;
    else this.quietFrames = 0;
  }

  reset() {
    this.buffer.fill(0);
    this.written = 0;
    this.quietFrames = 0;
    this.recentRms = 0;
    this.current = null;
    this.displayed = null;
    this.disagree = 0;
    this.octaveDisagree = 0;
    this.history = [];
    this.lastConfidence = 0;
    this.lastPeriodFrames = null;
  }

  /** Most recent `count` frames, oldest first, with a local-mean threshold. */
  private envelope(count: number) {
    const size = this.buffer.length;
    const n = Math.min(count, this.written, size);
    const raw = new Float32Array(n);
    const start = this.written - n;
    for (let i = 0; i < n; i += 1) raw[i] = this.buffer[(start + i) % size];

    const radius = Math.round(this.fps * 0.1);
    const out = new Float32Array(n);
    let windowSum = 0;
    let lo = 0;
    let hi = -1;
    for (let i = 0; i < n; i += 1) {
      while (hi < Math.min(n - 1, i + radius)) windowSum += raw[++hi];
      while (lo < i - radius) windowSum -= raw[lo++];
      const localMean = windowSum / (hi - lo + 1);
      out[i] = Math.max(0, raw[i] - localMean);
    }
    return out;
  }

  private estimate(): RawEstimate | null {
    if (this.written < this.fps * MIN_SECONDS) return null;
    const o = this.envelope(this.buffer.length);
    const zero = autocorrelate(o, 0);
    if (zero <= 1e-9) return null;

    const minLag = Math.floor((this.fps * 60) / MAX_BPM);
    const maxLag = Math.ceil((this.fps * 60) / MIN_BPM);
    let bestLag = -1;
    let bestScore = -Infinity;
    const scores = new Map<number, number>();
    const scoreAt = (lag: number) => {
      const cached = scores.get(lag);
      if (cached !== undefined) return cached;
      const bpm = (this.fps * 60) / lag;
      const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.85) ** 2);
      const value =
        (autocorrelate(o, lag) + 0.5 * autocorrelate(o, lag * 2)) * prior;
      scores.set(lag, value);
      return value;
    };
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      const score = scoreAt(lag);
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (bestLag < 0) return null;

    // Refine on the four-beat (or two-beat) multiple: the error shrinks with it.
    const multiple = bestLag * 4 < o.length * 0.5 ? 4 : 2;
    const target = bestLag * multiple;
    let peakLag = target;
    let peakValue = -Infinity;
    for (let lag = target - multiple; lag <= target + multiple; lag += 1) {
      const value = autocorrelate(o, lag);
      if (value > peakValue) {
        peakValue = value;
        peakLag = lag;
      }
    }
    const offset = parabolicPeak(
      autocorrelate(o, peakLag - 1),
      peakValue,
      autocorrelate(o, peakLag + 1),
    );
    const periodFrames = (peakLag + offset) / multiple;
    const confidence = Math.max(
      0,
      Math.min(1, autocorrelate(o, bestLag) / zero),
    );

    return {
      bpm: (this.fps * 60) / periodFrames,
      confidence,
      periodFrames,
    };
  }

  /** Frames since the last beat, from a comb over the recent envelope. */
  private beatPhase(periodFrames: number) {
    const o = this.envelope(Math.ceil(this.fps * PHASE_SECONDS));
    const last = o.length - 1;
    let bestPhase = 0;
    let bestSum = -Infinity;
    for (let phase = 0; phase < periodFrames; phase += 1) {
      let sum = 0;
      for (let k = 0; ; k += 1) {
        const index = Math.round(last - phase - k * periodFrames);
        if (index < 1) break;
        // A small neighborhood keeps one-frame jitter from splitting the peak.
        sum += o[index] + 0.5 * (o[index - 1] + (o[index + 1] ?? 0));
      }
      if (sum > bestSum) {
        bestSum = sum;
        bestPhase = phase;
      }
    }
    return bestPhase;
  }

  analyze(): TempoReading {
    const hasSignal = this.quietFrames < this.fps * 1.5;
    if (!hasSignal && this.current !== null && this.quietFrames > this.fps * 6) {
      this.current = null;
      this.displayed = null;
      this.history = [];
    }

    const raw = hasSignal ? this.estimate() : null;
    if (raw && raw.confidence >= 0.06) {
      this.lastConfidence = raw.confidence;
      if (this.current === null) {
        this.current = raw.bpm;
      } else {
        const ratio = raw.bpm / this.current;
        if (Math.abs(ratio - 1) < 0.04) {
          this.current = this.current * 0.65 + raw.bpm * 0.35;
          this.disagree = 0;
          this.octaveDisagree = 0;
        } else if (
          Math.abs(ratio - 2) < 0.08 ||
          Math.abs(ratio - 0.5) < 0.03
        ) {
          // Half or double time is the same song. Switch only if it persists.
          this.octaveDisagree += 1;
          if (this.octaveDisagree >= 8) {
            this.current = raw.bpm;
            this.history = [];
            this.octaveDisagree = 0;
          }
        } else {
          this.disagree += 1;
          if (this.disagree >= 3) {
            this.current = raw.bpm;
            this.history = [];
            this.disagree = 0;
          }
        }
      }
      this.history.push(raw.bpm);
      if (this.history.length > 6) this.history.shift();
    } else if (raw) {
      this.lastConfidence = raw.confidence;
    }

    const recent = this.history.slice(-4);
    const agreeing =
      recent.length >= 4 &&
      this.current !== null &&
      recent.every((value) => Math.abs(value - this.current!) <= 2);
    const locked = hasSignal && agreeing && this.lastConfidence >= 0.1;

    if (this.current !== null) {
      if (
        this.displayed === null ||
        Math.abs(this.current - this.displayed) > 0.6
      ) {
        this.displayed = Math.round(this.current);
      }
    }

    let lastBeatAgoMs: number | null = null;
    if (this.current !== null && hasSignal) {
      const periodFrames = (this.fps * 60) / this.current;
      this.lastPeriodFrames = periodFrames;
      lastBeatAgoMs = (this.beatPhase(periodFrames) / this.fps) * 1000;
    }

    return {
      bpm: this.displayed,
      exactBpm: this.current,
      locked,
      confidence: this.lastConfidence,
      hasSignal,
      lastBeatAgoMs,
    };
  }

  get periodMs() {
    return this.lastPeriodFrames === null
      ? null
      : (this.lastPeriodFrames / this.fps) * 1000;
  }
}

/**
 * Moves a beat anchor halfway toward a newly measured beat time, wrapping the
 * difference to the nearest beat so the grid never jumps a whole period.
 */
export function nudgeBeatAnchor(
  anchor: number | null,
  measured: number,
  periodMs: number,
) {
  if (anchor === null) return measured;
  let delta = (measured - anchor) % periodMs;
  if (delta > periodMs / 2) delta -= periodMs;
  if (delta < -periodMs / 2) delta += periodMs;
  return anchor + delta * 0.5;
}

/** The latest grid beat at or before `now`, if it has not fired yet. */
export function dueBeat(
  now: number,
  anchor: number,
  periodMs: number,
  lastFired: number,
) {
  const beatTime = anchor + Math.floor((now - anchor) / periodMs) * periodMs;
  return beatTime - lastFired > periodMs * 0.5 ? beatTime : null;
}

/** Worklet source, built from the same detector the tests exercise. */
export function buildOnsetWorkletSource() {
  return `
const createOnsetDetector = ${createOnsetDetector.toString()};
class OnsetFluxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.push = createOnsetDetector(sampleRate, options.processorOptions.hop);
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i += 1) {
        const result = this.push(channel[i]);
        if (result) this.port.postMessage(result);
      }
    }
    return true;
  }
}
registerProcessor("onset-flux", OnsetFluxProcessor);
`;
}
