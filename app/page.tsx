"use client";

import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { gsap } from "gsap";
import {
  Ripple,
  type RippleHandle,
} from "@/components/canvasui/Ripple";
import { MicIcon, MoonIcon, ResetIcon, SunIcon } from "./icons";
import { EQ_BAR_COUNT, useLiveTempo } from "./use-live-tempo";

const DOT_COUNT = 8;
const TOUCH_FEEDBACK_COUNT = 3;

type ReadingState = "ready" | "measuring" | "stabilizing" | "locked";
type ScreenState = "start" | "first" | "taps" | "taps2" | "live" | "result";
type ModeWindow = Window & {
  /** Set by the design system's mode.js. */
  designMode?: { set: (mode: "light" | "dark") => void };
};
type TapFeedbackInput = {
  clientX: number;
  clientY: number;
  pointerType: string;
};
type TempoMotionProfile = {
  durationScale: number;
  spaciousness: number;
  contactScaleTouch: number;
  contactScalePointer: number;
  recordScaleTouch: number;
  recordScalePointer: number;
  ringScaleTouch: number;
  ringScalePointer: number;
  flashScaleTouch: number;
  flashScalePointer: number;
  ringStagger: number;
};
type WakeLockSentinel = {
  release: () => Promise<void>;
  addEventListener: (
    type: "release",
    listener: () => void,
  ) => void;
};

