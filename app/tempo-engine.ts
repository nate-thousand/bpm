// Live tempo engine. Pure functions and classes with no DOM access, so the
// same code runs in the audio worklet, the page, and the Node tests.

export const ONSET_HOP = 256;
export const MIN_BPM = 60;
export const MAX_BPM = 200;
const WINDOW_SECONDS = 8;
const MIN_SECONDS = 3;
const PHASE_SECONDS = 4;
/** How long a tapped tempo steers the reading. */
const HINT_SECONDS = 45;
/** Taps are a few percent off; anything within this counts as the same tempo. */
const HINT_TOLERANCE = 0.05;
/** How much a rhythm that does not match the taps is held back. */
const HINT_MISMATCH = 0.3;
/** Audio fit by which a rhythm must beat the tapped one to overrule taps. */
const HINT_CONFLICT = 1.25;
/** How long one neural result steers the reading. */
const NEURAL_SECONDS = 6;
/** Readings in a row that must agree with the taps to lock. */
const HINT_LOCK_READINGS = 2;

/** True when a and b are the same tempo, or half or double of it. */
function nearOctave(a: number, b: number, tolerance: number) {
  const octaves = Math.log2(a / b);
  return Math.abs(octaves - Math.round(octaves)) < Math.log2(1 + tolerance) &&
    Math.abs(Math.round(octaves)) <= 1;
}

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
  /** How band fits combine: "sum", "product" (must fit every band) or
   * "relative" (each band's fit over its own best, so every band gets an
   * equal vote however sparse it is). */
  familyCombine: "sum" as "sum" | "product" | "relative",
  /** How many leading candidates get their period fine-tuned. */
  refineTop: 8,
  /** Measure repetition inside each band, so a kick and a later hat do not
   * look like a repeat. */
  acfPerBand: true,
  /** Stage 1 multiplies the grid fit by the repetition score to this power. */
  familyAcfPower: 0,
  familyPriorPower: 0,
  /** Stage 2 (half, normal or double time): contrast plus tempo preference. */
  octavePenalty: 0.75,
  octavePriorPower: 1,
  /** Backbeat test: how strongly to prefer the tempo whose beats, not
   * off-beats, carry the snare band. */
  backbeatPower: 4,
  backbeatBand: 1,
  /** Metrical relatives of each candidate peak that also get scored. */
  relatives: [1, 2 / 3, 3 / 2, 1 / 2, 2, 3 / 4, 4 / 3] as number[],
  /** Lock when lockAgree of the last lockWindow readings agree... */
  lockWindow: 4,
  lockAgree: 3,
  lockConfidence: 0.1,
  /** ...and the winning rhythm beat the best different rhythm by this
   * factor (1 disables). A close second means the call is a guess. */
  lockMargin: 1.15,
};

/** Best grid phase for a period, on the combined envelope. */
function bestPhase(o: Float32Array, period: number) {
  let best = -Infinity;
  let bestAt = 0;
  for (let phase = 0; phase < Math.ceil(period); phase += 1) {
    let sum = 0;
    for (let t = phase; t < o.length; t += period) {
      const i = Math.round(t);
      sum += Math.max(o[i - 1] ?? 0, o[i], o[i + 1] ?? 0);
    }
    if (sum > best) {
      best = sum;
      bestAt = phase;
    }
  }
  return bestAt;
}

/** Share of a band's grid energy that lands on the beats rather than halfway. */
function onBeatShare(env: Float32Array, period: number, phase: number) {
  let on = 0;
  let off = 0;
  for (let t = phase; t < env.length; t += period) {
    const i = Math.round(t);
    const j = Math.round(t + period / 2);
    on += Math.max(env[i - 1] ?? 0, env[i], env[i + 1] ?? 0);
    if (j < env.length) off += Math.max(env[j - 1] ?? 0, env[j], env[j + 1] ?? 0);
  }
  return on + off > 1e-9 ? on / (on + off) : 0.5;
}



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
 * Splits audio into bands at the given crossover frequencies (two-pole
 * low-passes, differenced) and returns a push function. Every `hop` samples
 * it returns [onsetFlux, rms, ...bandFlux]; otherwise null. Self-contained on
 * purpose: it is stringified into the worklet.
 */
