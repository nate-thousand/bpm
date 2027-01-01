// Live tempo engine. Pure functions and classes with no DOM access, so the
// same code runs in the audio worklet, a worker, and the Node tests.
//
// Two unrelated methods listen: periodicity.ts looks for hits that repeat, and
// the neural tracker (neural-beats.ts) looks for beats. The number is shown
// once they agree, or once the repeats alone are very clear for a while.
// Anything less stays "listening".

import { MAX_BPM, MIN_BPM, Periodicity } from "./periodicity.ts";

/** Samples per onset frame at 44.1 kHz. See onsetHop for other rates. */
export const ONSET_HOP = 256;
/** Keeps about 172 frames a second whatever rate the mic runs at. */
export const onsetHop = (sampleRate: number) =>
  Math.max(1, Math.round((ONSET_HOP * sampleRate) / 44100));

/** How often the app asks for a reading. */
export const ANALYSIS_SECONDS = 0.25;
/** The neural tracker's first answer comes after this much sound. */
export const NEURAL_START = 3;

export const TEMPO_TUNING = {
  /** The most sound used for one reading. */
  windowSeconds: 10,
  /** The latest sound, checked for a change of song. */
  recentSeconds: 4,
  recentBeats: 6,
  minSeconds: 2.5,
  /** Which of several equally good tempos to pick, before anything else says. */
  usualBpm: 115,
  usualWidth: 0.9,
  /** The neural tracker is right 96% of the time from here up. */
  neuralConfidence: 0.9,
  neuralSeconds: 3,
  /** A tempo both methods hear needs this score, */
  agreedScore: 0.1,
  /** at least this share of the best other rhythm's score, */
  agreedShare: 0.75,
  /** and this many readings in a row. */
  agreedReadings: 3,
  /** The same for a tempo only the repeats show. */
  aloneScore: 0.3,
  aloneShare: 1.3,
  aloneReadings: 10,
  /** How much of each new measurement a locked tempo takes on. */
  ease: 0.15,
  /** A drummer's tempo breathes, so there the number is a slow average, */
  looseReadings: 30,
  /** and only a bigger move is a new pace. */
  looseShift: 0.025,
  /** Played by hand: the last few beats stray this far from the last 10 s. */
  loose: 0.002,
  /** The whole number on screen changes when the tempo is this far from it. */
  hold: 0.6,
  looseHold: 0.9,
  /** and, played by hand, has stayed that far off for this long. */
  looseWait: 4,
  /** Readings before a lock may count as programmed, not played. */
  steadyReadings: 16,
  /** Readings count as the same tempo within this share. */
  same: 0.005,
  /** The latest sound runs at a new pace when it differs by this share, */
  shift: 0.01,
  /** and fits that pace this many times better than the old one. */
  shiftShare: 1.25,
  /** Readings in a row against the lock before it is dropped. */
  doubts: 6,
  /** With no clear rhythm either way, the lock lasts this long. */
  holdSeconds: 8,
};

/** How long a tapped tempo steers the reading. */
const HINT_SECONDS = 45;
/** Taps are a few percent off; anything within this counts as the same tempo. */
const HINT_TOLERANCE = 0.05;
/** Below this loudness there is nothing to hear. */
const SILENCE_RMS = 0.0004;
const SILENCE_SECONDS = 1.5;
/** An unlocked number fades from the screen after this long. */
const FORGET_SECONDS = 6;
/** The neural tracker's decimals are good from this much sound up, */
const EXACT_SECONDS = 8;
/** to within this share. */
const EXACT_SHARE = 0.003;
/** Neural answers in a row that must ask for half or double time. */
const OCTAVE_ANSWERS = 4;

const usable = (bpm: number | null): bpm is number =>
  bpm !== null && Number.isFinite(bpm) && bpm >= MIN_BPM * 0.95 && bpm <= MAX_BPM * 1.05;
