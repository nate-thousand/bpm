"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TempoWorkerIn, TempoWorkerOut } from "./tempo-worker";
import type { NeuralWorkerIn, NeuralWorkerOut } from "./neural-worker";
import {
  buildOnsetWorkletSource,
  LiveTempoTracker,
  TEMPO_RANGES,
  TEMPO_TUNING,
  type TempoRange,
  ANALYSIS_SECONDS,
  onsetHop,
  type TempoReading,
} from "./tempo-engine";
import { BeatClock, type BeatMark } from "./beat-clock";
import { FastSpectrum } from "./fast-spectrum";
import { MicSamples } from "./mic-samples";
import type { ListenStatus, Search } from "./reader-state";
import { SpectrumMeter } from "./spectrum";
import { SpectrumCanvas } from "./spectrum-canvas";
import { TapTempo } from "./tap-tempo";

/** Taps, and the largest likely error, for taps to steer the mic reading. */
const HINT_TAPS = 4;
const HINT_MAX_ERROR = 0.05;
/** With reduced motion on, the spectrum moves this often instead. */
const CALM_FRAME_MS = 400;
const ANALYSIS_MS = ANALYSIS_SECONDS * 1000;
/** A pause longer than this ends the song it interrupted. */
const PAUSE_MS = 2000;
const PREFERENCE_KEY = "tapbpm.listen";

/** Sound needed before there is anything to work out, */
const ANALYZING_MS = 3000;
/** and how long a search may take before the screen offers help. */
const UNCLEAR_MS = 14000;
/** The next frame is on screen about this long after it is drawn. */
const FRAME_LEAD_MS = 8;
/** Two seconds of reading the audio clock, once a frame. */
const CLOCK_READS = 120;
/** Beats heard this long before the lock still count. */
const EARLY_MARK_MS = 3000;
/** A mic that is back this long and still gives nothing is opened again. */
const REVIVE_MS = 1200;
/** Mics that report a delay longer than this are not believed. */
const MAX_MIC_DELAY_S = 0.1;

type Session = {
  context: AudioContext;
  stream: MediaStream;
  mic: MicSamples;
  analysis: TempoAnalysis;
  raf: number;
  timer: number;
};

function readPreference() {
  try {
    return window.localStorage.getItem(PREFERENCE_KEY) === "1";
  } catch {
    return false;
  }
}

function writePreference(on: boolean) {
  try {
    window.localStorage.setItem(PREFERENCE_KEY, on ? "1" : "0");
  } catch {
    // Private mode or blocked storage. Listening still works for this visit.
  }
}

type TempoAnalysis = {
  setRange: (range: TempoRange | null) => void;
  reset: () => void;
  hint: (bpm: number | null) => void;
  stop: () => void;
};

/**
 * Starts loading the neural beat tracker, a 10 MB model that is saved after
 * the first time. Called before the mic opens so neither waits for the other.
 * If it cannot start, listening carries on without it.
 */
function loadNeural() {
  try {
    const neural = new Worker(new URL("./neural-worker.ts", import.meta.url), {
      type: "module",
    });
    const load: NeuralWorkerIn = {
      type: "load",
      base: new URL("/", window.location.href).href,
    };
    neural.postMessage(load);
    return neural;
  } catch {
    return null;
  }
}