export function createOnsetDetector(
  sampleRate: number,
  hop: number,
  crossovers: number[] = [160, 2500],
) {
  const coef = (fc: number) => 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  const a = crossovers.map(coef);
  const bandCount = crossovers.length + 1;
  const stage1 = new Float64Array(crossovers.length);
  const stage2 = new Float64Array(crossovers.length);
  const energy = new Float64Array(bandCount);
  const previous = new Float64Array(bandCount);
  let count = 0;

  return function push(x: number): number[] | null {
    let below = 0;
    for (let k = 0; k < a.length; k += 1) {
      stage1[k] += a[k] * (x - stage1[k]);
      stage2[k] += a[k] * (stage1[k] - stage2[k]);
      const band = stage2[k] - below;
      energy[k] += band * band;
      below = stage2[k];
    }
    const top = x - below;
    energy[bandCount - 1] += top * top;
    count += 1;
    if (count < hop) return null;

    const out = [0, 0];
    let total = 0;
    for (let b = 0; b < bandCount; b += 1) {
      const level = Math.log1p((energy[b] / hop) * 1e4);
      const rise = Math.max(0, level - previous[b]);
      previous[b] = level;
      out[0] += rise;
      total += energy[b];
      energy[b] = 0;
      out.push(rise);
    }
    out[1] = Math.sqrt(total / hop);
    count = 0;
    return out;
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
  /** Best family fit over the best fit of a different rhythm (not an octave). */
  margin: number;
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
  private bandBuffers: Float32Array[] = [];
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
  private margins: number[] = [];
  private lastPeriodFrames: number | null = null;
  private range: TempoRange | null = null;
  private hint: number | null = null;
  private hintUntil = 0;
  /** The shown tempo came from taps and has not been measured yet. */
  private fromTaps = false;

  /**
   * A tempo the DJ tapped while listening. For a while it decides the rhythm
   * and the octave, so a close call between two tempos settles at once, and
   * a reading that agrees with it can lock sooner.
   */
  setHint(bpm: number | null) {
    if (bpm === null || !Number.isFinite(bpm) || bpm < 40 || bpm > 250) {
      this.hint = null;
      return;
    }
    this.hint = bpm;
    this.hintUntil = this.written + this.fps * HINT_SECONDS;
    const shown = foldToRange(bpm, this.range);
    // Show the tapped tempo straight away; the audio confirms or corrects it.
    if (this.current === null || !nearOctave(this.current, bpm, 0.04)) {
      this.current = shown;
      this.displayed = Math.round(shown);
      this.fromTaps = true;
      this.history = [];
      this.margins = [];
      this.disagree = 0;
      this.octaveDisagree = 0;
    }
  }

  private neural: number | null = null;
  private neuralUntil = 0;
  private neuralIgnored = false;

  /**
   * The neural beat tracker's tempo for the last few seconds. It steers the
   * rhythm and octave like taps do (taps win), and is ignored for any
   * reading where the audio clearly prefers another rhythm.
   */
  setNeural(bpm: number | null) {
    if (bpm === null || !Number.isFinite(bpm) || bpm < 40 || bpm > 250) {
      this.neural = null;
      return;
    }
    this.neural = bpm;
    this.neuralUntil = this.written + this.fps * NEURAL_SECONDS;
  }

  private activeHint() {
    if (this.hint !== null && this.written > this.hintUntil) this.hint = null;
    if (this.hint !== null) return this.hint;
    if (this.neural !== null && this.written > this.neuralUntil) this.neural = null;
    return this.neuralIgnored ? null : this.neural;
  }

  /** Fold every reading into this range (null: choose the octave itself). */
  setRange(range: TempoRange | null) {
    this.range = range;
    if (this.current !== null) {
      this.current = foldToRange(this.current, range);
      this.displayed = Math.round(this.current);
    }
    this.history = this.history.map((bpm) => foldToRange(bpm, range));
  }

  constructor(fps: number) {
    this.fps = fps;
    this.buffer = new Float32Array(Math.ceil(fps * WINDOW_SECONDS));
  }

  push(flux: number, rms: number, bands?: number[]) {
    const index = this.written % this.buffer.length;
    this.buffer[index] = flux;
    if (bands && bands.length >= 2) {
      if (this.bandBuffers.length !== bands.length) {
        this.bandBuffers = bands.map(
          () => new Float32Array(this.buffer.length),
        );
      }
      this.hasBands = true;
      for (let b = 0; b < bands.length; b += 1) {
        this.bandBuffers[b][index] = bands[b];
      }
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
    this.margins = [];
    this.lastConfidence = 0;
    this.lastPeriodFrames = null;
    this.hint = null;
    this.fromTaps = false;
    this.neural = null;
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
    const bandByIndex: Array<Float32Array | null> = this.bandBuffers.map(
      () => null,
    );
    if (this.hasBands) {
      this.bandBuffers.forEach((band, index) => {
        const env = this.envelope(band.length, band);
        let sum = 0;
        for (const v of env) sum += v;
        const mean = sum / Math.max(1, env.length);
        if (mean > 1e-9) {
          const normalized = env.map((v) => v / mean);
          bandEnvelopes.push(normalized);
          bandByIndex[index] = normalized;
        }
      });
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

    let margin = Infinity;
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
        for (const ratio of TEMPO_TUNING.relatives) {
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
      const familyFits: Array<[number, number]> = [];
      const combine = (values: number[], best: number[]) => {
        if (TEMPO_TUNING.familyCombine === "product") {
          return values.reduce((acc, v) => acc * Math.max(1e-9, v), 1) **
            (1 / values.length);
        }
        return values.reduce(
          (acc, v, band) =>
            acc +
            (TEMPO_TUNING.familyCombine === "relative"
              ? Math.max(1e-9, v) / best[band]
              : v),
          0,
        );
      };
      const bandFitsAt = (period: number) =>
        familyEnvelopes.map((env) =>
          gridFit(env, period, TEMPO_TUNING.familyPenalty),
        );
      const weight = (period: number) =>
        prior(period) ** TEMPO_TUNING.familyPriorPower *
        periodicAt(period) ** TEMPO_TUNING.familyAcfPower;

      // Coarse pass over all candidates.
      const coarse = [...candidates].map((period) => ({
        period,
        bands: bandFitsAt(period),
      }));
      const bandBest = familyEnvelopes.map((_, band) =>
        Math.max(1e-9, ...coarse.map((entry) => entry.bands[band])),
      );
      const scored = coarse
        .map((entry) => ({
          period: entry.period,
          fit: combine(entry.bands, bandBest) * weight(entry.period),
        }))
        .sort((a, b) => b.fit - a.fit);

      // Fine pass: candidates come from whole-frame lags, and a fraction of a
      // frame adds up to several frames of drift across the window, which
      // can sink the true beat. Tune the leaders in tenth-frame steps.
      for (const entry of scored.slice(0, TEMPO_TUNING.refineTop)) {
        for (let offset = -0.6; offset <= 0.6001; offset += 0.1) {
          const period = entry.period + offset;
          if (period < minLag || period > maxLag) continue;
          const fit = combine(bandFitsAt(period), bandBest) * weight(period);
          if (fit > entry.fit) {
            entry.fit = fit;
            entry.period = period;
          }
        }
      }
      // A tapped tempo picks between rhythms the audio finds close. If the
      // audio clearly prefers a rhythm the taps do not match, the taps were
      // off and are dropped.
      let hint = this.activeHint();
      const matchesHint = (period: number) =>
        hint !== null &&
        nearOctave((this.fps * 60) / period, hint, HINT_TOLERANCE);
      if (hint !== null) {
        let matching = 0;
        let other = 0;
        for (const { period, fit } of scored) {
          if (matchesHint(period)) matching = Math.max(matching, fit);
          else other = Math.max(other, fit);
        }
        if (matching * HINT_CONFLICT < other) {
          // Wrong taps are dropped; the network is skipped for this reading.
          if (this.hint !== null) this.hint = null;
          else this.neuralIgnored = true;
          hint = null;
        }
      }
      const hintWeight = (period: number) =>
        hint === null || matchesHint(period) ? 1 : HINT_MISMATCH;
      for (const { period, fit: rawFit } of scored) {
        const fit = rawFit * hintWeight(period);
        familyFits.push([period, fit]);
        if (fit > bestFit) {
          bestFit = fit;
          family = period;
        }
      }

      // How clearly this rhythm won: compare with the best candidate that is
      // not the same tempo or an octave of it.
      const related = (a: number, b: number) =>
        [0.5, 1, 2].some((m) => Math.abs(a / b - m) / m < 0.03);
      const rival = familyFits
        .filter(([period]) => !related(period, family))
        .reduce((max, [, fit]) => Math.max(max, fit), 1e-9);
      margin = bestFit / rival;
      // The audio and the DJ agree on the rhythm: that is a clear winner.
      if (this.hint !== null && hint !== null && hintWeight(family) === 1) {
        margin = Math.max(margin, TEMPO_TUNING.lockMargin);
      }

      // Stage 2: half, normal or double time within that family. With a
      // range set, the range decides instead (folded below).
      let chosen = family;
      let bestOctave = -Infinity;
      const tappedOctave =
        hint !== null && !this.range && hintWeight(family) === 1;
      for (const ratio of this.range || tappedOctave ? [1] : [0.5, 1, 2]) {
        const period = family * ratio;
        if (period < minLag || period > maxLag) continue;
        let fit =
          gridFit(o, period, TEMPO_TUNING.octavePenalty) *
          prior(period) ** TEMPO_TUNING.octavePriorPower;
        const snareBand = bandByIndex[TEMPO_TUNING.backbeatBand] ?? null;
        if (snareBand && TEMPO_TUNING.backbeatPower > 0) {
          const share = onBeatShare(snareBand, period, bestPhase(o, period));
          fit *= share ** TEMPO_TUNING.backbeatPower;
        }
        if (fit > bestOctave) {
          bestOctave = fit;
          chosen = period;
        }
      }
      if (tappedOctave && hint !== null) {
        // Use the octave the DJ tapped.
        const bpm = (this.fps * 60) / chosen;
        const octave = 2 ** Math.round(Math.log2(hint / bpm));
        const period = chosen / octave;
        if (period >= minLag && period <= maxLag) chosen = period;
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
    let periodFrames = (peakLag + offset) / multiple;
    if (this.range) {
      const bpm = (this.fps * 60) / periodFrames;
      periodFrames *= bpm / foldToRange(bpm, this.range);
    }
    const confidence = Math.max(
      0,
      Math.min(1, autocorrelate(o, bestLag) / zero),
    );

    return {
      bpm: (this.fps * 60) / periodFrames,
      confidence,
      periodFrames,
      margin,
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

    this.neuralIgnored = false;
    const raw = hasSignal ? this.estimate() : null;
    const steer = this.activeHint();
    // A reading that agrees with the taps or the network switches at once.
    const steered =
      raw !== null &&
      steer !== null &&
      nearOctave(raw.bpm, steer, HINT_TOLERANCE);
    if (raw && raw.confidence >= 0.06) {
      this.lastConfidence = raw.confidence;
      if (this.current === null) {
        this.current = raw.bpm;
      } else {
        const ratio = raw.bpm / this.current;
        if (this.fromTaps && Math.abs(ratio - 1) < HINT_TOLERANCE + 0.01) {
          // Taps are a few percent off; the first measurement replaces them.
          this.current = raw.bpm;
          this.displayed = Math.round(raw.bpm);
          this.fromTaps = false;
          this.disagree = 0;
          this.octaveDisagree = 0;
        } else if (Math.abs(ratio - 1) < 0.04) {
          this.current = this.current * 0.65 + raw.bpm * 0.35;
          this.disagree = 0;
          this.octaveDisagree = 0;
        } else if (
          Math.abs(ratio - 2) < 0.08 ||
          Math.abs(ratio - 0.5) < 0.03
        ) {
          // Half or double time is the same song. Switch only if it persists.
          this.octaveDisagree += 1;
          if (this.octaveDisagree >= (steered ? 2 : 8)) {
            this.current = raw.bpm;
            this.fromTaps = false;
            this.history = [];
            this.octaveDisagree = 0;
          }
        } else {
          this.disagree += 1;
          if (this.disagree >= (steered ? 2 : 3)) {
            this.current = raw.bpm;
            this.fromTaps = false;
            this.history = [];
            this.disagree = 0;
          }
        }
      }
      this.history.push(raw.bpm);
      this.margins.push(raw.margin);
      const keep = Math.max(6, TEMPO_TUNING.lockWindow);
      if (this.history.length > keep) this.history.shift();
      if (this.margins.length > keep) this.margins.shift();
    } else if (raw) {
      this.lastConfidence = raw.confidence;
    }

    const { lockConfidence, lockMargin } = TEMPO_TUNING;
    // Only taps speed up the lock; the network steers but locks the usual way.
    const hint = this.activeHint() === this.hint ? this.hint : null;
    const hinted =
      hint !== null &&
      this.current !== null &&
      nearOctave(this.current, hint, HINT_TOLERANCE);
    const lockWindow = hinted ? HINT_LOCK_READINGS : TEMPO_TUNING.lockWindow;
    const lockAgree = hinted ? HINT_LOCK_READINGS : TEMPO_TUNING.lockAgree;
    const recent = this.history.slice(-lockWindow);
    const agreeing =
      recent.length >= lockWindow &&
      this.current !== null &&
      // Most recent readings agree, so one stray reading does not unlock.
      recent.filter((value) => Math.abs(value - this.current!) <= 2).length >=
        lockAgree;
    const recentMargins = this.margins.slice(-lockWindow).sort((a, b) => a - b);
    const typicalMargin = recentMargins.length
      ? recentMargins[Math.floor(recentMargins.length / 2)]
      : 0;
    const locked =
      hasSignal &&
      !this.fromTaps &&
      agreeing &&
      this.lastConfidence >= lockConfidence &&
      typicalMargin >= lockMargin;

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

/**
 * Tempo ranges, as on Pioneer DJM auto BPM counters. Each is one octave wide
 * (high is exclusive), so half and double time cannot both fit: in 90-179,
 * drum and bass is always 174, never 87. null means automatic.
 */
export type TempoRange = readonly [number, number];
export const TEMPO_RANGES: ReadonlyArray<{ label: string; range: TempoRange | null }> = [
  { label: "AUTO", range: null },
  { label: "70-139", range: [70, 140] },
  { label: "90-179", range: [90, 180] },
];

/** Doubles or halves a tempo until it sits inside the range. */
export function foldToRange(bpm: number, range: TempoRange | null) {
  if (!range || !(bpm > 0)) return bpm;
  let folded = bpm;
  while (folded < range[0]) folded *= 2;
  while (folded >= range[1]) folded /= 2;
  return folded;
}

/** Worklet source, built from the same detector the tests exercise. */
export function buildOnsetWorkletSource() {
  return `
const createOnsetDetector = ${createOnsetDetector.toString()};
class OnsetFluxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.push = createOnsetDetector(sampleRate, options.processorOptions.hop);
    // Frames go to the analysis worker once the page hands over its port.
    this.out = this.port;
    this.port.onmessage = (event) => {
      if (event.data && event.data.port) this.out = event.data.port;
      if (event.data && event.data.audioPort) this.audioOut = event.data.audioPort;
    };
    // Raw audio for the neural tracker, in blocks of 2048 samples.
    this.audioOut = null;
    this.block = new Float32Array(2048);
    this.blockFill = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i += 1) {
        const result = this.push(channel[i]);
        if (result) this.out.postMessage(result);
      }
      if (this.audioOut) {
        for (let i = 0; i < channel.length; i += 1) {
          this.block[this.blockFill++] = channel[i];
          if (this.blockFill === this.block.length) {
            this.audioOut.postMessage(this.block, [this.block.buffer]);
            this.block = new Float32Array(2048);
            this.blockFill = 0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor("onset-flux", OnsetFluxProcessor);
`;
}