const within = (a: number, b: number, share: number) => Math.abs(a / b - 1) <= share;
/** True when a and b are the same tempo, or half, double or a quarter of it. */
const related = (a: number, b: number, share: number) =>
  [0.25, 0.5, 1, 2, 4].some((m) => within(a, b * m, share));

/**
 * Splits audio into bands at the given crossover frequencies (two-pole
 * low-passes, differenced) and returns a push function. Every `hop` samples
 * it returns [onsetFlux, rms, ...bandFlux]; otherwise null. Quiet sound is
 * turned up first, so a record across the room has hits as clear as one next
 * to the mic. Self-contained on purpose: it is stringified into the worklet.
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
  let frames = 0;
  let usual = 0;
  /** Frames over which the usual loudness is worked out: about 3 s. */
  const memory = (3 * sampleRate) / hop;

  return function push(x: number): number[] | null {
    // One bad sample would stay in the filters for good.
    if (!(Math.abs(x) < 1e3)) x = 0;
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
    for (let b = 0; b < bandCount; b += 1) total += energy[b] / hop;
    frames += 1;
    usual += (total - usual) / Math.min(frames, memory);
    const gain = Math.max(1e4, 100 / Math.max(usual, 1e-8));
    for (let b = 0; b < bandCount; b += 1) {
      const level = Math.log1p((energy[b] / hop) * gain);
      const rise = Math.max(0, level - previous[b]);
      previous[b] = level;
      out[0] += rise;
      energy[b] = 0;
      out.push(rise);
    }
    out[1] = Math.sqrt(total);
    count = 0;
    return out;
  };
}

export type TempoReading = {
  /** Rounded for display. Null until there is a tempo to trust. */
  bpm: number | null;
  /** The same with decimals. */
  exactBpm: number | null;
  /** True while the number can be trusted right now. */
  locked: boolean;
  /** 0 to 1, how well the sound repeats at this tempo. */
  confidence: number;
  /** True while there is something to hear. */
  hasSignal: boolean;
};

export type NeuralAnswer = {
  bpm: number;
  confidence: number;
  /** How much sound it rests on. */
  seconds: number;
};

type Candidate = { bpm: number; score: number; agreed: boolean };

export class LiveTempoTracker {
  readonly fps: number;
  private readonly size: number;
  private bands: Float32Array[] = [];
  private written = 0;
  /** First frame of the song playing now. */
  private since = 0;
  private quietFrames = 0;
  private current: number | null = null;
  private displayed: number | null = null;
  private locked = false;
  /** The frame at which the sound last backed the current tempo. */
  private backedAt = 0;
  private confidence = 0;
  private candidates: Candidate[] = [];
  private doubts = 0;
  /** The latest sound's own tempo, while it differs from the lock. */
  private shifts: number[] = [];
  private octaveVotes: number[] = [];
  /** Readings since the lock, and how far the latest beats usually stray. */
  private held = 0;
  private stray = 0;
  /** The frame since which the number on screen has been off. */
  private offSince: number | null = null;
  /** What the average rests on, in readings of a full 10 s. */
  private weight = 0;
  private range: TempoRange | null = null;
  private hint: number | null = null;
  private hintUntil = 0;
  /** The shown tempo came from taps and has not been measured yet. */
  private fromTaps = false;
  private neural: number | null = null;
  private neuralUntil = 0;
  /** Its tempo is exact enough to check decimals against. */
  private neuralExact = false;

  constructor(fps: number) {
    this.fps = fps;
    this.size = Math.ceil(fps * TEMPO_TUNING.windowSeconds);
  }

  push(flux: number, rms: number, bands: number[] = [flux]) {
    if (this.bands.length !== bands.length) {
      this.bands = bands.map(() => new Float32Array(this.size));
    }
    const index = this.written % this.size;
    for (let b = 0; b < bands.length; b += 1) this.bands[b][index] = bands[b];
    this.written += 1;
    this.quietFrames = rms < SILENCE_RMS ? this.quietFrames + 1 : 0;
  }

