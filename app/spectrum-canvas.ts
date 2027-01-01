import { isNeon, neonAt, neonPhase } from "./neon";
import type { SpectrumMeter } from "./spectrum";

const WIDE_PX = 700;
const WIDE_BARS = 96;
const PHONE_BARS = 48;
/** Share of each bar's slot left empty. */
const GAP = 0.28;

/** Draws the spectrum in the canvas's own text color, which CSS sets. */
export class SpectrumCanvas {
  bars = PHONE_BARS;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly sizes: ResizeObserver;
  private readonly modes: MutationObserver;
  private color = "";
  private neon = false;
  private scale = 1;
  /** Only the base line is on screen, so silence needs no drawing. */
  private flat = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.context = canvas.getContext("2d");
    this.sizes = new ResizeObserver(() => this.resize());
    this.sizes.observe(canvas);
    this.modes = new MutationObserver(() => this.readColor());
    this.modes.observe(document.documentElement, {
      attributeFilter: ["data-color"],
    });
    this.resize();
    this.readColor();
  }

  destroy() {
    this.sizes.disconnect();
    this.modes.disconnect();
  }

  draw(meter: SpectrumMeter) {
    const { context, canvas, scale } = this;
    if (!context) return;
    const { width, height } = canvas;
    const low = (2 * scale) / height;
    const flat = meter.levels.every((level) => level <= low);
    if (flat && this.flat && !this.neon) return;
    this.flat = flat;
    context.clearRect(0, 0, width, height);
    context.fillStyle = this.neon ? this.rainbow(context, width) : this.color;
    const line = Math.round(2 * scale);
    const reach = height - line;
    const slot = width / meter.count;
    const gap = Math.max(1, Math.round(slot * GAP));
    for (let i = 0; i < meter.count; i += 1) {
      const x = Math.round(i * slot);
      const barWidth = Math.max(1, Math.round((i + 1) * slot) - x - gap);
      // A bar never quite vanishes, so silence still shows a base line.
      const barHeight = Math.max(line, Math.round(meter.levels[i] * reach));
      context.fillRect(x, height - barHeight, barWidth, barHeight);
    }
  }

  private resize() {
    const { clientWidth, clientHeight } = this.canvas;
    this.scale = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(clientWidth * this.scale);
    this.canvas.height = Math.round(clientHeight * this.scale);
    this.flat = false;
    this.bars = clientWidth >= WIDE_PX ? WIDE_BARS : PHONE_BARS;
  }

  private readColor() {
    this.color = getComputedStyle(this.canvas).color;
    this.neon = isNeon();
    this.flat = false;
  }

  private rainbow(context: CanvasRenderingContext2D, width: number) {
    const across = context.createLinearGradient(0, 0, width, 0);
    const phase = neonPhase();
    for (let i = 0; i <= 36; i += 1) {
      across.addColorStop(i / 36, `rgb(${neonAt(i / 36 - phase)})`);
    }
    return across;
  }
}
