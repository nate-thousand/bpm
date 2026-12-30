// Turns the newest sound into power per frequency with as little delay as
// the physics allows.
//
// The browser's own analyser weighs the middle of its window most, so sound
// reaches full height only once it is half a window old: 85 ms for the lows.
// These windows peak on the newest few milliseconds and fade into the past.
// Low notes need a longer look than high ones, so there are three.

type Band = {
  /** Lowest frequency this window is used for. */
  from: number;
  fftSize: number;
  /** The window peaks at twice this age. */
  tauMs: number;
};

export const BANDS: readonly Band[] = [
  { from: 0, fftSize: 4096, tauMs: 8 },
  { from: 220, fftSize: 2048, tauMs: 2.5 },
  { from: 1300, fftSize: 1024, tauMs: 0.9 },
];

/** Samples needed for one analysis. */
export const SPECTRUM_SAMPLES = 4096;

class Transform {
  /** Power per bin. All bins together add up to the power of the sound. */
  readonly power: Float32Array;
  private readonly window: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly order: Uint16Array;
  private readonly size: number;

  constructor(size: number, tauMs: number, sampleRate: number) {
    this.size = size;
    this.power = new Float32Array(size / 2);
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
    this.cos = new Float32Array(size / 2);
    this.sin = new Float32Array(size / 2);
    this.order = new Uint16Array(size);
    this.window = new Float32Array(size);
    const tau = (tauMs / 1000) * sampleRate;
    let energy = 0;
    for (let i = 0; i < size; i += 1) {
      const age = (size - i) / tau;
      this.window[i] = age * age * Math.exp(-age);
      energy += this.window[i] ** 2;
    }
    const scale = Math.sqrt(2 / (size * energy));
    for (let i = 0; i < size; i += 1) this.window[i] *= scale;
    const bits = Math.log2(size);
    for (let i = 0; i < size; i += 1) {
      this.order[i] = (this.order[i >> 1] >> 1) | ((i & 1) << (bits - 1));
    }
    for (let i = 0; i < size / 2; i += 1) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / size);
    }
  }

  run(samples: Float32Array) {
    const { size, re, im, cos, sin, order, window, power } = this;
    const start = samples.length - size;
    for (let i = 0; i < size; i += 1) {
      re[order[i]] = samples[start + i] * window[i];
    }
    im.fill(0);
    for (let half = 1; half < size; half *= 2) {
      const stride = size / 2 / half;
      for (let block = 0; block < size; block += half * 2) {
        for (let k = 0; k < half; k += 1) {
          const c = cos[k * stride];
          const s = sin[k * stride];
          const a = block + k;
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
    for (let i = 0; i < power.length; i += 1) {
      power[i] = re[i] * re[i] + im[i] * im[i];
    }
  }
}

/** Power per bin for each of BANDS, from the newest samples. */
export class FastSpectrum {
  private readonly transforms: Transform[];

  constructor(sampleRate: number) {
    this.transforms = BANDS.map(
      ({ fftSize, tauMs }) => new Transform(fftSize, tauMs, sampleRate),
    );
  }

  /** `samples` holds SPECTRUM_SAMPLES samples, the newest last. */
  analyse(samples: Float32Array): Float32Array[] {
    return this.transforms.map((transform) => {
      transform.run(samples);
      return transform.power;
    });
  }
}