/** Sends it the mic's sound, and its answers to the tempo worker. */
function connectNeural(
  neural: Worker,
  worklet: AudioWorkletNode,
  tempo: Worker,
  onBeatMark: (mark: BeatMark) => void,
) {
  const root = document.documentElement;
  neural.onmessage = (event: MessageEvent<NeuralWorkerOut>) => {
    const message = event.data;
    if (message.type !== "tempo") {
      root.dataset.neural = message.type;
      return;
    }
    const { tempo: answer, ms, beat } = message;
    if (beat && answer && answer.confidence >= TEMPO_TUNING.neuralConfidence) onBeatMark(beat);
    root.dataset.neural = answer
      ? `${answer.bpm.toFixed(1)} ${answer.confidence.toFixed(2)} ${Math.round(ms)}ms`
      : `none ${Math.round(ms)}ms`;
    tempo.postMessage({ type: "neural", answer } satisfies TempoWorkerIn);
  };
  const audio = new MessageChannel();
  const listen: NeuralWorkerIn = {
    type: "listen",
    sampleRate: worklet.context.sampleRate,
    audioPort: audio.port2,
  };
  neural.postMessage(listen, [audio.port2]);
  worklet.port.postMessage({ audioPort: audio.port1 }, [audio.port1]);
}

/**
 * Runs the tracker in a Web Worker fed straight from the audio worklet. If a
 * worker cannot start, falls back to analysing on the page.
 */
function createTempoAnalysis(
  worklet: AudioWorkletNode,
  neural: Worker | null,
  fps: number,
  range: TempoRange | null,
  onReading: (reading: TempoReading) => void,
  onBeatMark: (mark: BeatMark) => void,
): TempoAnalysis {
  try {
    const worker = new Worker(new URL("./tempo-worker.ts", import.meta.url), {
      type: "module",
    });
    const channel = new MessageChannel();
    let locked = false;
    worker.onmessage = (event: MessageEvent<TempoWorkerOut>) => {
      const { reading } = event.data;
      if (reading.locked !== locked) {
        locked = reading.locked;
        neural?.postMessage({ type: "locked", locked } satisfies NeuralWorkerIn);
      }
      onReading(reading);
    };
    const init: TempoWorkerIn = { type: "init", fps, range, port: channel.port2 };
    worker.postMessage(init, [channel.port2]);
    worklet.port.postMessage({ port: channel.port1 }, [channel.port1]);
    if (neural) connectNeural(neural, worklet, worker, onBeatMark);
    return {
      setRange: (next) => worker.postMessage({ type: "range", range: next }),
      reset: () => {
        worker.postMessage({ type: "reset" });
        neural?.postMessage({ type: "reset" } satisfies NeuralWorkerIn);
      },
      hint: (bpm) => worker.postMessage({ type: "hint", bpm }),
      stop: () => {
        worker.terminate();
        neural?.terminate();
      },
    };
  } catch {
    neural?.terminate();
    const tracker = new LiveTempoTracker(fps);
    tracker.setRange(range);
    worklet.port.onmessage = (event: MessageEvent<number[][]>) => {
      for (const [flux, rms, ...bands] of event.data) tracker.push(flux, rms, bands);
    };
    const report = () => onReading(tracker.analyze());
    const timer = window.setInterval(report, ANALYSIS_MS);
    return {
      setRange: (next) => {
        tracker.setRange(next);
        report();
      },
      reset: () => {
        tracker.reset();
        report();
      },
      hint: (bpm) => {
        tracker.setHint(bpm);
        report();
      },
      stop: () => window.clearInterval(timer),
    };
  }
}

const RANGE_KEY = "tapbpm.range";

function readRange() {
  try {
    const index = Number(window.localStorage.getItem(RANGE_KEY));
    return Number.isInteger(index) && index >= 0 && index < TEMPO_RANGES.length
      ? index
      : 0;
  } catch {
    return 0;
  }
}

function writeRange(index: number) {
  try {
    window.localStorage.setItem(RANGE_KEY, String(index));
  } catch {
    // Storage blocked: the range still applies for this visit.
  }
}

/**
 * Listens through the microphone, estimates the tempo of whatever is playing,
 * and draws the spectrum directly (no React renders per frame). `onBeat` is
 * called as each beat lands, while the app is sure where the beats are.
 */
