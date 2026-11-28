// Live tempo engine. Pure functions and classes with no DOM access, so the
// same code runs in the audio worklet, the page, and the Node tests.

export const ONSET_HOP = 256;
export const MIN_BPM = 60;
export const MAX_BPM = 200;
const WINDOW_SECONDS = 8;
const MIN_SECONDS = 3;
const PHASE_SECONDS = 4;

/**
 * Candidate-tempo scoring. A true beat period repeats at 2 and 4 beats (half
 * bar, bar); a 2/3 or 3/2 misreading does not, so weighting those multiples
 * is what keeps syncopated kicks (drum and bass, trap, breaks) from winning.
 * Exported so the benchmark can try variants.
 */
export const TEMPO_TUNING = {
  weights: [1, 0.5, 0, 0.5] as number[],
  priorCenter: 120,
  priorWidth: 0.85,
  /** "grid" re-ranks the best candidates by how well a beat grid fits. */
  mode: "grid" as "grid" | "acf",
  candidates: 6,
  /** Grid-fit every period (in steps of this many frames) instead of peaks. */
  fullSearchStep: 0,
  /** Stage 1 (metrical family): plain grid fit, no tempo preference. */
  familyPenalty: 0,
  /** Fit the family grid per band so it must land on the same instrument. */
  familyPerBand: true,
  /** Measure repetition inside each band, so a kick and a later hat do not
   * look like a repeat. */
  acfPerBand: true,
  /** Stage 1 multiplies the grid fit by the repetition score to this power. */
  familyAcfPower: 0,
  familyPriorPower: 0,
  /** Stage 2 (half, normal or double time): contrast plus tempo preference. */
  octavePenalty: 0.75,
  octavePriorPower: 1,
};

const RELATIVES = [1, 2 / 3, 3 / 2, 1 / 2, 2, 3 / 4, 4 / 3];

/**
 * How well a beat grid with this period fits the onsets: the mean onset
 * strength on the beats, minus part of the strength halfway between them,
 * at the best phase. The true beat catches every kick and snare; a 2/3 or
 * 3/2 grid drifts through the bar and averages out; half time lands on the
 * snares' gaps; double time picks up the weaker off-beats.
 */
function gridFit(o: Float32Array, period: number, offbeatPenalty: number) {
  const n = o.length;
  let best = -Infinity;
  const steps = Math.ceil(period);
  for (let phase = 0; phase < steps; phase += 1) {
    let on = 0;
    let off = 0;
    let count = 0;
    for (let t = phase; t < n; t += period) {
      const i = Math.round(t);
      const j = Math.round(t + period / 2);
      on += Math.max(o[i - 1] ?? 0, o[i], o[i + 1] ?? 0);
      if (j < n) off += Math.max(o[j - 1] ?? 0, o[j], o[j + 1] ?? 0);
      count += 1;
    }
    const score = (on - offbeatPenalty * off) / Math.max(1, count);
    if (score > best) best = score;
  }
  return best;
}

/**
 * Splits audio into low, mid and high bands with one-pole filters and returns
 * a push function. Every `hop` samples it returns
 * [onsetFlux, rms, lowFlux, midFlux, highFlux]; otherwise
 * null. Self-contained on purpose: it is stringified into the worklet.
 */
