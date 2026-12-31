// How strongly a sound repeats at every tempo. Pure code with no DOM access.
//
// The hits in each band are compared with themselves at every delay
// (autocorrelation, through an FFT, so it costs about a millisecond). A real
// beat repeats after one, two and four beats. A 2/3 or 4/3 misreading does
// not, and loses points for the repeats it skips.

export const MIN_BPM = 40;
export const MAX_BPM = 240;
const FFT_SIZE = 4096;
/** Longest delay looked at, in frames. Four beats at MIN_BPM fit. */
const MAX_LAG = 1200;
/** Tempos tried, each this much faster than the last. */
const STEP = 1.004;
/** Hits louder than this many times the usual count as this loud. */
const LOUDEST = 4;
/** Points for repeating after 1, 2, 3 and 4 beats. */
const REPEATS = [1, 1, 0, 1];
const SKIPPED = 0.5;
/** Only delays up to this share of the sound have enough overlap to trust. */
const OVERLAP = 0.7;

const cos = new Float32Array(FFT_SIZE / 2);
const sin = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i += 1) {
  cos[i] = Math.cos((2 * Math.PI * i) / FFT_SIZE);
  sin[i] = -Math.sin((2 * Math.PI * i) / FFT_SIZE);
}
const re = new Float32Array(FFT_SIZE);
const im = new Float32Array(FFT_SIZE);

function transform() {
  for (let i = 1, j = 0; i < FFT_SIZE; i += 1) {
    let bit = FFT_SIZE >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const x = re[i];
      re[i] = re[j];
      re[j] = x;
      const y = im[i];
      im[i] = im[j];
      im[j] = y;
    }
  }
  for (let half = 1; half < FFT_SIZE; half *= 2) {
    const stride = FFT_SIZE / 2 / half;
    for (let start = 0; start < FFT_SIZE; start += half * 2) {
      for (let k = 0; k < half; k += 1) {
        const c = cos[k * stride];
        const s = sin[k * stride];
        const a = start + k;
        const b = a + half;
        const x = re[b] * c - im[b] * s;
        const y = re[b] * s + im[b] * c;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
}

/** Hits that stand out from the 0.2 s around them, evened out and centered. */
function hits(band: Float32Array, fps: number) {
  const n = band.length;
  const radius = Math.round(fps * 0.1);
  const out = new Float32Array(n);
  let sum = 0;
  let low = 0;
  let high = -1;
  let energy = 0;
  for (let i = 0; i < n; i += 1) {
    while (high < Math.min(n - 1, i + radius)) sum += band[++high];
    while (low < i - radius) sum -= band[low++];
    out[i] = Math.max(0, band[i] - sum / (high - low + 1));
    energy += out[i] * out[i];
  }
  const cap = LOUDEST * Math.sqrt(energy / n);
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.min(cap, out[i]);
    mean += out[i] / n;
  }
  // A light blur, so a hit a few milliseconds off the beat still counts.
  const blurred = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const near = (out[i - 1] ?? 0) + (out[i + 1] ?? 0);
    const far = (out[i - 2] ?? 0) + (out[i + 2] ?? 0);
    blurred[i] = (out[i] + 0.6065 * near + 0.1353 * far) / 2.4836 - mean;
  }
  return blurred;
}

export type Peak = { bpm: number; score: number };

export class Periodicity {
  private readonly fps: number;
  private readonly length: number;
  /** 1 at no delay. Near 1 where the sound repeats exactly. */
  private readonly repeat = new Float32Array(MAX_LAG);
  private readonly tempos: Peak[] = [];

  /** Takes the onset frames of each band, all the same length. */
  constructor(bands: Float32Array[], fps: number) {
    this.fps = fps;
    this.length = bands[0]?.length ?? 0;
    let used = 0;
    for (const band of bands) {
      re.fill(0);
      im.fill(0);
      re.set(hits(band, fps));
      transform();
      for (let i = 0; i < FFT_SIZE; i += 1) {
        re[i] = re[i] * re[i] + im[i] * im[i];
        im[i] = 0;
      }
      transform();
      const whole = re[0] / this.length;
      if (!(whole > 1e-9 * FFT_SIZE)) continue;
      used += 1;
      const end = Math.min(MAX_LAG, this.length - 1);
      for (let lag = 0; lag < end; lag += 1) {
        this.repeat[lag] += re[lag] / (this.length - lag) / whole;
      }
    }
    if (used) {
      for (let lag = 0; lag < MAX_LAG; lag += 1) this.repeat[lag] /= used;
      for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm *= STEP) {
        this.tempos.push({ bpm, score: this.score(bpm) });
      }
    }
  }

  private at(lag: number) {
    const i = Math.floor(lag);
    if (i + 1 >= MAX_LAG) return 0;
    return this.repeat[i] + (lag - i) * (this.repeat[i + 1] - this.repeat[i]);
  }

  /** Up to 1: how well the sound repeats at this tempo. */
  score(bpm: number) {
    const beat = (60 * this.fps) / bpm;
    const longest = Math.min(MAX_LAG - 1, this.length * OVERLAP);
    let sum = 0;
    let weights = 0;
    let used = 0;
    REPEATS.forEach((weight, i) => {
      const lag = beat * (i + 1);
      if (!weight || lag > longest) return;
      sum += weight * this.at(lag);
      weights += weight;
      used += 1;
    });
    // One repeat proves little.
    if (used < 2) return 0;
    const skipped = (this.at((beat * 2) / 3) + this.at((beat * 4) / 3)) / 2;
    return sum / weights - SKIPPED * Math.max(0, skipped);
  }

  /** The best tempo by `weight(bpm)`, among those `allow` lets through. */
  best(weight: (bpm: number) => number, allow = (bpm: number) => bpm > 0): Peak {
    let top: Peak = { bpm: 0, score: 0 };
    let topValue = 0;
    for (const tempo of this.tempos) {
      if (!allow(tempo.bpm)) continue;
      const value = tempo.score * weight(tempo.bpm);
      if (value > topValue) {
        top = tempo;
        topValue = value;
      }
    }
    return top;
  }

  /** The best tempo within `share` of `bpm`. */
  near(bpm: number, share: number): Peak {
    let top: Peak = { bpm, score: this.score(bpm) };
    for (const tempo of this.tempos) {
      if (Math.abs(tempo.bpm / bpm - 1) <= share && tempo.score > top.score) top = tempo;
    }
    return top;
  }

  /**
   * Sharpens a tempo by measuring over more and more beats: the timing error
   * of one peak is shared between all of them.
   */
  refine(bpm: number) {
    let beat = (60 * this.fps) / bpm;
    let slack = 0.012 * beat;
    // Two beats only when four do not fit: swing makes them uneven.
    const fits = Math.min(MAX_LAG - 2, this.length * OVERLAP);
    for (const beats of beat * 4.1 < fits ? [4, 8, 16] : [2]) {
      const target = beat * beats;
      const reach = Math.max(2, slack * beats);
      if (target + reach > fits) break;
      let top = Math.round(target);
      for (let lag = Math.ceil(target - reach); lag <= target + reach; lag += 1) {
        if (this.repeat[lag] > this.repeat[top]) top = lag;
      }
      const [a, b, c] = [this.repeat[top - 1], this.repeat[top], this.repeat[top + 1]];
      // Not a peak: these beats do not line up, so stop here.
      if (b < a || b < c || b <= 0) break;
      const bend = a - 2 * b + c;
      beat = (top + (bend < 0 ? (0.5 * (a - c)) / bend : 0)) / beats;
      slack = 0.75 / beats;
    }
    return (60 * this.fps) / beat;
  }
}
