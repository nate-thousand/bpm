// The neon look from Nah DJ: a loop of six colors that slides sideways.

export const NEON = ["#ff2bd6", "#ff3b3b", "#ffb300", "#39ff14", "#00e5ff", "#8a6bff"];
/** Seconds for one lap. The number's animation in globals.css matches it. */
const LAP = 7;

const RGB = NEON.map((hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
);

export function isNeon() {
  return document.documentElement.dataset.color === "neon";
}

/** How far the colors have slid, 0 to 1. They hold still for reduced motion. */
export function neonPhase() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  return (performance.now() / 1000 / LAP) % 1;
}

/** The color at a point of the loop. */
export function neonAt(u: number) {
  const x = (u - Math.floor(u)) * RGB.length;
  const i = Math.floor(x) % RGB.length;
  const next = RGB[(i + 1) % RGB.length];
  return RGB[i].map((v, c) => Math.round(v + (next[c] - v) * (x % 1)));
}
