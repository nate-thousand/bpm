// The neon look from Nah DJ: a loop of six colors that slides sideways.

// The colors and the time for one lap are tokens in globals.css.

import { token, tokenMs } from "./tokens";

export const NEON_COUNT = 6;

let colors: number[][] | null = null;
function loop() {
  return (colors ??= Array.from({ length: NEON_COUNT }, (_, i) => {
    const hex = token(`--neon-${i + 1}`);
    return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  }));
}

export function isNeon() {
  return document.documentElement.dataset.color === "neon";
}

/** How far the colors have slid, 0 to 1. They hold still for reduced motion. */
export function neonPhase() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  return (performance.now() / tokenMs("--dur-neon")) % 1;
}

/** The color at a point of the loop. */
export function neonAt(u: number) {
  const RGB = loop();
  const x = (u - Math.floor(u)) * RGB.length;
  const i = Math.floor(x) % RGB.length;
  const next = RGB[(i + 1) % RGB.length];
  return RGB[i].map((v, c) => Math.round(v + (next[c] - v) * (x % 1)));
}
