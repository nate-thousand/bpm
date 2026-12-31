"use client";

import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MicIcon, MoonIcon, ResetIcon, SunIcon } from "./icons";
import { enter, hit, lockPulse, ripple } from "./tap-motion";
import { EMPTY_TAP_READING, TapTempo } from "./tap-tempo";
import { SPECTRUM_MARKS, spectrumPosition } from "./spectrum";
import { WaterCanvas } from "./water-canvas";
import { useLiveTempo } from "./use-live-tempo";

const DOT_COUNT = 8;
/** Ripples that can be on screen at once. */
const RIPPLE_COUNT = 4;
/** Taps before a reading is more than a first guess. */
const SETTLING_TAPS = 5;

type ReadingState = "ready" | "measuring" | "stabilizing" | "locked";
type ScreenState = "start" | "first" | "live" | "result";
type ModeWindow = Window & {
  /** Set by the design system's mode.js. */
  designMode?: { set: (mode: "light" | "dark") => void };
};
type Point = { x: number; y: number };
type WakeLockSentinel = {
  release: () => Promise<void>;
  addEventListener: (
    type: "release",
    listener: () => void,
  ) => void;
};

/**
 * When the finger landed or the key went down, not when React got to it.
 * Falls back to now if a browser reports the event time on another clock.
 */
function eventTime(event: Event) {
  const now = performance.now();
  const age = now - event.timeStamp;
  return age >= 0 && age < 1000 ? event.timeStamp : now;
}

