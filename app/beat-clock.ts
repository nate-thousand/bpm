// Says when the next beat lands, so the beat strip can move with the music.
// Pure code with no DOM access. It only looks: the tempo reading never
// depends on it.
//
// The neural tracker hears where the beats were, a few seconds apart. Between
// its answers the clock counts on at the same tempo. It stops as soon as the
// answers are old, unsure or at odds with the number on screen.

/** The row of beats has to fit the sound this well. */
const MIN_FIT = 0.5;
/** The tracker answers every 4 s once locked. Past this it is out of date. */
const FRESH_MS = 7000;
const SAME_TEMPO = 0.03;
/** This close, the number on screen is the finer of the two. */
const FINE = 0.006;

export type BeatMark = {
  /** When one beat landed, in ms. */
  at: number;
  bpm: number;
  fit: number;
};

export class BeatClock {
  private mark: { at: number; period: number; heard: number } | null = null;
  private last = -Infinity;

  /** `shown` is the locked number, which may be half or double `mark.bpm`. */
  set(mark: BeatMark, shown: number, now: number) {
    if (mark.fit < MIN_FIT) return;
    const octave = [0.25, 0.5, 1, 2, 4].find(
      (m) => Math.abs(shown / (mark.bpm * m) - 1) <= SAME_TEMPO,
    );
    if (!octave) {
      this.stop();
      return;
    }
    const heard = mark.bpm * octave;
    const period = 60000 / (Math.abs(shown / heard - 1) <= FINE ? shown : heard);
    let { at } = mark;
    if (octave < 1 && this.mark) {
      // Every second beat counts: stay on the ones already being counted.
      const step = 60000 / mark.bpm;
      const off = (k: number) => {
        const beats = (at + k * step - this.mark!.at) / period;
        return Math.abs(beats - Math.round(beats));
      };
      let best = 0;
      for (let k = 1; k < 1 / octave; k += 1) if (off(k) < off(best)) best = k;
      at += best * step;
    }
    this.mark = { at, period, heard: now };
  }

  stop() {
    this.mark = null;
    this.last = -Infinity;
  }

  get running() {
    return this.mark !== null;
  }

  /** True once for each beat, on the first call after it lands. */
  tick(now: number) {
    if (!this.mark) return false;
    const { at, period, heard } = this.mark;
    if (now - heard > FRESH_MS) {
      this.stop();
      return false;
    }
    const beat = at + Math.floor((now - at) / period) * period;
    // Late by more than a moment (a hidden page, a new mark) is not a beat,
    // and a small correction must not count the same one twice.
    if (now - beat > 60 || beat - this.last < period / 2) return false;
    this.last = beat;
    return true;
  }
}
