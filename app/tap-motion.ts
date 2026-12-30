// Movement for taps and the lock. Runs on the browser's own animations, which
// clean up after themselves and never leave styles behind.

/** Done well inside the 345 ms between taps at 174 BPM. */
const HIT_MS = 220;
const LOCK_MS = 520;
const RIPPLE_MS = 1100;
const ENTER_MS = 260;
const RIPPLE_OPACITY = 0.18;
const LOCK_RIPPLE_OPACITY = 0.3;

const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

function calm() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Restarts an element's movement from here, dropping what it was doing. */
function play(
  element: HTMLElement,
  frames: Keyframe[],
  options: number | KeyframeAnimationOptions,
) {
  // Only what this file started: canceling a CSS transition would make it jump.
  for (const running of element.getAnimations()) {
    if (!(running instanceof CSSTransition)) running.cancel();
  }
  element.animate(frames, options);
}

/** The record gives under the finger, then springs back once. */
export function hit(record: HTMLElement) {
  if (calm()) {
    play(record, [{ opacity: 0.7 }, { opacity: 1 }], 80);
    return;
  }
  play(
    record,
    [
      { transform: "scale(0.93)", easing: "ease-out" },
      { transform: "scale(1.015)", offset: 0.55, easing: "ease-in-out" },
      { transform: "scale(1)" },
    ],
    HIT_MS,
  );
}

/** The one big moment: a single strong swell as the reading locks. */
export function lockPulse(record: HTMLElement) {
  if (calm()) return;
  play(
    record,
    [
      { transform: "scale(0.9)", easing: "ease-out" },
      { transform: "scale(1.07)", offset: 0.32, easing: "ease-in-out" },
      { transform: "scale(1)" },
    ],
    LOCK_MS,
  );
}

/** Sends a faint wave of light out from a point on the stage. */
export function ripple(
  wave: HTMLElement,
  x: number,
  y: number,
  strength: "tap" | "lock" = "tap",
) {
  if (calm()) return;
  const at = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  play(
    wave,
    [
      {
        transform: `${at} scale(0.08)`,
        opacity: strength === "lock" ? LOCK_RIPPLE_OPACITY : RIPPLE_OPACITY,
      },
      { transform: `${at} scale(1)`, opacity: 0 },
    ],
    { duration: RIPPLE_MS, easing: "cubic-bezier(0.2, 0.6, 0.35, 1)" },
  );
}

/** Fades in something that just appeared. */
export function enter(element: HTMLElement) {
  if (calm()) return;
  play(
    element,
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: ENTER_MS, easing: EASE_OUT },
  );
}
