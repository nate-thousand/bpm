// Spectrum levels for the mic screen. Pure code with no DOM or audio access,
// so the page and the Node tests share it.
//
// Two analyses feed it. The fast one keeps up with hats and snares; the slow
// one is four times finer, which the lows need to tell a kick from a bass
// line. Each bar adds up the power between its two edges, so both analyses
// give the same height and the change from one to the other does not show.

export const SPECTRUM_MIN_HZ = 40;
export const SPECTRUM_MAX_HZ = 16000;
export const FAST_FFT = 2048;
export const SLOW_FFT = 8192;
/** Marks under the bars. */
export const SPECTRUM_MARKS = [
  { hz: 60, label: "60" },
  { hz: 250, label: "250" },
  { hz: 1000, label: "1k" },
  { hz: 4000, label: "4k" },
  { hz: 12000, label: "12k" },
];

/** How far below the loudest bar the display reaches, in dB. */
const RANGE_DB = 42;
/** The auto level never turns up past this, so room hiss stays low. */
const QUIET_DB = -68;
/** Space kept above the loudest bar, in dB. */
const HEADROOM_DB = 3;
const LEVEL_UP_MS = 120;
/** How fast the auto level comes back up in quiet parts, in dB per second. */
const LEVEL_DOWN = 4;
const RISE_MS = 14;
const FALL_MS = 170;
const PEAK_HOLD_MS = 450;
/** Peak lines drop at this share of the height per second, per second. */
const PEAK_GRAVITY = 2.4;
/** Bars below this frequency lift on the beat. */
const BEAT_MAX_HZ = 140;
const BEAT_LIFT = 0.14;
const BEAT_MS = 110;

const OCTAVES = Math.log2(SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ);

/** Where a frequency sits across the display, 0 to 1. */
export function spectrumPosition(hz: number) {
  return Math.log2(hz / SPECTRUM_MIN_HZ) / OCTAVES;
}

type Bar = {
  slow: boolean;
  /** Edges in bins of the analysis this bar reads. */
  from: number;
  to: number;
  onBeat: boolean;
};

function layoutBars(count: number, sampleRate: number): Bar[] {
  const fastWidth = sampleRate / FAST_FFT;
  const slowWidth = sampleRate / SLOW_FFT;
  const edge = (i: number) => SPECTRUM_MIN_HZ * 2 ** ((OCTAVES * i) / count);
  return Array.from({ length: count }, (_, i) => {
    const low = edge(i);
    const high = edge(i + 1);
    const slow = high - low < fastWidth * 2;
    const width = slow ? slowWidth : fastWidth;
    // Bin k covers k - 0.5 to k + 0.5.
    return {
      slow,
      from: low / width + 0.5,
      to: high / width + 0.5,
      onBeat: high <= BEAT_MAX_HZ,
    };
  });
}

export class SpectrumMeter {
  readonly count: number;
  /** Bar heights, 0 to 1. */
  readonly levels: Float32Array;
  /** Peak line heights, 0 to 1. */
  readonly peaks: Float32Array;
  private readonly bars: Bar[];
  private readonly held: Float32Array;
  private readonly falling: Float32Array;
  private top = QUIET_DB;
  private sinceBeat = Infinity;

  constructor(count: number, sampleRate: number) {
    this.count = count;
    this.bars = layoutBars(count, sampleRate);
    this.levels = new Float32Array(count);
    this.peaks = new Float32Array(count);
    this.held = new Float32Array(count);
    this.falling = new Float32Array(count);
  }

  /** Lifts the low bars for a moment. */
  beat() {
    this.sinceBeat = 0;
  }

  /** Takes both analyses in dB, and the time since the last call. */
  update(fast: Float32Array, slow: Float32Array, elapsedMs: number) {
    const ms = Math.min(250, Math.max(0, elapsedMs));
    const heard = this.bars.map((bar) => this.power(bar, bar.slow ? slow : fast));

    const loudest = Math.max(QUIET_DB, ...heard);
    this.top =
      loudest > this.top
        ? this.top + (loudest - this.top) * (1 - Math.exp(-ms / LEVEL_UP_MS))
        : Math.max(loudest, this.top - (LEVEL_DOWN * ms) / 1000);

    this.sinceBeat += ms;
    const lift = 1 + BEAT_LIFT * Math.exp(-this.sinceBeat / BEAT_MS);
    const rise = 1 - Math.exp(-ms / RISE_MS);
    const fall = Math.exp(-ms / FALL_MS);
    const bottom = this.top + HEADROOM_DB - RANGE_DB;
    for (let i = 0; i < this.count; i += 1) {
      const height = Math.max(0, (heard[i] - bottom) / RANGE_DB);
      const target = Math.min(1, this.bars[i].onBeat ? height * lift : height);
      const level = this.levels[i];
      this.levels[i] =
        target > level
          ? level + (target - level) * rise
          : Math.max(target, level * fall);
      this.movePeak(i, ms);
    }
  }

  private movePeak(i: number, ms: number) {
    if (this.levels[i] >= this.peaks[i]) {
      this.peaks[i] = this.levels[i];
      this.held[i] = 0;
      this.falling[i] = 0;
      return;
    }
    this.held[i] += ms;
    if (this.held[i] < PEAK_HOLD_MS) return;
    this.falling[i] += (PEAK_GRAVITY * ms) / 1000;
    this.peaks[i] = Math.max(
      this.levels[i],
      this.peaks[i] - (this.falling[i] * ms) / 1000,
    );
  }

  /** Power between a bar's edges, in dB, with part bins counted in part. */
  private power(bar: Bar, decibels: Float32Array) {
    const last = Math.min(decibels.length - 1, Math.floor(bar.to));
    let sum = 0;
    for (let bin = Math.floor(bar.from); bin <= last; bin += 1) {
      const share = Math.min(bar.to, bin + 1) - Math.max(bar.from, bin);
      // Silence reads as minus infinity, which adds nothing.
      if (share > 0) sum += share * 10 ** (decibels[bin] / 10);
    }
    return sum > 0 ? 10 * Math.log10(sum) : -Infinity;
  }
}
