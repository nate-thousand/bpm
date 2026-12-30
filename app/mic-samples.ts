// The newest sound from the microphone, for drawing.
//
// Web Audio keeps mic sound in a buffer for 10 ms or more before a page can
// see it. Chrome can hand over the mic's own chunks as they arrive, so those
// are used where they exist. Other browsers read from Web Audio.

import { SPECTRUM_SAMPLES } from "./fast-spectrum";

/** With no chunk for this long, read from Web Audio instead. */
const STALLED_MS = 150;

type AudioChunk = {
  numberOfFrames: number;
  sampleRate: number;
  copyTo(to: Float32Array, options: { planeIndex: number; format: string }): void;
  close(): void;
};
type TrackProcessor = new (options: { track: MediaStreamTrack }) => {
  readable: ReadableStream<AudioChunk>;
};

export class MicSamples {
  /** SPECTRUM_SAMPLES samples, the newest last. */
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
  private readonly direct = new Float32Array(SPECTRUM_SAMPLES);
  private readonly shared = new Float32Array(SPECTRUM_SAMPLES);
  private readonly listener: AnalyserNode;
  private directRate = 0;
  private directAt = -Infinity;
  private reader: ReadableStreamDefaultReader<AudioChunk> | null = null;

  constructor(source: MediaStreamAudioSourceNode) {
    this.samples = this.shared;
    this.sampleRate = source.context.sampleRate;
    // Only for its samples: its own spectrum trails the sound.
    this.listener = source.context.createAnalyser();
    this.listener.fftSize = SPECTRUM_SAMPLES;
    source.connect(this.listener);
    void this.readChunks(source.mediaStream.getAudioTracks()[0]);
  }

  /** Brings `samples` and `sampleRate` up to date. */
  update(now: number) {
    if (now - this.directAt < STALLED_MS) {
      this.samples = this.direct;
      this.sampleRate = this.directRate;
      return;
    }
    this.listener.getFloatTimeDomainData(this.shared);
    this.samples = this.shared;
    this.sampleRate = this.listener.context.sampleRate;
  }

  stop() {
    void this.reader?.cancel().catch(() => undefined);
    this.listener.disconnect();
  }

  private async readChunks(track: MediaStreamTrack) {
    const Processor = (
      window as unknown as { MediaStreamTrackProcessor?: TrackProcessor }
    ).MediaStreamTrackProcessor;
    if (!Processor) return;
    try {
      this.reader = new Processor({ track }).readable.getReader();
      let chunk = new Float32Array(0);
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) return;
        const count = value.numberOfFrames;
        if (chunk.length !== count) chunk = new Float32Array(count);
        this.directRate = value.sampleRate;
        try {
          value.copyTo(chunk, { planeIndex: 0, format: "f32-planar" });
        } finally {
          value.close();
        }
        const newest = chunk.subarray(Math.max(0, count - SPECTRUM_SAMPLES));
        this.direct.copyWithin(0, newest.length);
        this.direct.set(newest, SPECTRUM_SAMPLES - newest.length);
        this.directAt = performance.now();
      }
    } catch {
      // Not supported for this mic: update() reads from Web Audio.
    }
  }
}