function mean(values: number[]) {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function getTempoMotionProfile(intervalMs: number | null): TempoMotionProfile {
  const effectiveInterval = intervalMs ?? 650;
  const clampedInterval = Math.min(1200, Math.max(250, effectiveInterval));
  const spaciousness = (clampedInterval - 250) / 950;

  return {
    durationScale: 0.78 + spaciousness * 0.42,
    spaciousness,
    contactScaleTouch: 1.52 + spaciousness * 0.44,
    contactScalePointer: 1.36 + spaciousness * 0.34,
    recordScaleTouch: 0.85 - spaciousness * 0.05,
    recordScalePointer: 0.89 - spaciousness * 0.04,
    ringScaleTouch: 1.5 + spaciousness * 0.4,
    ringScalePointer: 1.42 + spaciousness * 0.3,
    flashScaleTouch: 1.5 + spaciousness * 0.38,
    flashScalePointer: 1.4 + spaciousness * 0.28,
    ringStagger: 0.026 + spaciousness * 0.036,
  };
}

export default function Home() {
  const [taps, setTaps] = useState<number[]>([]);
  const [pulse, setPulse] = useState(0);
  const [bpmRevealed, setBpmRevealed] = useState(false);
  const lastTap = useRef(0);
  const rippleRef = useRef<RippleHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const recordRef = useRef<HTMLDivElement>(null);
  const spindleRef = useRef<HTMLSpanElement>(null);
  const flashRef = useRef<HTMLSpanElement>(null);
  const ringRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const contactRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const contactIndexRef = useRef(0);
  const tapDirectionRef = useRef(1);
  const tempoIntervalRef = useRef<number | null>(null);
  const bpmRef = useRef<HTMLDivElement>(null);
  const timingRef = useRef<HTMLElement>(null);
  const timingDotRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const resetRef = useRef<HTMLButtonElement>(null);
  const tapTimelineRef = useRef<gsap.core.Timeline | null>(null);
  const previousScreenRef = useRef<ScreenState>("start");
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const intervals = useMemo(
    () => taps.slice(1).map((tap, index) => tap - taps[index]),
    [taps],
  );

  const bpm = useMemo(() => {
    if (!intervals.length) return null;
    const recent = intervals.slice(-6);
    const raw = Math.round(60000 / mean(recent));
    return Math.max(30, Math.min(240, raw));
  }, [intervals]);

  const consistency = useMemo(() => {
    if (intervals.length < 3) return 0;
    const recent = intervals.slice(-6);
    const average = mean(recent);
    const averageDeviation = mean(
      recent.map((interval) => Math.abs(interval - average)),
    );
    return Math.max(0, 1 - averageDeviation / average);
  }, [intervals]);

  const readingState: ReadingState =
    taps.length === 0
      ? "ready"
      : taps.length < 3
        ? "measuring"
        : taps.length < 6 || consistency < 0.93
          ? "stabilizing"
          : "locked";

  const isTapLocked = readingState === "locked";
  const showLiveBpm = bpmRevealed || isTapLocked;

  const tapScreenState: ScreenState =
    taps.length === 0
      ? "start"
      : taps.length === 1
        ? "first"
        : isTapLocked
          ? "result"
          : showLiveBpm
            ? "live"
            : taps.length >= 4
              ? "taps2"
              : "taps";

  const tapDisplayText =
    tapScreenState === "start" || tapScreenState === "first"
      ? "BPM"
      : tapScreenState === "taps"
        ? "1XX"
        : tapScreenState === "taps2"
          ? "12X"
          : String(bpm ?? "BPM");

  const tapStatusMeta =
    tapScreenState === "start"
      ? "TAP"
      : isTapLocked
        ? "BPM LOCKED"
        : tapScreenState === "live"
          ? readingState === "measuring"
            ? "MEASURING"
            : "STABILIZING"
          : "\u00a0";

  const playTapFeedback = useCallback((
    input?: TapFeedbackInput,
    tempoInterval: number | null = null,
  ) => {
    const stage = stageRef.current;
    const record = recordRef.current;
    const spindle = spindleRef.current;
    const flash = flashRef.current;
    const rings = ringRefs.current.filter(
      (ring): ring is HTMLSpanElement => Boolean(ring),
    );
    const targets = [record, spindle, flash, ...rings].filter(
      (target): target is HTMLElement => Boolean(target),
    );

    if (!record || !targets.length) return;

    tapTimelineRef.current?.kill();
    gsap.killTweensOf(targets);
    gsap.set(targets, {
      clearProps: "transform,opacity,visibility,willChange",
    });

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduceMotion) {
      gsap.fromTo(
        record,
        { opacity: 0.72 },
        {
          opacity: 1,
          duration: 0.08,
          overwrite: true,
          onComplete: () => gsap.set(record, { clearProps: "opacity" }),
        },
      );
      return;
    }

    const motion = getTempoMotionProfile(tempoInterval);
    const tempoTime = (seconds: number) => seconds * motion.durationScale;

    if (input && stage) {
      const contact =
        contactRefs.current[
          contactIndexRef.current % TOUCH_FEEDBACK_COUNT
        ];
      contactIndexRef.current += 1;

      if (contact) {
        const stageBounds = stage.getBoundingClientRect();
        gsap.killTweensOf(contact);
        gsap.set(contact, {
          x: input.clientX - stageBounds.left,
          y: input.clientY - stageBounds.top,
          xPercent: -50,
          yPercent: -50,
          scale: 0.12,
          autoAlpha: 0.72,
          willChange: "transform, opacity",
        });
        gsap.to(contact, {
          scale:
            input.pointerType === "touch"
              ? motion.contactScaleTouch
              : motion.contactScalePointer,
          autoAlpha: 0,
          duration: tempoTime(0.46),
          ease: "power3.out",
          force3D: true,
          overwrite: true,
          onComplete: () =>
            gsap.set(contact, {
              clearProps:
                "transform,opacity,visibility,willChange",
            }),
        });
      }
    }

    gsap.set(targets, { willChange: "transform, opacity" });

    const isTouch = input?.pointerType === "touch";
    const direction = tapDirectionRef.current;
    tapDirectionRef.current *= -1;
    const timeline = gsap.timeline({
      defaults: { overwrite: "auto", force3D: true },
      onComplete: () => {
        gsap.set(targets, {
          clearProps: "transform,opacity,visibility,willChange",
        });
        tapTimelineRef.current = null;
      },
    });

    timeline
      .fromTo(
        record,
        {
          scale: isTouch
            ? motion.recordScaleTouch
            : motion.recordScalePointer,
        },
        {
          scale: 1.035 + motion.spaciousness * 0.03,
          duration: tempoTime(0.105),
          ease: "power4.out",
        },
        0,
      )
      .to(
        record,
        {
          scale: 0.982,
          duration: tempoTime(0.075),
          ease: "power2.inOut",
        },
        tempoTime(0.105),
      )
      .to(
        record,
        {
          scale: 1,
          duration: tempoTime(0.2),
          ease: "elastic.out(1, 0.48)",
        },
        tempoTime(0.18),
      )
      .fromTo(
        spindle,
        {
          scale: isTouch
            ? 0.34 - motion.spaciousness * 0.08
            : 0.44 - motion.spaciousness * 0.08,
          rotation: direction * (14 + motion.spaciousness * 10),
        },
        {
          scale: 1.14 + motion.spaciousness * 0.08,
          rotation: direction * (-3 - motion.spaciousness * 3),
          duration: tempoTime(0.13),
          ease: "power4.out",
        },
        tempoTime(0.006),
      )
      .to(
        spindle,
        {
          scale: 1,
          rotation: 0,
          duration: tempoTime(0.24),
          ease: "elastic.out(1, 0.42)",
        },
        tempoTime(0.136),
      )
      .fromTo(
        rings,
        {
          scale: isTouch
            ? 0.6 - motion.spaciousness * 0.1
            : 0.68 - motion.spaciousness * 0.08,
          autoAlpha: 0.96,
        },
        {
          scale: isTouch
            ? motion.ringScaleTouch
            : motion.ringScalePointer,
          autoAlpha: 0,
          duration: tempoTime(0.58),
          stagger: motion.ringStagger,
          ease: "power3.out",
        },
        0,
      )
      .fromTo(
        flash,
        {
          scale: isTouch
            ? 0.44 - motion.spaciousness * 0.08
            : 0.52 - motion.spaciousness * 0.06,
          autoAlpha: isTouch
            ? 0.48 + motion.spaciousness * 0.08
            : 0.36 + motion.spaciousness * 0.06,
        },
        {
          scale: isTouch
            ? motion.flashScaleTouch
            : motion.flashScalePointer,
          autoAlpha: 0,
          duration: tempoTime(0.52),
          ease: "power3.out",
        },
        0,
      );

    tapTimelineRef.current = timeline;
  }, []);

  const handleLiveBeat = useCallback(
    (periodMs: number) => {
      tempoIntervalRef.current = periodMs;
      playTapFeedback(undefined, periodMs);
      setPulse((value) => value + 1);
    },
    [playTapFeedback],
  );

  const live = useLiveTempo({ onBeat: handleLiveBeat });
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

  const playKeyboardRipple = useCallback(() => {
    const stage = stageRef.current;
    const ripple = rippleRef.current;
    if (!stage || !ripple) return;

    const bounds = stage.getBoundingClientRect();
    ripple.splash(bounds.width / 2, bounds.height / 2);
  }, []);

  const registerTap = useCallback(
    (input?: TapFeedbackInput) => {
      const now = performance.now();
      const currentInterval =
        lastTap.current > 0 ? now - lastTap.current : null;
      const shouldRestart = currentInterval !== null && currentInterval > 2500;

      if (currentInterval === null || shouldRestart) {
        tempoIntervalRef.current = null;
      } else {
        tempoIntervalRef.current =
          tempoIntervalRef.current === null
            ? currentInterval
            : tempoIntervalRef.current * 0.58 + currentInterval * 0.42;
      }

      if (!input) {
        playKeyboardRipple();
      }
      playTapFeedback(input, tempoIntervalRef.current);
      if (shouldRestart) {
        setBpmRevealed(false);
      } else if (isTapLocked) {
        setBpmRevealed(true);
      }
      setTaps((current) => {
        return shouldRestart ? [now] : [...current.slice(-7), now];
      });
      lastTap.current = now;
      setPulse((value) => (shouldRestart ? 1 : value + 1));
    },
    [isTapLocked, playKeyboardRipple, playTapFeedback],
  );

  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const isPrimaryMouseButton =
        event.pointerType !== "mouse" || event.button === 0;

      if (!event.isPrimary || !isPrimaryMouseButton) return;

      event.preventDefault();
      if (micLive) {
        // The song keeps time now. Steady taps help it settle faster.
        live.resume();
        live.tapHint(performance.now());
        playTapFeedback(
          {
            clientX: event.clientX,
            clientY: event.clientY,
            pointerType: event.pointerType,
          },
          tempoIntervalRef.current,
        );
        return;
      }
      if (
        event.pointerType === "touch" &&
        typeof navigator.vibrate === "function"
      ) {
        navigator.vibrate(6);
      }
      registerTap({
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
      });
    },
    [micLive, live, playTapFeedback, registerTap],
  );

  const resetTaps = useCallback(() => {
    tapTimelineRef.current?.kill();
    tapTimelineRef.current = null;
    const tapTargets = [
      recordRef.current,
      spindleRef.current,
      flashRef.current,
      ...ringRefs.current,
      ...contactRefs.current,
    ].filter((target): target is HTMLElement => Boolean(target));
    gsap.killTweensOf(tapTargets);
    gsap.set(tapTargets, {
      clearProps: "transform,opacity,visibility,willChange",
    });
    setTaps([]);
    setPulse(0);
    setBpmRevealed(false);
    lastTap.current = 0;
    contactIndexRef.current = 0;
    tapDirectionRef.current = 1;
    tempoIntervalRef.current = null;
  }, []);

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
        if (!micLive) registerTap();
      }
      if (event.code === "Escape") reset();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [micLive, registerTap, reset]);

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
    if (!pulse) return;

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const currentTap = timingDotRefs.current[activeDot];
    const nextBeat = timingDotRefs.current[nextDot];
    const newestTrail =
      timingDotRefs.current[(activeDot - 1 + DOT_COUNT) % DOT_COUNT];
    const bpmReading = bpmRef.current;
    const targets = [currentTap, nextBeat, newestTrail, bpmReading].filter(
      (target): target is HTMLElement => Boolean(target),
    );

    if (!targets.length) return;

    if (reduceMotion) {
      if (currentTap) {
        gsap.fromTo(
          currentTap,
          { opacity: 0.68 },
          { opacity: 1, duration: 0.08, overwrite: true },
        );
      }
      return;
    }

    const motion = getTempoMotionProfile(tempoIntervalRef.current);
    const tempoTime = (seconds: number) => seconds * motion.durationScale;

    gsap.set(targets, { willChange: "transform, opacity" });
    const timeline = gsap.timeline({
      defaults: { overwrite: "auto", force3D: true },
      onComplete: () =>
        gsap.set(targets, {
          clearProps: "transform,opacity,visibility,willChange",
        }),
    });

    if (currentTap) {
      timeline.fromTo(
        currentTap,
        {
          scale: 0.24 - motion.spaciousness * 0.16,
          autoAlpha: 0.42,
        },
        {
          scale: 1.12 + motion.spaciousness * 0.1,
          autoAlpha: 1,
          duration: tempoTime(0.13),
          ease: "back.out(4.4)",
        },
        0,
      );
      timeline.to(
        currentTap,
        {
          scale: 1,
          duration: tempoTime(0.14),
          ease: "power2.out",
        },
        tempoTime(0.13),
      );
    }
    if (newestTrail) {
      timeline.fromTo(
        newestTrail,
        {
          scale: 1.24 + motion.spaciousness * 0.14,
          autoAlpha: 1,
        },
        {
          scale: 1,
          autoAlpha: 1,
          duration: tempoTime(0.24),
          ease: "power3.out",
        },
        0,
      );
    }
    if (nextBeat) {
      timeline.fromTo(
        nextBeat,
        {
          scale: 0.7 - motion.spaciousness * 0.1,
          autoAlpha: 0.5,
        },
        {
          scale: 1,
          autoAlpha: 1,
          duration: tempoTime(0.3),
          ease: "back.out(2.4)",
        },
        tempoTime(0.07),
      );
    }
    if (bpmReading) {
      timeline.fromTo(
        bpmReading,
        {
          scale: 0.95 - motion.spaciousness * 0.03,
          y: 4 + motion.spaciousness * 4,
          autoAlpha: 0.62,
        },
        {
          scale: 1.025 + motion.spaciousness * 0.015,
          y: -1 - motion.spaciousness,
          autoAlpha: 1,
          duration: tempoTime(0.13),
          ease: "power4.out",
        },
        tempoTime(0.015),
      );
      timeline.to(
        bpmReading,
        {
          scale: 1,
          y: 0,
          duration: tempoTime(0.17),
          ease: "power2.out",
        },
        tempoTime(0.145),
      );
    }

    return () => {
      timeline.kill();
      gsap.set(targets, {
        clearProps: "transform,opacity,visibility,willChange",
      });
    };
  }, [activeDot, nextDot, pulse]);

  useLayoutEffect(() => {
    const previousScreen = previousScreenRef.current;
    previousScreenRef.current = screenState;
    if (previousScreen === screenState) return;

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduceMotion) return;

    const targets =
      screenState === "start"
        ? [recordRef.current, bpmRef.current]
        : screenState === "first"
          ? [timingRef.current]
          : screenState === "result"
            ? [resetRef.current]
            : screenState === "live"
              ? [bpmRef.current]
              : [];
    const visibleTargets = targets.filter(
      (target): target is HTMLElement => Boolean(target),
    );
    if (!visibleTargets.length) return;

    gsap.set(visibleTargets, { willChange: "transform, opacity" });
    const timeline = gsap.fromTo(
      visibleTargets,
      {
        scale: screenState === "start" ? 0.86 : 0.96,
        y: screenState === "start" ? 0 : 8,
        autoAlpha: 0,
      },
      {
        scale: 1,
        y: 0,
        autoAlpha: 1,
        duration: screenState === "start" ? 0.42 : 0.3,
        stagger: 0.055,
        ease: "back.out(2.8)",
        clearProps: "transform,opacity,visibility,willChange",
      },
    );

    return () => {
      timeline.kill();
      gsap.set(visibleTargets, {
        clearProps: "transform,opacity,visibility,willChange",
      });
    };
  }, [screenState]);

  useLayoutEffect(
    () => () => {
      tapTimelineRef.current?.kill();
      const targets = [
        recordRef.current,
        spindleRef.current,
        flashRef.current,
        ...ringRefs.current,
        ...contactRefs.current,
      ].filter((target): target is HTMLElement => Boolean(target));
      gsap.killTweensOf(targets);
      gsap.set(targets, {
        clearProps: "transform,opacity,visibility,willChange",
      });
    },
    [],
  );

  return (
    <main id="main" className="reader">
      <Ripple
        ref={rippleRef}
        className="ripple-shell"
        amplitude={0.5}
        speed={0.65}
        wavelength={80}
        rings={2}
        decay={1}
        refraction={100}
        dispersion={0.5}
        shine={0.5}
        interval={0}
        trigger="click"
      >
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
          {Array.from({ length: TOUCH_FEEDBACK_COUNT }, (_, index) => (
            <span
              ref={(node) => {
                contactRefs.current[index] = node;
              }}
              key={index}
              className="touch-contact"
              aria-hidden="true"
            />
          ))}
          <h1 className="reader-title">BPM Reader</h1>
          <div className="reading" aria-live="polite">
            <span
              ref={flashRef}
              className="feedback-flash"
              aria-hidden="true"
            />
            <span className={`state sr-only state-${readingState}`}>
              {readingState}
            </span>
            <div ref={recordRef} className={`record record-${readingState}`}>
              <span
                ref={(node) => {
                  ringRefs.current[0] = node;
                }}
                className="impact-ring impact-ring-a"
                aria-hidden="true"
              />
              <span
                ref={(node) => {
                  ringRefs.current[1] = node;
                }}
                className="impact-ring impact-ring-b"
                aria-hidden="true"
              />
              <span
                ref={(node) => {
                  ringRefs.current[2] = node;
                }}
                className="impact-ring impact-ring-c"
                aria-hidden="true"
              />
              <span ref={spindleRef} className="spindle" aria-hidden="true" />
            </div>
            <div ref={bpmRef} className={`bpm bpm-${screenState}`}>
              <span className="bpm-value">
                {screenState === "taps" ? (
                  <>
                    <span className="bpm-known">1</span>
                    <span className="bpm-unknown">XX</span>
                  </>
                ) : screenState === "taps2" ? (
                  <>
                    <span className="bpm-known">12</span>
                    <span className="bpm-unknown">X</span>
                  </>
                ) : (
                  <span className="bpm-known">{displayText}</span>
                )}
              </span>
              <span
                className={`bpm-meta bpm-meta-${screenState}`}
                aria-hidden={
                  !listening &&
                  screenState !== "start" &&
                  screenState !== "result" &&
                  screenState !== "live"
                }
              >
                {statusMeta}
              </span>
            </div>
          </div>

          {listening && (
            <section
              className="live-eq"
              aria-hidden="true"
            >
              {Array.from({ length: EQ_BAR_COUNT }, (_, index) => (
                <span
                  ref={live.eqBarRef(index)}
                  key={index}
                  className="live-eq-bar"
                />
              ))}
            </section>
          )}

          {!listening &&
            (screenState === "first" ||
            screenState === "taps" ||
            screenState === "taps2" ||
            screenState === "live") && (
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
                      ref={(node) => {
                        timingDotRefs.current[index] = node;
                      }}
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
      </Ripple>
    </main>
  );
}