export default function Home() {
  const [tapTempo] = useState(() => new TapTempo());
  const [tapReading, setTapReading] = useState(EMPTY_TAP_READING);
  const [pulse, setPulse] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const recordRef = useRef<HTMLDivElement>(null);
  const waveRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const nextWaveRef = useRef(0);
  const spindleRef = useRef<HTMLSpanElement>(null);
  const waterCanvasRef = useRef<HTMLCanvasElement>(null);
  const waterRef = useRef<WaterCanvas | null>(null);
  const bpmRef = useRef<HTMLDivElement>(null);
  const timingRef = useRef<HTMLElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const previousScreenRef = useRef<ScreenState>("start");
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const isTapLocked = tapReading.locked;
  const readingState: ReadingState =
    tapReading.taps === 0
      ? "ready"
      : isTapLocked
        ? "locked"
        : tapReading.taps < SETTLING_TAPS
          ? "measuring"
          : "stabilizing";

  const tapScreenState: ScreenState =
    tapReading.taps === 0
      ? "start"
      : tapReading.bpm === null
        ? "first"
        : isTapLocked
          ? "result"
          : "live";

  const tapDisplayText =
    tapReading.bpm === null
      ? "BPM"
      : tapReading.precise
        ? tapReading.bpm.toFixed(1)
        : String(Math.round(tapReading.bpm));

  const tapStatusMeta = {
    ready: "TAP",
    measuring: tapReading.bpm === null ? "KEEP TAPPING" : "MEASURING",
    stabilizing: "STABILIZING",
    locked: "BPM LOCKED",
  }[readingState];

  const sendRipple = useCallback((from?: Point, strength?: "tap" | "lock") => {
    const wave = waveRefs.current[nextWaveRef.current % RIPPLE_COUNT];
    const stage = stageRef.current;
    if (!wave || !stage) return;
    nextWaveRef.current += 1;
    // With no finger to start from, it starts at the record, or at the number
    // in mic mode, where the record is hidden.
    const record = recordRef.current;
    const center = (record?.offsetParent ? record : bpmRef.current) ?? stage;
    const bounds = stage.getBoundingClientRect();
    const box = center.getBoundingClientRect();
    const { x, y } = from ?? {
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
    };
    const water = waterRef.current;
    if (water?.running) {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      water.ripple(x - bounds.left, y - bounds.top, strength === "lock" ? 1 : 0.8);
      return;
    }
    ripple(wave, x - bounds.left, y - bounds.top, strength);
  }, []);

  const playTap = useCallback(
    (from?: Point) => {
      if (recordRef.current) hit(recordRef.current);
      sendRipple(from);
    },
    [sendRipple],
  );

  const { attachSpectrum, ...live } = useLiveTempo();
  // Tap mode stays fully usable until the mic is actually live, since a
  // permission prompt can sit unanswered.
  const listening = live.status === "listening";
  const micLive = listening;
  const liveReading = live.reading;
  const isLiveLocked = listening && Boolean(liveReading?.locked);
  const isLocked = listening ? isLiveLocked : isTapLocked;

  const screenState: ScreenState = listening
    ? isLiveLocked
      ? "result"
      : liveReading?.bpm != null
        ? "live"
        : "first"
    : tapScreenState;

  const displayText = listening
    ? liveReading?.bpm != null
      ? String(liveReading.bpm)
      : "BPM"
    : tapDisplayText;

  // A number that cannot be trusted right now is grey.
  const isGuess = listening
    ? liveReading?.bpm != null && !isLiveLocked
    : readingState === "measuring";

  const micNotice =
    live.status === "starting"
      ? "OPENING MIC"
      : live.status === "blocked"
        ? "MIC BLOCKED"
        : live.status === "unsupported"
          ? "MIC NEEDS HTTPS"
          : live.status === "error"
            ? "MIC UNAVAILABLE"
            : null;

  const statusMeta = listening
    ? live.needsGesture
      ? "TAP TO LISTEN"
      : liveReading && !liveReading.hasSignal
        ? "NO SIGNAL"
        : isLiveLocked
          ? "BPM LOCKED"
          : "LISTENING"
    : tapScreenState === "start" && micNotice
      ? micNotice
      : tapStatusMeta;

  const registerTap = useCallback(
    (time: number, from?: Point) => {
      const reading = tapTempo.tap(time);
      playTap(from);
      setTapReading(reading);
      if (reading.result !== "ignored") {
        setPulse((value) => (reading.taps === 1 ? 1 : value + 1));
      }
    },
    [playTap, tapTempo],
  );

  const { resume: resumeLive, tapHint } = live;
  const tapLive = useCallback(
    (time: number, from?: Point) => {
      resumeLive();
      tapHint(time);
      playTap(from);
    },
    [playTap, resumeLive, tapHint],
  );

  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const isPrimaryMouseButton =
        event.pointerType !== "mouse" || event.button === 0;

      if (!event.isPrimary || !isPrimaryMouseButton) return;

      event.preventDefault();
      const from = { x: event.clientX, y: event.clientY };
      if (micLive) {
        // The song keeps time now. Steady taps help it settle faster.
        tapLive(eventTime(event.nativeEvent), from);
        return;
      }
      if (
        event.pointerType === "touch" &&
        typeof navigator.vibrate === "function"
      ) {
        navigator.vibrate(6);
      }
      registerTap(eventTime(event.nativeEvent), from);
    },
    [micLive, tapLive, registerTap],
  );

  const resetTaps = useCallback(() => {
    tapTempo.reset();
    setTapReading(EMPTY_TAP_READING);
    setPulse(0);
  }, [tapTempo]);

  const { resetReading: resetLiveReading } = live;
  const reset = useCallback(() => {
    resetTaps();
    if (listening) resetLiveReading();
  }, [listening, resetLiveReading, resetTaps]);

  const { toggle: toggleListening } = live;
  const handleMicToggle = useCallback(() => {
    resetTaps();
    toggleListening();
  }, [resetTaps, toggleListening]);

  const toggleMode = useCallback(() => {
    const isLight = document.documentElement.dataset.bsTheme === "light";
    (window as ModeWindow).designMode?.set(isLight ? "dark" : "light");
  }, []);

  // Match the phone's browser bar to the page.
  useEffect(() => {
    const root = document.documentElement;
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    const sync = () => {
      meta.content = getComputedStyle(document.body).backgroundColor;
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributeFilter: ["data-bs-theme"] });
    return () => {
      observer.disconnect();
      meta.remove();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      const isInteractive = target?.closest(
        "button, a, input, textarea, select, [contenteditable='true']",
      );
      if (event.code === "Space") {
        if (isInteractive) return;
        event.preventDefault();
        if (micLive) {
          tapLive(eventTime(event));
        } else {
          registerTap(eventTime(event));
        }
      }
      if (event.code === "Escape") reset();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [micLive, registerTap, reset, tapLive]);

  useEffect(() => {
    let cancelled = false;

    const releaseWakeLock = async () => {
      const current = wakeLockRef.current;
      wakeLockRef.current = null;
      if (!current) return;
      try {
        await current.release();
      } catch {
        // Unsupported or already released.
      }
    };

    const requestWakeLock = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      const wakeLockApi = (
        navigator as Navigator & {
          wakeLock?: {
            request: (type: "screen") => Promise<WakeLockSentinel>;
          };
        }
      ).wakeLock;
      if (!wakeLockApi?.request) return;

      try {
        const sentinel = await wakeLockApi.request("screen");
        if (cancelled || document.visibilityState !== "visible") {
          await sentinel.release().catch(() => undefined);
          return;
        }
        wakeLockRef.current = sentinel;
        sentinel.addEventListener("release", () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
        });
      } catch {
        // Permission denied or unsupported in this context.
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void requestWakeLock();
      } else {
        void releaseWakeLock();
      }
    };

    void requestWakeLock();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      void releaseWakeLock();
    };
  }, []);

  const activeDot = pulse ? pulse % DOT_COUNT : -1;
  const nextDot = pulse ? (activeDot + 1) % DOT_COUNT : 0;
  const trailLength = Math.min(4, pulse);

  useLayoutEffect(() => {
    const canvas = waterCanvasRef.current;
    const record = recordRef.current;
    const spindle = spindleRef.current;
    if (!canvas || !record || !spindle) return;
    const water = WaterCanvas.start(canvas, record, spindle);
    waterRef.current = water;
    return () => {
      water?.destroy();
      waterRef.current = null;
    };
  }, []);

  // The number itself never moves, so it can always be read.
  useLayoutEffect(() => {
    const previousScreen = previousScreenRef.current;
    previousScreenRef.current = screenState;
    if (previousScreen === screenState) return;

    if (screenState === "start") {
      for (const part of [recordRef.current, bpmRef.current]) {
        if (part) enter(part);
      }
    }
    if (screenState === "first" && timingRef.current) enter(timingRef.current);
    if (screenState === "result") {
      if (recordRef.current) lockPulse(recordRef.current);
      sendRipple(undefined, "lock");
      if (resetRef.current) enter(resetRef.current);
    }
  }, [screenState, sendRipple]);

  // After the movement above has started, so the water follows it.
  useLayoutEffect(() => {
    waterRef.current?.wake();
  }, [tapReading, screenState]);

  return (
    <main id="main" className={`reader ${listening ? "is-listening" : ""}`}>
        <div
          ref={stageRef}
          className={`tap-stage screen-${screenState}`}
          data-testid="tap-stage"
          role="group"
          tabIndex={0}
          aria-label="Tap tempo input. Tap anywhere on this surface or press the Space bar."
          onPointerDown={handleStagePointerDown}
          onContextMenu={(event) => event.preventDefault()}
        >
          {Array.from({ length: RIPPLE_COUNT }, (_, index) => (
            <span
              ref={(node) => {
                waveRefs.current[index] = node;
              }}
              key={index}
              className="wave"
              aria-hidden="true"
            />
          ))}
          <canvas ref={waterCanvasRef} className="water" aria-hidden="true" hidden />
          <h1 className="reader-title">BPM Reader</h1>
          <div className="reading" aria-live="polite">
            <span className={`state sr-only state-${readingState}`}>
              {readingState}
            </span>
            <div ref={recordRef} className={`record record-${readingState}`}>
              <span ref={spindleRef} className="spindle" aria-hidden="true" />
            </div>
            <div ref={bpmRef} className={`bpm bpm-${screenState}`}>
              <span
                className={`bpm-value ${isGuess ? "is-guess" : ""}`}
              >
                {displayText}
              </span>
              <span
                className={`bpm-meta bpm-meta-${screenState}`}
              >
                {statusMeta}
              </span>
            </div>
          </div>

          {!listening &&
            (screenState === "first" || screenState === "live") && (
            <section
              ref={timingRef}
              className="timing"
              aria-label="Tap timing sequence"
            >
              <div
                className="timing-line"
                aria-hidden="true"
              >
                {Array.from({ length: DOT_COUNT }, (_, index) => {
                  const trailDistance = pulse
                    ? (activeDot - index + DOT_COUNT) % DOT_COUNT
                    : 0;
                  const trailClass =
                    trailDistance > 0 && trailDistance <= trailLength
                      ? `is-trail trail-${trailDistance}`
                      : "";

                  return (
                    <span
                      key={index}
                      className={`timing-dot ${index === activeDot ? "is-tap" : ""} ${
                        index === nextDot ? "is-next" : ""
                      } ${trailClass}`}
                    />
                  );
                })}
              </div>
            </section>
          )}

          <div
            className="controls"
          >
            <button
              className="btn btn-outline-primary btn-icon"
              type="button"
              aria-label="Switch between dark and light"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={toggleMode}
            >
              <SunIcon className="icon-light" />
              <MoonIcon className="icon-dark" />
            </button>
            <button
              className={`btn btn-icon ${live.listening ? "btn-primary" : "btn-outline-primary"}`}
              type="button"
              aria-pressed={live.listening}
              aria-label={
                listening
                  ? "Stop listening through the microphone"
                  : "Listen through the microphone for live BPM"
              }
              onPointerDown={(event) => event.stopPropagation()}
              onClick={handleMicToggle}
            >
              <MicIcon />
            </button>
            {listening && (
              <button
                className="btn btn-outline-primary range-button"
                type="button"
                aria-label={`Tempo range ${live.rangeLabel === "AUTO" ? "automatic" : `${live.rangeLabel} BPM`}. Tap to change.`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={live.cycleRange}
              >
                {live.rangeLabel}
              </button>
            )}
            {isLocked && (
              <button
                ref={resetRef}
                className="btn btn-outline-primary btn-icon"
                type="button"
                aria-label="Reset BPM reading"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={reset}
              >
                <ResetIcon />
              </button>
            )}
          </div>
        </div>
      {listening && (
        <div className="spectrum" aria-hidden="true">
          <canvas ref={attachSpectrum} className="spectrum-canvas" />
          <div className="spectrum-marks">
            {SPECTRUM_MARKS.map(({ hz, label }) => (
              <span key={hz} style={{ left: `${spectrumPosition(hz) * 100}%` }}>
                {label}
              </span>
            ))}
          </div>
        </div>
      )}
    </main>
  );
}