  reset() {
    this.since = this.written;
    this.quietFrames = 0;
    this.clear();
    this.hint = null;
    this.neural = null;
  }

  private clear() {
    this.current = null;
    this.displayed = null;
    this.locked = false;
    this.fromTaps = false;
    this.confidence = 0;
    this.startOver();
  }

  /** Forgets the evidence but not the number. */
  private startOver() {
    this.locked = false;
    this.candidates = [];
    this.doubts = 0;
    this.shifts = [];
    this.octaveVotes = [];
    this.held = 0;
    this.stray = 0;
    this.weight = 0;
  }

  /** Fold every reading into this range (null: choose the octave itself). */
  setRange(range: TempoRange | null) {
    this.range = range;
    if (this.current !== null) this.show(this.current);
  }

  /**
   * A tempo the DJ tapped while listening. For a while it decides the rhythm
   * and the octave, and shows at once. The sound still has to back it.
   */
  setHint(bpm: number | null) {
    this.hint = usable(bpm) ? bpm : null;
    if (this.hint === null) return;
    this.hintUntil = this.written + this.fps * HINT_SECONDS;
    if (this.current === null || !within(this.current, this.hint, HINT_TOLERANCE)) {
      this.startOver();
      this.fromTaps = true;
      this.backedAt = this.written;
      this.displayed = null;
      this.show(this.hint);
    }
  }

  /** The neural tracker's latest answer, or null when it heard no beat. */
  setNeural(answer: NeuralAnswer | null) {
    this.neural =
      answer && answer.confidence >= TEMPO_TUNING.neuralConfidence && usable(answer.bpm)
        ? answer.bpm
        : null;
    this.neuralUntil = this.written + this.fps * TEMPO_TUNING.neuralSeconds;
    this.neuralExact = (answer?.seconds ?? 0) >= EXACT_SECONDS;
    if (this.neural !== null && this.locked && this.current !== null) {
      this.voteOctave(this.neural / this.current);
    }
  }

  /** Switches to half or double time once the neural tracker insists. */
  private voteOctave(ratio: number) {
    const wanted = [0.5, 2].find((m) => within(ratio, m, 0.03));
    if (!wanted || this.range || this.hint !== null) {
      this.octaveVotes = [];
      return;
    }
    if (this.octaveVotes[0] !== wanted) this.octaveVotes = [];
    this.octaveVotes.push(wanted);
    if (this.octaveVotes.length >= OCTAVE_ANSWERS && this.current !== null) {
      this.octaveVotes = [];
      this.show(this.current * wanted);
    }
  }

  private expire() {
    if (this.hint !== null && this.written > this.hintUntil) this.hint = null;
    if (this.neural !== null && this.written > this.neuralUntil) this.neural = null;
  }

  private show(bpm: number) {
    this.current = foldToRange(bpm, this.range);
    // The whole number waits for a clear move, so it does not flicker.
    const t = TEMPO_TUNING;
    const loose = this.locked && this.loose;
    if (this.displayed !== null) {
      if (Math.abs(this.current - this.displayed) <= (loose ? t.looseHold : t.hold)) {
        this.offSince = null;
        return;
      }
      // A drummer often comes back by itself. A real jump shows at once.
      this.offSince ??= this.written;
      const waited = this.written - this.offSince >= t.looseWait * this.fps;
      if (loose && !waited && within(this.current, this.displayed, t.looseShift)) return;
    }
    this.offSince = null;
    this.displayed = Math.round(this.current);
  }

  /** The last `seconds` of this song, or null if there is not enough yet. */
  private listen(seconds: number): Periodicity | null {
    const count = Math.min(
      Math.round(seconds * this.fps),
      this.written - this.since,
      this.size,
    );
    if (count < this.fps * TEMPO_TUNING.minSeconds) return null;
    const start = this.written - count;
    return new Periodicity(
      this.bands.map((band) =>
        Float32Array.from({ length: count }, (_, i) => band[(start + i) % this.size]),
      ),
      this.fps,
    );
  }

