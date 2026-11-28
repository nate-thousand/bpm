"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildOnsetWorkletSource,
  dueBeat,
  LiveTempoTracker,
  nextOctaveShift,
  nudgeBeatAnchor,
  shiftReading,
  ONSET_HOP,
  type TempoReading,
} from "./tempo-engine";

export const EQ_BAR_COUNT = 24;
const EQ_MIN_HZ = 40;
const EQ_MAX_HZ = 14000;
const ANALYSIS_MS = 500;
const PREFERENCE_KEY = "tapbpm.listen";

export type ListenStatus =
  | "off"
  | "starting"
  | "listening"
  | "blocked"
  | "unsupported"
  | "error";

type Session = {
  context: AudioContext;
  stream: MediaStream;
  analyser: AnalyserNode;
  tracker: LiveTempoTracker;
  bins: Uint8Array<ArrayBuffer>;
  bands: Array<[number, number]>;
  levels: Float32Array;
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

function buildBands(sampleRate: number, binCount: number) {
  const hzPerBin = sampleRate / 2 / binCount;
  const bands: Array<[number, number]> = [];
  for (let i = 0; i < EQ_BAR_COUNT; i += 1) {
    const lowHz = EQ_MIN_HZ * (EQ_MAX_HZ / EQ_MIN_HZ) ** (i / EQ_BAR_COUNT);
    const highHz =
      EQ_MIN_HZ * (EQ_MAX_HZ / EQ_MIN_HZ) ** ((i + 1) / EQ_BAR_COUNT);
    const start = Math.max(1, Math.floor(lowHz / hzPerBin));
    const end = Math.max(start + 1, Math.ceil(highHz / hzPerBin));
    bands.push([start, Math.min(end, binCount)]);
  }
  return bands;
}

/**
 * Listens through the microphone, estimates the tempo of whatever is playing,
 * fires `onBeat` on the song's beats, and drives the EQ bars directly
 * (no React renders per frame).
 */
export function useLiveTempo({
  onBeat,
}: {
  onBeat: (periodMs: number) => void;
}) {
  const eqBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const [status, setStatus] = useState<ListenStatus>("off");
  const [reading, setReading] = useState<TempoReading | null>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  const sessionRef = useRef<Session | null>(null);
  const generationRef = useRef(0);
  const onBeatRef = useRef(onBeat);
  const readingRef = useRef<TempoReading | null>(null);
  const beatAnchorRef = useRef<number | null>(null);
  const lastFiredRef = useRef(0);
  // ½×/2× choice: the detected tempo is shown and pulsed at 2^shift.
  const [octaveShift, setOctaveShift] = useState(0);
  const octaveShiftRef = useRef(0);

  useEffect(() => {
    onBeatRef.current = onBeat;
  }, [onBeat]);

  const clearBars = useCallback(() => {
    for (const bar of eqBarRefs.current) {
      if (bar) bar.style.transform = "";
    }
  }, []);

  const eqBarRef = useCallback(
    (index: number) => (node: HTMLSpanElement | null) => {
      eqBarRefs.current[index] = node;
    },
    [],
  );

  const teardown = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session) return;
    cancelAnimationFrame(session.raf);
    window.clearInterval(session.timer);
    session.stream.getTracks().forEach((track) => track.stop());
    void session.context.close().catch(() => undefined);
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    teardown();
    writePreference(false);
    readingRef.current = null;
    beatAnchorRef.current = null;
    octaveShiftRef.current = 0;
    setOctaveShift(0);
    setReading(null);
    setNeedsGesture(false);
    setStatus("off");
    clearBars();
  }, [clearBars, teardown]);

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
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (error) {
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

    if (generation !== generationRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    let context: AudioContext;
    try {
      context = new AudioContext({ latencyHint: "interactive" });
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
      stream.getTracks().forEach((track) => track.stop());
      if (generation === generationRef.current) setStatus("error");
      return;
    }

    if (generation !== generationRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
      return;
    }

    const source = context.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(context, "onset-flux", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { hop: ONSET_HOP },
    });
    const sink = context.createGain();
    sink.gain.value = 0;
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.5;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -20;
    source.connect(worklet);
    source.connect(analyser);
    worklet.connect(sink);
    sink.connect(context.destination);

    const tracker = new LiveTempoTracker(context.sampleRate / ONSET_HOP);
    worklet.port.onmessage = (event: MessageEvent<number[]>) => {
      tracker.push(event.data[0], event.data[1], event.data.slice(2));
    };

    const session: Session = {
      context,
      stream,
      analyser,
      tracker,
      bins: new Uint8Array(analyser.frequencyBinCount),
      bands: buildBands(context.sampleRate, analyser.frequencyBinCount),
      levels: new Float32Array(EQ_BAR_COUNT),
      raf: 0,
      timer: 0,
    };
    sessionRef.current = session;
    beatAnchorRef.current = null;
    lastFiredRef.current = 0;

    session.timer = window.setInterval(() => {
      const next = tracker.analyze();
      const periodMs = tracker.periodMs;
      const now = performance.now();
      if (next.lastBeatAgoMs !== null && periodMs) {
        beatAnchorRef.current = nudgeBeatAnchor(
          beatAnchorRef.current,
          now - next.lastBeatAgoMs,
          periodMs,
        );
      } else if (!next.hasSignal) {
        beatAnchorRef.current = null;
      }

      const previous = readingRef.current;
      readingRef.current = next;
      if (
        !previous ||
        previous.bpm !== next.bpm ||
        previous.locked !== next.locked ||
        previous.hasSignal !== next.hasSignal
      ) {
        setReading(shiftReading(next, octaveShiftRef.current));
      }
    }, ANALYSIS_MS);

    const frame = () => {
      session.raf = requestAnimationFrame(frame);
      const now = performance.now();

      analyser.getByteFrequencyData(session.bins);
      const bars = eqBarRefs.current;
      for (let i = 0; i < EQ_BAR_COUNT; i += 1) {
        const [startBin, endBin] = session.bands[i];
        let peak = 0;
        for (let bin = startBin; bin < endBin; bin += 1) {
          if (session.bins[bin] > peak) peak = session.bins[bin];
        }
        const target = (peak / 255) ** 1.35;
        const level = session.levels[i];
        // Fast attack, slower release, like a hardware meter.
        session.levels[i] =
          target > level ? level + (target - level) * 0.6 : level * 0.88;
        const bar = bars[i];
        if (bar) {
          bar.style.transform = `scaleY(${(0.08 + session.levels[i] * 0.92).toFixed(3)})`;
        }
      }

      const current = readingRef.current;
      const detectedPeriod = tracker.periodMs;
      // Double time pulses twice per detected beat; half time every other.
      const periodMs = detectedPeriod
        ? detectedPeriod / 2 ** octaveShiftRef.current
        : null;
      const anchor = beatAnchorRef.current;
      if (
        current?.hasSignal &&
        current.bpm !== null &&
        current.confidence >= 0.08 &&
        periodMs &&
        anchor !== null
      ) {
        const beatTime = dueBeat(now, anchor, periodMs, lastFiredRef.current);
        if (beatTime !== null) {
          lastFiredRef.current = beatTime;
          // A late frame (tab just woke up) skips the beat instead of flashing off-grid.
          if (now - beatTime < 80) onBeatRef.current(periodMs);
        }
      }
    };
    session.raf = requestAnimationFrame(frame);

    writePreference(true);
    setNeedsGesture(context.state !== "running");
    setReading(null);
    readingRef.current = null;
    setStatus("listening");
  }, [teardown]);

  const resume = useCallback(() => {
    const context = sessionRef.current?.context;
    if (!context || context.state === "running") return;
    void context.resume().then(() => {
      setNeedsGesture(context.state !== "running");
    });
  }, []);

  const resetReading = useCallback(() => {
    sessionRef.current?.tracker.reset();
    readingRef.current = null;
    beatAnchorRef.current = null;
    setReading(null);
  }, []);

  const cycleOctave = useCallback(() => {
    const exact = readingRef.current?.exactBpm;
    if (exact == null) return;
    const shift = nextOctaveShift(exact, octaveShiftRef.current);
    octaveShiftRef.current = shift;
    setOctaveShift(shift);
    lastFiredRef.current = 0;
    if (readingRef.current) setReading(shiftReading(readingRef.current, shift));
  }, []);

  const toggle = useCallback(() => {
    if (sessionRef.current || status === "starting") stop();
    else void start();
  }, [start, status, stop]);

  // Pick up where the last visit left off, and pause with the screen.
  useEffect(() => {
    const autoStart = window.setTimeout(() => {
      if (readPreference()) void start();
    }, 0);

    const onVisibility = () => {
      const context = sessionRef.current?.context;
      if (!context) return;
      if (document.visibilityState === "hidden") {
        void context.suspend();
      } else {
        void context.resume().then(() => {
          setNeedsGesture(context.state !== "running");
        });
      }
    };
    const onGesture = () => {
      const context = sessionRef.current?.context;
      if (context && context.state === "suspended") {
        void context.resume().then(() => {
          setNeedsGesture(context.state !== "running");
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onGesture, true);
    window.addEventListener("keydown", onGesture, true);
    return () => {
      window.clearTimeout(autoStart);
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
    listening: status === "listening" || status === "starting",
    eqBarRef,
    toggle,
    stop,
    resume,
    resetReading,
    octaveShift,
    cycleOctave,
  };
}
