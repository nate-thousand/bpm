import type { SpectrumMeter } from "./spectrum";

const WIDE_PX = 700;
const WIDE_BARS = 96;
const PHONE_BARS = 48;
/** Share of each bar's slot left empty. */
const GAP = 0.28;
const PEAK_OPACITY = 0.6;

/** Draws the spectrum in the canvas's own text color, which CSS sets. */
export class SpectrumCanvas {
  bars = PHONE_BARS;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly sizes: ResizeObserver;
  private readonly modes: MutationObserver;
  private color = "";
  private scale = 1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.context = canvas.getContext("2d");
    this.sizes = new ResizeObserver(() => this.resize());
    this.sizes.observe(canvas);
    this.modes = new MutationObserver(() => this.readColor());
    this.modes.observe(document.documentElement, {
      attributeFilter: ["data-bs-theme"],
    });
    this.resize();
    this.readColor();
  }

  destroy() {
    this.sizes.disconnect();
    this.modes.disconnect();
  }

  draw(meter: SpectrumMeter, showPeaks: boolean) {
    const { context, canvas, scale } = this;
    if (!context) return;
    const { width, height } = canvas;
    context.clearRect(0, 0, width, height);
    context.fillStyle = this.color;
    const line = Math.round(2 * scale);
    const reach = height - line;
    const slot = width / meter.count;
    const gap = Math.max(1, Math.round(slot * GAP));
    for (let i = 0; i < meter.count; i += 1) {
      const x = Math.round(i * slot);
      const barWidth = Math.max(1, Math.round((i + 1) * slot) - x - gap);
      // A bar never quite vanishes, so silence still shows a base line.
      const barHeight = Math.max(line, Math.round(meter.levels[i] * reach));
      context.globalAlpha = 1;
      context.fillRect(x, height - barHeight, barWidth, barHeight);
      if (!showPeaks) continue;
      const peak = Math.round(meter.peaks[i] * reach);
      if (peak <= barHeight + line) continue;
      context.globalAlpha = PEAK_OPACITY;
      context.fillRect(x, height - peak - line, barWidth, line);
    }
  }

  private resize() {
    const { clientWidth, clientHeight } = this.canvas;
    this.scale = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(clientWidth * this.scale);
    this.canvas.height = Math.round(clientHeight * this.scale);
    this.bars = clientWidth >= WIDE_PX ? WIDE_BARS : PHONE_BARS;
  }

  private readColor() {
    this.color = getComputedStyle(this.canvas).color;
  }
}