  /**
   * The repeats give the finest tempo when the drums are exact. Played by
   * hand, they can favor one loose bar, so the beats set the limits.
   */
  private measure(sound: Periodicity, bpm: number) {
    const measured = sound.refine(bpm);
    if (this.neural === null || !this.neuralExact) return measured;
    const octave = [0.25, 0.5, 1, 2, 4].find((m) => within(measured, this.neural! * m, 0.03));
    if (!octave) return measured;
    const beats = this.neural * octave;
    return Math.min(beats * (1 + EXACT_SHARE), Math.max(beats * (1 - EXACT_SHARE), measured));
  }

  private usual = (bpm: number) =>
    Math.exp(
      -0.5 *
        (Math.log2(bpm / TEMPO_TUNING.usualBpm) / TEMPO_TUNING.usualWidth) ** 2,
    );

  /** The best guess from this reading, or null when nothing is good enough. */
  private find(sound: Periodicity): Candidate | null {
    const t = TEMPO_TUNING;
    const steer = this.hint ?? this.neural;
    if (steer !== null) {
      const share = this.hint !== null ? HINT_TOLERANCE : 0.03;
      const heard = sound.near(steer, share);
      const other = sound.best(this.usual, (bpm) => !related(bpm, heard.bpm, 0.04));
      if (heard.score >= t.agreedScore && heard.score >= other.score * t.agreedShare) {
        return { bpm: this.measure(sound, heard.bpm), score: heard.score, agreed: true };
      }
      // Two methods that disagree are not an answer. Wrong taps are dropped.
      if (this.hint === null) return null;
      if (heard.score < other.score * t.agreedShare) this.hint = null;
    }
    const heard = sound.best(this.usual);
    if (heard.score < t.aloneScore) return null;
    const other = sound.best(this.usual, (bpm) => !related(bpm, heard.bpm, 0.04));
    if (heard.score < other.score * t.aloneShare) return null;
    return { bpm: this.measure(sound, heard.bpm), score: heard.score, agreed: false };
  }

  /** Collects readings until enough of them agree. */
  private settle(sound: Periodicity) {
    const t = TEMPO_TUNING;
    const found = this.find(sound);
    if (!found) {
      this.candidates = [];
      return;
    }
    if (this.candidates.some((c) => !within(c.bpm, found.bpm, t.same * 2))) {
      this.candidates = [];
    }
    this.candidates.push(found);
    const agreed = this.candidates.slice(-t.agreedReadings);
    const enough =
      (agreed.length === t.agreedReadings && agreed.every((c) => c.agreed)) ||
      this.candidates.length >= t.aloneReadings;
    const latest = this.candidates.slice(-t.agreedReadings).map((c) => c.bpm);
    if (!enough || Math.max(...latest) / Math.min(...latest) - 1 > t.same) return;
    this.startOver();
    this.locked = true;
    this.fromTaps = false;
    this.displayed = null;
    this.backedAt = this.written;
    this.confidence = found.score;
    this.show(found.bpm);
  }

  /** Keeps a lock true: follows drift, and notices the next song. */
  private follow(sound: Periodicity) {
    const t = TEMPO_TUNING;
    // Measured in the octave it was heard in, whatever the range shows.
    const current = this.current!;
    const recent = this.listen(
      Math.max(t.recentSeconds, (t.recentBeats * 60) / current),
    );
    if (!recent) return;
    const backing = recent.near(current, 0.04);
    const other = recent.best(this.usual, (bpm) => !related(bpm, current, 0.05));
    const against =
      other.score > t.aloneScore && backing.score < other.score * t.agreedShare;
    const disputed =
      this.neural !== null && !related(this.neural, current, 0.04);
    this.confidence = Math.max(0, backing.score);

    if (backing.score >= t.agreedScore && !against && !disputed) {
      this.doubts = 0;
      this.backedAt = this.written;
      this.track(sound, recent, backing.bpm);
      return;
    }
    if (against || disputed) this.doubts += 1;
    const lost = this.written - this.backedAt > this.fps * t.holdSeconds;
    if (this.doubts >= t.doubts || lost) this.newSong();
  }

