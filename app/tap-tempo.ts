// Tap tempo. Pure code with no DOM access, so the page, the mic hint and the
// Node tests and simulation share it.
//
// Every tap in a run gets a beat number, and the tempo is the slope of a
// straight line through tap time against beat number. That uses every tap, a
// skipped beat only skips a number, and the scatter around the line says how
// far off the tempo could be.

/** A gap longer than this starts a new run. */
const RESTART_MS = 2500;
/** Two taps closer than this are one tap that bounced. */
const BOUNCE_MS = 150;
/** Taps kept in the fit. */
const MAX_TAPS = 32;
/** Taps before the reading can lock. */
const LOCK_TAPS = 8;
/** The lock needs the likely error (95%) under this many BPM. */
const LOCK_ERROR = 1;
/** A lock is kept until the likely error grows past this. */
const UNLOCK_ERROR = 1.5;
/** Below this likely error the first decimal means something. */
const DECIMAL_ERROR = 0.3;
/** How far from the beat a tap may land, as a share of the beat. */
const OFF_BEAT = 0.3;
/** Taps before the grid is trusted enough to reject a tap. */
const TRUST_TAPS = 5;
/** Gaps that must agree before a different tempo counts as a change. */
const CHANGE_GAPS = 4;
/** How different the new tempo must be, as a share of the old one. */
const CHANGE_SIZE = 0.08;
/** How many of the latest taps are checked for drifting off the older ones. */
const DRIFT_TAPS = [4, 6, 8, 12];
/** Older taps needed before that check, or leaving out a slip, means anything. */
const DRIFT_BASE = 8;
/** How unlikely the drift must be, in standard errors. */
const DRIFT_LIMIT = 5;
/** Nobody taps tighter than this, so smaller scatter is luck. */
const LEAST_SPREAD_MS = 8;
/** The lock allows this share of the taps to be left out as strays. */
const STRAY_SHARE = 0.15;
/** The lock also needs taps to land this close to the beat, as a share of it. */
const LOCK_SPREAD = 0.12;
/** A tap this many times further out than the rest is a slip. */
const SLIP_LIMIT = 6;

type Beat = { time: number; index: number };
type Fit = { period: number; start: number; spread: number; error: number };

export type TapReading = {
  /** Beats per minute, or null before the second tap. */
  bpm: number | null;
  /** Likely error in BPM (95%). Infinity until there are enough taps. */
  error: number;
  locked: boolean;
  /** True once the first decimal is worth showing. */
  precise: boolean;
  /** Taps used in this run. */
  taps: number;
  /** What this tap did: joined the run, started one, or was left out. */
  result: "counted" | "started" | "ignored";
};