export function createOnsetDetector(
  sampleRate: number,
  hop: number,
  bandWeights: number[] = [1, 1, 1],
  lowCut = 0,
) {
  const coef = (fc: number) => 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  const aLow = coef(160);
  const aMid = coef(2500);
  const aCut = lowCut > 0 ? coef(lowCut) : 0;
  let cut = 0;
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

  return function push(input: number): number[] | null {
    // Optional high-pass so sustained sub bass does not read as hits.
    cut += aCut * (input - cut);
    const x = input - cut;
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
    const dLow = Math.max(0, lLow - pLow);
    const dMid = Math.max(0, lMid - pMid);
    const dHigh = Math.max(0, lHigh - pHigh);
    const flux =
      dLow * bandWeights[0] + dMid * bandWeights[1] + dHigh * bandWeights[2];
    const rms = Math.sqrt((eLow + eMid + eHigh) / hop);
    pLow = lLow;
    pMid = lMid;
    pHigh = lHigh;
    eLow = 0;
    eMid = 0;
    eHigh = 0;
    count = 0;
    return [flux, rms, dLow, dMid, dHigh];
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
  private readonly bandBuffers: Float32Array[];
  private hasBands = false;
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
    this.bandBuffers = [0, 1, 2].map(
      () => new Float32Array(this.buffer.length),
    );
  }

  push(flux: number, rms: number, bands?: number[]) {
    const index = this.written % this.buffer.length;
    this.buffer[index] = flux;
    if (bands && bands.length >= 3) {
      this.hasBands = true;
      for (let b = 0; b < 3; b += 1) this.bandBuffers[b][index] = bands[b];
    }
    this.written += 1;
    this.recentRms = this.recentRms * 0.98 + rms * 0.02;
    if (rms < 0.004) this.quietFrames += 1;
    else this.quietFrames = 0;
  }

  reset() {
    this.buffer.fill(0);
    this.bandBuffers.forEach((band) => band.fill(0));
    this.hasBands = false;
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
  private envelope(count: number, source: Float32Array = this.buffer) {
    const size = source.length;
    const n = Math.min(count, this.written, size);
    const raw = new Float32Array(n);
    const start = this.written - n;
    for (let i = 0; i < n; i += 1) raw[i] = source[(start + i) % size];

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

    // Each band's envelope, scaled by its own mean so a sparse band (hats)
    // and a dense one (bass) weigh the same.
    const bandEnvelopes: Float32Array[] = [];
    if (this.hasBands) {
      for (const band of this.bandBuffers) {
        const env = this.envelope(band.length, band);
        let sum = 0;
        for (const v of env) sum += v;
        const mean = sum / Math.max(1, env.length);
        if (mean > 1e-9) bandEnvelopes.push(env.map((v) => v / mean));
      }
    }
    if (!bandEnvelopes.length) bandEnvelopes.push(o);
    const acfSources =
      TEMPO_TUNING.acfPerBand && this.hasBands ? bandEnvelopes : [o];
    const acfZero = acfSources.map((env) =>
      Math.max(1e-9, autocorrelate(env, 0)),
    );

    const minLag = Math.floor((this.fps * 60) / MAX_BPM);
    const maxLag = Math.ceil((this.fps * 60) / MIN_BPM);
    let bestLag = -1;
    let bestScore = -Infinity;
    const scores = new Map<number, number>();
    const scoreAt = (lag: number) => {
      const cached = scores.get(lag);
      if (cached !== undefined) return cached;
      const bpm = (this.fps * 60) / lag;
      const prior = Math.exp(
        -0.5 *
          (Math.log2(bpm / TEMPO_TUNING.priorCenter) /
            TEMPO_TUNING.priorWidth) **
            2,
      );
      // weights apply to 1, 2, 3 and 4 periods ahead.
      let periodic = 0;
      TEMPO_TUNING.weights.forEach((weight, index) => {
        const multiple = lag * (index + 1);
        if (weight !== 0 && multiple < o.length * 0.75) {
          acfSources.forEach((env, b) => {
            periodic += (weight * autocorrelate(env, multiple)) / acfZero[b];
          });
        }
      });
      const value = periodic * prior;
      scores.set(lag, value);
      periodicByLag.set(lag, periodic);
      return value;
    };
    const periodicByLag = new Map<number, number>();
    const periodicAt = (period: number) => {
      const lag = Math.round(period);
      scoreAt(lag);
      return Math.max(1e-9, periodicByLag.get(lag) ?? 0);
    };
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      const score = scoreAt(lag);
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (bestLag < 0) return null;

    if (TEMPO_TUNING.mode === "grid") {
      // Local maxima of the periodicity score are the candidate tempos; their
      // metrical relatives join so a 2/3 or 3/2 mistake can be corrected.
      const peaks: Array<[number, number]> = [];
      for (let lag = minLag + 1; lag < maxLag; lag += 1) {
        const value = scoreAt(lag);
        if (value > scoreAt(lag - 1) && value >= scoreAt(lag + 1)) {
          peaks.push([lag, value]);
        }
      }
      peaks.sort((a, b) => b[1] - a[1]);
      const candidates = new Set<number>();
      if (TEMPO_TUNING.fullSearchStep > 0) {
        for (let p = minLag; p <= maxLag; p += TEMPO_TUNING.fullSearchStep) {
          candidates.add(p);
        }
      }
      for (const [lag] of peaks.slice(0, TEMPO_TUNING.candidates)) {
        for (const ratio of RELATIVES) {
          const related = lag * ratio;
          if (related >= minLag && related <= maxLag) {
            candidates.add(Math.round(related * 4) / 4);
          }
        }
      }
      const prior = (period: number) =>
        Math.exp(
          -0.5 *
            (Math.log2(
              (this.fps * 60) / period / TEMPO_TUNING.priorCenter,
            ) /
              TEMPO_TUNING.priorWidth) **
              2,
        );

      // Stage 1: which rhythmic family (rules out 2/3 and 3/2 readings).
      // Per band, the grid has to keep landing on the same instrument; a 3/2
      // grid alternating kick and hat fits neither band well.
      const familyEnvelopes = TEMPO_TUNING.familyPerBand ? bandEnvelopes : [o];
      let family = bestLag;
      let bestFit = -Infinity;
      for (const period of candidates) {
        let fitSum = 0;
        for (const env of familyEnvelopes) {
          fitSum += gridFit(env, period, TEMPO_TUNING.familyPenalty);
        }
        const fit =
          fitSum *
          prior(period) ** TEMPO_TUNING.familyPriorPower *
          periodicAt(period) ** TEMPO_TUNING.familyAcfPower;
        if (fit > bestFit) {
          bestFit = fit;
          family = period;
        }
      }

      // Stage 2: half, normal or double time within that family.
      let chosen = family;
      let bestOctave = -Infinity;
      for (const ratio of [0.5, 1, 2]) {
        const period = family * ratio;
        if (period < minLag || period > maxLag) continue;
        const fit =
          gridFit(o, period, TEMPO_TUNING.octavePenalty) *
          prior(period) ** TEMPO_TUNING.octavePriorPower;
        if (fit > bestOctave) {
          bestOctave = fit;
          chosen = period;
        }
      }
      bestLag = Math.round(chosen);
    }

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
      // Three of the last four agree, so one stray reading does not unlock.
      recent.filter((value) => Math.abs(value - this.current!) <= 2).length >=
        3;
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