  /** True while the playing may be by hand, which is assumed at first. */
  private get loose() {
    return this.held < TEMPO_TUNING.steadyReadings || this.stray > TEMPO_TUNING.loose;
  }

  /** Follows a tempo that moves a little, or jumps to a close one. */
  private track(sound: Periodicity, recent: Periodicity, heard: number) {
    const t = TEMPO_TUNING;
    const current = this.current!;
    const now = recent.refine(heard);
    const loose = this.loose;
    // Loose playing moves the latest few beats around, so a new pace has to fit
    // them clearly better, and the neural tracker must not object.
    const moved =
      !within(now, current, loose ? t.looseShift : t.shift) &&
      recent.score(now) > recent.score(current) * t.shiftShare &&
      (this.neural === null || related(this.neural, now, 0.015));
    if (!moved) {
      this.shifts = [];
      const steady = this.measure(sound, sound.near(current, loose ? 0.02 : 0.01).bpm);
      if (!within(steady, current, 0.025)) return;
      this.held += 1;
      this.stray += (Math.abs(now / steady - 1) - this.stray) / Math.min(this.held, t.looseReadings);
      // Early readings rest on less sound, so they count for less.
      const weight = Math.min(1, (this.written - this.since) / this.size) ** 2;
      this.weight = Math.min(t.looseReadings, this.weight + weight);
      const ease = loose ? weight / this.weight : t.ease;
      this.show(current + ease * (steady - current));
      return;
    }
    if (this.shifts.some((bpm) => !within(bpm, now, t.same))) this.shifts = [];
    this.shifts.push(now);
    if (this.shifts.length < t.doubts) return;
    this.shifts = [];
    this.since = Math.max(
      this.since,
      this.written - Math.round(this.fps * t.recentSeconds),
    );
    this.held = 0;
    this.stray = 0;
    this.weight = 0;
    // A new pace shows at once.
    this.displayed = null;
    this.show(now);
  }

  private newSong() {
    this.since = Math.max(
      this.since,
      this.written - Math.round(this.fps * TEMPO_TUNING.recentSeconds),
    );
    this.hint = null;
    this.startOver();
    this.backedAt = this.written;
  }

  analyze(): TempoReading {
    this.expire();
    const hasSignal = this.quietFrames < this.fps * SILENCE_SECONDS;
    if (!hasSignal) {
      this.since = this.written;
      this.startOver();
    }
    const sound = hasSignal ? this.listen(TEMPO_TUNING.windowSeconds) : null;
    if (sound) {
      if (this.locked) this.follow(sound);
      else this.settle(sound);
    }
    if (
      !this.locked &&
      this.current !== null &&
      this.written - this.backedAt > this.fps * FORGET_SECONDS &&
      (!this.fromTaps || this.hint === null)
    ) {
      this.clear();
    }
    return {
      bpm: this.displayed,
      exactBpm: this.current,
      locked: this.locked,
      confidence: Math.min(1, this.confidence),
      hasSignal,
    };
  }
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
    // Four frames per message: every message wakes the analysis worker.
    this.frames = [];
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
    this.started = false;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i += 1) {
        const result = this.push(channel[i]);
        if (result && this.frames.push(result) === 4) {
          this.out.postMessage(this.frames);
          this.frames = [];
        }
      }
      if (this.audioOut) {
        if (!this.started) {
          this.started = true;
          this.audioOut.postMessage(currentTime);
        }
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