export const EMPTY_TAP_READING: TapReading = {
  bpm: null,
  error: Infinity,
  locked: false,
  precise: false,
  taps: 0,
  result: "ignored",
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Numbers the taps of a short run by comparing each gap to the usual gap. */
function numberBeats(times: number[]): Beat[] {
  const gaps = times.slice(1).map((time, i) => time - times[i]);
  const usual = gaps.length ? median(gaps) : 1;
  let index = 0;
  return times.map((time, i) => {
    if (i > 0) index += Math.max(1, Math.round(gaps[i - 1] / usual));
    return { time, index };
  });
}

/** Leaves out one tap that sits far off a line the others agree on. */
function dropSlip(beats: Beat[]): Beat[] {
  const fit = fitLine(beats);
  if (!fit || beats.length <= DRIFT_BASE) return beats;
  const offset = (line: Fit, beat: Beat) =>
    Math.abs(beat.time - line.start - line.period * beat.index);
  // A late first tap bends the line toward itself, so always try it as well.
  const worst = beats.reduce((a, b) => (offset(fit, b) > offset(fit, a) ? b : a));
  for (const slip of [worst, beats[0]]) {
    const rest = beats.filter((beat) => beat !== slip);
    const line = fitLine(rest);
    if (
      line &&
      offset(line, slip) > SLIP_LIMIT * Math.max(line.spread, LEAST_SPREAD_MS)
    ) {
      return rest;
    }
  }
  return beats;
}

function fitLine(beats: Beat[]): Fit | null {
  const n = beats.length;
  if (n < 2) return null;
  const meanIndex = beats.reduce((sum, b) => sum + b.index, 0) / n;
  const meanTime = beats.reduce((sum, b) => sum + b.time, 0) / n;
  let across = 0;
  let along = 0;
  for (const beat of beats) {
    across += (beat.index - meanIndex) * (beat.time - meanTime);
    along += (beat.index - meanIndex) ** 2;
  }
  const period = across / along;
  const start = meanTime - period * meanIndex;
  let squares = 0;
  for (const beat of beats) {
    squares += (beat.time - start - period * beat.index) ** 2;
  }
  const spread = n > 2 ? Math.sqrt(squares / (n - 2)) : Infinity;
  // Error of the slope, turned from milliseconds per beat into BPM.
  const error =
    n > 2
      ? (1.96 * (spread / Math.sqrt(along)) * 60000) / period ** 2
      : Infinity;
  return { period, start, spread, error };
}

export class TapTempo {
  private beats: Beat[] = [];
  /** The latest taps as they came, including any left out of the fit. */
  private recent: number[] = [];
  private fit: Fit | null = null;
  /** Taps left out of this run. */
  private strays = 0;
  private locked = false;
  private precise = false;

  reset() {
    this.beats = [];
    this.recent = [];
    this.fit = null;
    this.strays = 0;
    this.locked = false;
    this.precise = false;
  }

  /** Adds a tap, in milliseconds on any steady clock. */
  tap(time: number): TapReading {
    const last = this.recent[this.recent.length - 1];
    if (last === undefined || time - last > RESTART_MS || time < last) {
      this.startFrom([time]);
      return this.reading("started");
    }
    if (time - last < BOUNCE_MS) return this.reading("ignored");

    this.recent.push(time);
    if (this.recent.length > CHANGE_GAPS + 1) this.recent.shift();

    let result: TapReading["result"] = "counted";
    if (this.fit && this.beats.length >= TRUST_TAPS) {
      const { period, start } = this.fit;
      const previous = this.beats[this.beats.length - 1].index;
      const position = (time - start) / period;
      const index = Math.round(position);
      if (index > previous && Math.abs(position - index) <= OFF_BEAT) {
        this.beats.push({ time, index });
        if (this.beats.length > MAX_TAPS) this.beats.shift();
        // Good taps slowly make up for an old stray.
        this.strays *= 0.95;
      } else {
        result = "ignored";
        this.strays += 1;
      }
    } else {
      this.beats = numberBeats([...this.beats.map((b) => b.time), time]);
    }

    const drifted = this.driftedTaps();
    if (drifted) {
      this.startFrom(drifted);
      return this.reading("started");
    }
    const kept = dropSlip(this.beats);
    this.strays += this.beats.length - kept.length;
    this.beats = kept;
    this.fit = fitLine(this.beats);

    if (this.tempoChanged()) {
      this.startFrom(this.recent);
      return this.reading("started");
    }
    return this.reading(result);
  }

  private startFrom(times: number[]) {
    this.recent = times.slice(-(CHANGE_GAPS + 1));
    this.beats = numberBeats(times);
    this.fit = fitLine(this.beats);
    this.strays = 0;
    this.locked = false;
    this.precise = false;
  }

  /**
   * True when the latest gaps agree with each other but not with the run:
   * the song changed, or the first taps set the wrong tempo.
   */
  private tempoChanged() {
    if (!this.fit || this.recent.length <= CHANGE_GAPS) return false;
    const gaps = this.recent.slice(1).map((time, i) => time - this.recent[i]);
    const usual = median(gaps);
    if (gaps.some((gap) => Math.abs(gap / usual - 1) > 0.15)) return false;
    const now = (this.recent[CHANGE_GAPS] - this.recent[0]) / CHANGE_GAPS;
    return Math.abs(now / this.fit.period - 1) > CHANGE_SIZE;
  }

  /**
   * Catches a small change of tempo, such as the next song in a mix. The
   * latest taps slide steadily off the line through the older ones, long
   * before the average moves. Returns the taps that belong to the new tempo.
   */
  private driftedTaps(): number[] | null {
    for (const count of DRIFT_TAPS) {
      const older = this.beats.slice(0, -count);
      if (older.length < DRIFT_BASE) break;
      const line = fitLine(older);
      if (!line) break;
      const latest = this.beats.slice(-count);
      const offsets = latest.map(
        (beat) => beat.time - line.start - line.period * beat.index,
      );
      const side = Math.sign(offsets[0]);
      if (offsets.some((offset) => Math.sign(offset) !== side)) continue;
      const mean = (values: number[]) =>
        values.reduce((sum, value) => sum + value, 0) / values.length;
      const center = mean(older.map((beat) => beat.index));
      const along = older.reduce((sum, b) => sum + (b.index - center) ** 2, 0);
      const reach = mean(latest.map((beat) => beat.index)) - center;
      const expected =
        Math.max(line.spread, LEAST_SPREAD_MS) *
        Math.sqrt(1 / count + 1 / older.length + reach ** 2 / along);
      if (Math.abs(mean(offsets)) > DRIFT_LIMIT * expected) {
        return latest.map((beat) => beat.time);
      }
    }
    return null;
  }

  private reading(result: TapReading["result"]): TapReading {
    const { fit } = this;
    const error = fit?.error ?? Infinity;
    // Dropping ragged taps would make the rest look steady, so count them.
    const steady =
      fit !== null &&
      fit.spread < fit.period * LOCK_SPREAD &&
      this.strays <= Math.max(1, this.beats.length * STRAY_SHARE);
    const enough = this.beats.length >= LOCK_TAPS && steady;
    this.locked = enough && error < (this.locked ? UNLOCK_ERROR : LOCK_ERROR);
    this.precise =
      this.locked && error < DECIMAL_ERROR * (this.precise ? 1.5 : 1);
    return {
      bpm: fit ? 60000 / fit.period : null,
      error,
      locked: this.locked,
      precise: this.precise,
      taps: this.beats.length,
      result,
    };
  }
}