export function useLiveTempo(onBeat: () => void) {
  const onBeatRef = useRef(onBeat);
  useEffect(() => {
    onBeatRef.current = onBeat;
  }, [onBeat]);
  const canvasRef = useRef<SpectrumCanvas | null>(null);
  const [status, setStatus] = useState<ListenStatus>("off");
  const [reading, setReading] = useState<TempoReading | null>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [search, setSearch] = useState<Search>("listening");
  const sessionRef = useRef<Session | null>(null);
  const generationRef = useRef(0);
  const startRef = useRef<(() => Promise<void>) | null>(null);
  const readingRef = useRef<TempoReading | null>(null);
  // Index into TEMPO_RANGES, remembered between visits like a mixer setting.
  const [rangeIndex, setRangeIndex] = useState(0);
  const rangeIndexRef = useRef(0);

  const attachSpectrum = useCallback((node: HTMLCanvasElement | null) => {
    if (!node) return;
    const canvas = new SpectrumCanvas(node);
    canvasRef.current = canvas;
    return () => {
      canvas.destroy();
      canvasRef.current = null;
    };
  }, []);

  const teardown = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session) return;
    cancelAnimationFrame(session.raf);
    window.clearInterval(session.timer);
    session.analysis.stop();
    session.mic.stop();
    session.stream.getTracks().forEach((track) => track.stop());
    void session.context.close().catch(() => undefined);
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    teardown();
    writePreference(false);
    readingRef.current = null;
    setReading(null);
    setNeedsGesture(false);
    setStatus("off");
  }, [teardown]);

  const start = useCallback(async () => {
    const generation = ++generationRef.current;
    teardown();

    const mediaDevices = navigator.mediaDevices;
    if (
      !window.isSecureContext ||
      !mediaDevices?.getUserMedia ||
      typeof AudioWorkletNode === "undefined"
    ) {
      setStatus("unsupported");
      return;
    }

    setStatus("starting");
    const neural = loadNeural();
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // Ask the device for its smallest buffer.
          latency: { ideal: 0 },
        } as MediaTrackConstraints,
      });
    } catch (error) {
      neural?.terminate();
      if (generation !== generationRef.current) return;
      const name = (error as DOMException | undefined)?.name;
      writePreference(false);
      setStatus(
        name === "NotAllowedError" || name === "SecurityError"
          ? "blocked"
          : "error",
      );
      return;
    }

    let context: AudioContext | null = null;
    const abandon = () => {
      neural?.terminate();
      stream.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => undefined);
    };
    if (generation !== generationRef.current) {
      abandon();
      return;
    }

    let source: MediaStreamAudioSourceNode;
    try {
      context = new AudioContext({ latencyHint: "interactive" });
      try {
        source = context.createMediaStreamSource(stream);
      } catch {
        // Firefox wants the context to run at the mic's own rate.
        const { sampleRate } = stream.getAudioTracks()[0].getSettings();
        await context.close();
        context = new AudioContext({ latencyHint: "interactive", sampleRate });
        source = context.createMediaStreamSource(stream);
      }
      const url = URL.createObjectURL(
        new Blob([buildOnsetWorkletSource()], {
          type: "application/javascript",
        }),
      );
      try {
        await context.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      abandon();
      if (generation === generationRef.current) setStatus("error");
      return;
    }

    if (generation !== generationRef.current) {
      abandon();
      return;
    }

    const hop = onsetHop(context.sampleRate);
    const worklet = new AudioWorkletNode(context, "onset-flux", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      // Mixes both sides of a stereo input, so neither is missed.
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { hop },
    });
    const sink = context.createGain();
    sink.gain.value = 0;
    const mic = new MicSamples(source);
    source.connect(worklet);
    worklet.connect(sink);
    sink.connect(context.destination);

    const session: Session = {
      context,
      stream,
      mic,
      analysis: null as unknown as TempoAnalysis,
      raf: 0,
      timer: 0,
    };
    sessionRef.current = session;

    const beats = new BeatClock();
    // Beats are timed on the audio clock, which stops when the sound does and
    // does not care how busy the phone is. It moves in steps, so it is read
    // often and the steps are taken out.
    const reads: number[] = [];
    const audioNow = (now: number) => {
      reads.push(now - session.context.currentTime * 1000);
      if (reads.length > CLOCK_READS) reads.shift();
      return now - Math.min(...reads);
    };
    const delay = stream.getAudioTracks()[0].getSettings() as { latency?: number };
    const micDelay =
      delay.latency && delay.latency < MAX_MIC_DELAY_S ? delay.latency * 1000 : 0;
    let searchingSince: number | null = null;
    // The first beats are often heard just before the number locks.
    let latest: { mark: BeatMark; at: number } | null = null;
    const markBeats = () => {
      const now = readingRef.current;
      if (!latest || !now?.locked || now.exactBpm === null) return;
      if (performance.now() - latest.at > EARLY_MARK_MS) return;
      beats.set(latest.mark, now.exactBpm, audioNow(performance.now()));
      latest = null;
    };

    const onReading = (next: TempoReading) => {
      if (sessionRef.current !== session) return;
      if (!next.locked) beats.stop();
      if (!next.hasSignal || next.bpm !== null) searchingSince = null;
      else searchingSince ??= performance.now();
      const searched = searchingSince === null ? 0 : performance.now() - searchingSince;
      setSearch(
        searched < ANALYZING_MS ? "listening" : searched < UNCLEAR_MS ? "analyzing" : "unclear",
      );
      const previous = readingRef.current;
      readingRef.current = next;
      markBeats();
      if (
        !previous ||
        previous.bpm !== next.bpm ||
        previous.locked !== next.locked ||
        previous.hasSignal !== next.hasSignal
      ) {
        setReading(next);
      }
    };
    session.analysis = createTempoAnalysis(
      worklet,
      neural,
      context.sampleRate / hop,
      TEMPO_RANGES[rangeIndexRef.current].range,
      onReading,
      (mark) => {
        latest = { mark: { ...mark, at: mark.at - micDelay }, at: performance.now() };
        markBeats();
      },
    );

    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let spectrum: FastSpectrum | null = null;
    let meter: SpectrumMeter | null = null;
    let rate = 0;
    let drawnAt = performance.now();
    const drawSpectrum = (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas || (calm.matches && now - drawnAt < CALM_FRAME_MS)) return;
      mic.update(now);
      if (!spectrum || !meter || rate !== mic.sampleRate || meter.count !== canvas.bars) {
        rate = mic.sampleRate;
        spectrum = new FastSpectrum(rate);
        meter = new SpectrumMeter(canvas.bars, rate);
      }
      meter.update(spectrum.analyse(mic.samples), now - drawnAt);
      canvas.draw(meter);
      drawnAt = now;
    };

    const frame = () => {
      session.raf = requestAnimationFrame(frame);
      const now = performance.now();
      drawSpectrum(now);
      if (beats.tick(audioNow(now) + FRAME_LEAD_MS)) onBeatRef.current();
    };
    session.raf = requestAnimationFrame(frame);

    // Unplugged, or taken by a call: open whichever mic is there now.
    // In the background that would fail, so it waits for the return.
    stream.getAudioTracks()[0].onended = () => {
      if (sessionRef.current === session && document.visibilityState === "visible") {
        void startRef.current?.();
      }
    };
    let pausedAt = context.state === "running" ? null : performance.now();
    context.onstatechange = () => {
      if (sessionRef.current !== session) return;
      const running = session.context.state === "running";
      if (running && pausedAt !== null && performance.now() - pausedAt > PAUSE_MS) {
        session.analysis.reset();
      }
      if (running) pausedAt = null;
      else {
        pausedAt ??= performance.now();
        beats.stop();
        reads.length = 0;
      }
      setNeedsGesture(!running && document.visibilityState === "visible");
    };

    writePreference(true);
    setNeedsGesture(context.state !== "running");
    setReading(null);
    setSearch("listening");
    readingRef.current = null;
    setStatus("listening");
  }, [teardown]);

  useEffect(() => {
    startRef.current = start;
  }, [start]);

  /**
   * Carries on after the phone was locked, a call, or a visit to another app.
   * iPhones take the mic from an installed app in the background, and can say
   * it is running when no sound comes. So look, and open it again if needed.
   */
  const reviveTimerRef = useRef(0);
  const revive = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const { context, mic } = session;
    const track = session.stream.getAudioTracks()[0];
    if (track.readyState === "ended") {
      void startRef.current?.();
      return;
    }
    const showState = () => {
      if (sessionRef.current === session) setNeedsGesture(context.state !== "running");
    };
    // It can also wait forever, so nothing depends on it.
    context.resume().then(showState, showState);
    const from = context.currentTime;
    window.clearTimeout(reviveTimerRef.current);
    reviveTimerRef.current = window.setTimeout(() => {
      if (sessionRef.current !== session || document.visibilityState !== "visible") return;
      showState();
      if (context.state !== "running") return;
      const dead =
        track.readyState === "ended" ||
        track.muted ||
        context.currentTime === from ||
        mic.samples.every((sample) => sample === 0);
      if (dead) void startRef.current?.();
    }, REVIVE_MS);
  }, []);

  const resume = useCallback(() => {
    const context = sessionRef.current?.context;
    if (context && context.state !== "running") revive();
  }, [revive]);

  const resetReading = useCallback(() => {
    sessionRef.current?.analysis.reset();
    readingRef.current = null;
    setReading(null);
  }, []);

  // Taps while listening: once they agree on a tempo it becomes a hint.
  const [hintTempo] = useState(() => new TapTempo());
  const tapHint = useCallback(
    (time: number) => {
      const { bpm, error, taps, result } = hintTempo.tap(time);
      if (bpm === null || taps < HINT_TAPS || result === "ignored") return;
      // Uneven taps would steer the reading wrong, so they are not sent.
      if (error > bpm * HINT_MAX_ERROR) return;
      sessionRef.current?.analysis.hint(bpm);
    },
    [hintTempo],
  );

  const cycleRange = useCallback(() => {
    const index = (rangeIndexRef.current + 1) % TEMPO_RANGES.length;
    rangeIndexRef.current = index;
    setRangeIndex(index);
    writeRange(index);
    const session = sessionRef.current;
    if (!session) return;
    session.analysis.setRange(TEMPO_RANGES[index].range);
  }, []);

  const toggle = useCallback(() => {
    if (sessionRef.current || status === "starting") stop();
    else void start();
  }, [start, status, stop]);

  // Pick up where the last visit left off, and pause with the screen.
  useEffect(() => {
    const autoStart = window.setTimeout(() => {
      const savedRange = readRange();
      rangeIndexRef.current = savedRange;
      setRangeIndex(savedRange);
      if (readPreference()) void start();
    }, 0);

    const onVisibility = () => {
      const context = sessionRef.current?.context;
      if (!context) return;
      if (document.visibilityState === "hidden") {
        window.clearTimeout(reviveTimerRef.current);
        void context.suspend().catch(() => undefined);
      } else {
        revive();
      }
    };
    // iPhones also have "interrupted", so anything but running counts.
    const onGesture = () => resume();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onGesture, true);
    window.addEventListener("keydown", onGesture, true);
    return () => {
      window.clearTimeout(autoStart);
      window.clearTimeout(reviveTimerRef.current);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onGesture, true);
      window.removeEventListener("keydown", onGesture, true);
      generationRef.current += 1;
      teardown();
    };
    // Mount only: start and teardown are stable for the session's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    status,
    reading,
    needsGesture,
    search,
    listening: status === "listening" || status === "starting",
    attachSpectrum,
    toggle,
    stop,
    resume,
    resetReading,
    tapHint,
    rangeLabel: TEMPO_RANGES[rangeIndex].label,
    cycleRange,
  };
}
