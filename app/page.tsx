"use client";

import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BeatStrip, type BeatStripHandle } from "./beat-strip";
import { ColorIcon, MicIcon, MicOffIcon, ResetIcon, StopIcon } from "./icons";
import { Info } from "./info";
import { InstallApp } from "./install-app";
import { readerState } from "./reader-state";
import { changed, enter, hit, lockPulse, ripple } from "./tap-motion";
import { EMPTY_TAP_READING, TapTempo } from "./tap-tempo";
import { SPECTRUM_MARKS, spectrumPosition } from "./spectrum";
import { WaterCanvas } from "./water-canvas";
import { useLiveTempo } from "./use-live-tempo";
import { useWakeLock } from "./use-wake-lock";

/** Ripples that can be on screen at once. */
const RIPPLE_COUNT = 4;
/** Vibration, in ms, where the phone can. */
const TAP_BUZZ = 6;
const LOCK_BUZZ = 18;

type ScreenState = "start" | "first" | "live" | "result";
type ColorWindow = Window & {
  /** Set by public/color.js. */
  nextColor?: () => void;
};
type Point = { x: number; y: number };
/** A short buzz under the finger. Does nothing where there is no motor. */
function buzz(ms: number) {
  navigator.vibrate?.(ms);
}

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
  const stageRef = useRef<HTMLDivElement>(null);
  const recordRef = useRef<HTMLDivElement>(null);
  const waveRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const nextWaveRef = useRef(0);
  const spindleRef = useRef<HTMLSpanElement>(null);
  const waterCanvasRef = useRef<HTMLCanvasElement>(null);
  const waterRef = useRef<WaterCanvas | null>(null);
  const bpmRef = useRef<HTMLDivElement>(null);
  const numberRef = useRef<HTMLSpanElement>(null);
  const stripRef = useRef<BeatStripHandle>(null);
  const spectrumRef = useRef<HTMLDivElement>(null);
  const previousScreenRef = useRef<ScreenState>("start");

  const isTapLocked = tapReading.locked;
  const tapScreenState: ScreenState =
    tapReading.taps === 0
      ? "start"
      : tapReading.bpm === null
        ? "first"
        : isTapLocked
          ? "result"
          : "live";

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

  const onBeat = useCallback(() => {
    // Eight moving lamps are motion too.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    stripRef.current?.step();
  }, []);
  const { attachSpectrum, ...live } = useLiveTempo(onBeat);
  useWakeLock();
  // Tap mode stays fully usable until the mic is actually live, since a
  // permission prompt can sit unanswered.
  const listening = live.status === "listening";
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

  const shown = listening ? (liveReading?.bpm ?? null) : tapReading.bpm;
  const precise = !listening && tapReading.precise;
  const [whole, decimal] =
    shown === null ? ["BPM"] : precise ? shown.toFixed(1).split(".") : [String(Math.round(shown))];

  const now = readerState(live, tapReading);
  // Until the number can be trusted it is grey, and the label says why.
  const isGuess = shown === null ? now.key !== "idle" : !isLocked && now.key !== "stabilizing";

  const registerTap = useCallback(
    (time: number, from?: Point) => {
      const reading = tapTempo.tap(time);
      playTap(from);
      setTapReading(reading);
      if (reading.result === "ignored") return;
      if (reading.taps === 1) stripRef.current?.clear();
      stripRef.current?.step();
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
      if (event.pointerType === "touch") buzz(TAP_BUZZ);
      if (listening) {
        // The song keeps time now. Steady taps help it settle faster.
        tapLive(eventTime(event.nativeEvent), from);
        return;
      }
      registerTap(eventTime(event.nativeEvent), from);
    },
    [listening, tapLive, registerTap],
  );

  const resetTaps = useCallback(() => {
    tapTempo.reset();
    setTapReading(EMPTY_TAP_READING);
    stripRef.current?.clear();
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

  const nextColor = useCallback(() => {
    (window as ColorWindow).nextColor?.();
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
    observer.observe(root, { attributeFilter: ["data-color"] });
    return () => {
      observer.disconnect();
      meta.remove();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || document.querySelector("dialog[open]")) return;
      const target = event.target as HTMLElement | null;
      const isInteractive = target?.closest(
        "button, a, input, textarea, select, [contenteditable='true']",
      );
      if (event.code === "Space") {
        if (isInteractive) return;
        event.preventDefault();
        if (listening) {
          tapLive(eventTime(event));
        } else {
          registerTap(eventTime(event));
        }
      }
      if (event.code === "Escape") reset();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [listening, registerTap, reset, tapLive]);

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

    if (screenState === "result") {
      if (recordRef.current) lockPulse(recordRef.current);
      sendRipple(undefined, "lock");
      buzz(LOCK_BUZZ);
    }
  }, [screenState, sendRipple]);

  // The mic screen and the record take turns.
  const wasListeningRef = useRef(false);
  useLayoutEffect(() => {
    if (wasListeningRef.current === listening) return;
    wasListeningRef.current = listening;
    stripRef.current?.clear();
    const arrived = listening ? spectrumRef.current : recordRef.current;
    if (arrived) enter(arrived);
  }, [listening]);

  // No lock, no beat to show.
  useLayoutEffect(() => {
    if (listening && !isLiveLocked) stripRef.current?.clear();
  }, [listening, isLiveLocked]);

  // A locked number that moves by itself gets one soft blink.
  const lockedNumber = listening && isLocked ? whole : null;
  const lastLockedRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const last = lastLockedRef.current;
    lastLockedRef.current = lockedNumber;
    if (last && lockedNumber && last !== lockedNumber && numberRef.current) {
      changed(numberRef.current);
    }
  }, [lockedNumber]);

  // After the movement above has started, so the water follows it.
  useLayoutEffect(() => {
    waterRef.current?.wake();
  }, [tapReading, screenState]);

  const micOn = live.listening;
  const micFailed = now.tone === "problem";
  const micLabel = live.status === "starting" ? "Cancel" : micOn ? "Stop" : micFailed ? "Try again" : "Listen";
  const hold = (event: ReactPointerEvent) => event.stopPropagation();

  return (
    <main id="main" className="reader">
      <div
        ref={stageRef}
        className={`tap-stage screen-${screenState} ${listening ? "is-listening" : ""}`}
        data-testid="tap-stage"
        data-state={now.key}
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

        <header className="rail rail-top">
          <h1 className="reader-title">Tap Sabbath</h1>
          <div>
            <InstallApp quiet={now.key === "idle"} />
          </div>
          <Info />
          <button
            className="btn btn-outline-primary btn-icon"
            type="button"
            aria-label="Change color"
            onPointerDown={hold}
            onClick={nextColor}
          >
            <ColorIcon />
          </button>
        </header>

        <div className="face">
          <div ref={recordRef} className={`record record-${now.key}`} aria-hidden="true">
            <span ref={spindleRef} className="spindle" />
          </div>

          <div className="readout">
            <div ref={bpmRef} className={`bpm ${isGuess ? "is-guess" : ""} ${shown === null ? "is-word" : ""}`}>
              <span ref={numberRef} className={`bpm-value ${decimal ? "has-decimal" : ""}`}>
                <span className="bpm-whole" data-text={whole}>
                  {whole}
                </span>
                {decimal && <span className="bpm-decimal">.{decimal}</span>}
              </span>
            </div>
            <BeatStrip ref={stripRef} />
            <p className={`state-label tone-${now.tone}`}>
              {micFailed ? <MicOffIcon /> : <span className="lamp" aria-hidden="true" />}
              {now.label}
            </p>
            <p className="state-hint">{now.hint}</p>
          </div>

          {listening && (
            <div ref={spectrumRef} className="spectrum" aria-hidden="true">
              <div className="spectrum-screen">
                <canvas ref={attachSpectrum} className="spectrum-canvas" />
              </div>
              <div className="spectrum-marks">
                {SPECTRUM_MARKS.map(({ hz, label }) => (
                  <span key={hz} style={{ left: `${spectrumPosition(hz) * 100}%` }}>
                    {label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Three fixed places, so the middle button never moves. */}
        <div className="rail rail-bottom">
          <div>
            {listening && (
              <button
                className="btn btn-outline-primary range-button"
                type="button"
                aria-label={`Tempo range ${live.rangeLabel === "AUTO" ? "automatic" : `${live.rangeLabel} BPM`}. Press to change.`}
                onPointerDown={hold}
                onClick={live.cycleRange}
              >
                {live.rangeLabel}
              </button>
            )}
          </div>
          <button
            className={`btn mic-button ${micOn ? "btn-outline-primary" : "btn-primary"}`}
            type="button"
            aria-label={micOn ? `${micLabel} listening through the microphone` : `${micLabel}: find the BPM through the microphone`}
            onPointerDown={hold}
            onClick={handleMicToggle}
          >
            {micOn ? <StopIcon /> : <MicIcon />}
            {micLabel}
          </button>
          <div>
            {(shown !== null || tapReading.taps > 0) && (
              <button
                className="btn btn-outline-primary btn-icon"
                type="button"
                aria-label="Reset BPM reading"
                onPointerDown={hold}
                onClick={reset}
              >
                <ResetIcon />
              </button>
            )}
          </div>
        </div>

        {/* Read aloud: each new state, and the number once it can be trusted. */}
        <p className="sr-only" aria-live="polite">
          {isLocked && shown !== null ? `${Math.round(shown)} BPM, locked` : `${now.label}. ${now.hint}`}
        </p>
      </div>
    </main>
  );
}

