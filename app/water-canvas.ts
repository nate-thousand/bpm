// The record, drawn as if it lay under shallow water. The shader works the
// record out from its shape instead of copying the page, so the text is never
// touched and any browser with WebGL 2 can run it.
//
// The page's own record stays in place, hidden, and is read every frame. Its
// size, ring and press all still come from CSS and tap-motion.ts.

import { isNeon, NEON_COUNT, neonAt, neonPhase } from "./neon";

const MAX_WAVES = 6;
/** How far the water can bend the record, in CSS pixels. */
const BEND = 9;
const WAVELENGTH = 84;
/** CSS pixels a second. */
const SPEED = 460;
/** Seconds until a wave is gone. */
const WAVE_LIFE = 1.5;
/** The neon drift is slow, so 30 frames a second is plenty. */
const DRIFT_MS = 32;

const VERTEX = `#version 300 es
in vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
uniform float scale;
uniform float height;
uniform vec3 ink;
// Neon: 1 or 0, how far the colors have slid, and the colors.
uniform vec2 neon;
uniform vec3 loop[6];
uniform float opacity;
uniform vec2 center;
// Outer radius and ring width, for the record and its spindle.
uniform vec2 record;
uniform vec2 spindle;
// x, y, age in seconds, strength.
uniform vec4 waves[${MAX_WAVES}];

float ring(float d, vec2 shape, float edge) {
  float outside = smoothstep(edge, -edge, d - shape.x);
  float hole = smoothstep(edge, -edge, d - (shape.x - shape.y));
  return outside - hole;
}

// The same ring after a blur of 16 pixels.
float glow(float d, vec2 shape) {
  float outside = 1.0 / (1.0 + exp((d - shape.x) / 9.4));
  float hole = 1.0 / (1.0 + exp((d - (shape.x - shape.y)) / 9.4));
  // Filled in: there is no hole.
  return shape.y > shape.x ? outside : outside - hole;
}

vec3 rainbow(float u) {
  float x = fract(u) * 6.0;
  int i = int(x) % 6;
  return mix(loop[i], loop[(i + 1) % 6], fract(x));
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, height - gl_FragCoord.y) / scale;
  float k = 6.2831853 / ${WAVELENGTH.toFixed(1)};
  vec2 slope = vec2(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    vec4 wave = waves[i];
    if (wave.w <= 0.0) continue;
    vec2 away = at - wave.xy;
    float r = length(away);
    float s = r - ${SPEED.toFixed(1)} * wave.z;
    float left = 1.0 - wave.z / ${WAVE_LIFE.toFixed(1)};
    float reach = exp(-s * s / ${(WAVELENGTH * WAVELENGTH).toFixed(1)});
    slope += away / max(r, 1.0) * sin(s * k) * reach * left * left * wave.w
      * smoothstep(0.0, 0.06, wave.z);
  }
  // Quick taps add up, but never past the point where the edges would tear.
  slope /= max(1.0, length(slope));

  float d = length(at + slope * ${BEND.toFixed(1)} - center);
  float edge = max(fwidth(d), 0.5 / scale) * 0.75;
  float shape = max(ring(d, record, edge), ring(d, spindle, edge)) * opacity;
  // A little light on the side of each wave that faces up and to the left.
  float light = max(0.0, dot(slope, vec2(-0.55, -0.83))) * 0.2;
  float alpha = max(shape, light);
  vec3 paint = ink;
  if (neon.x > 0.5) {
    paint = rainbow((at.x - center.x) / (2.0 * max(record.x, 1.0)) + 0.5 - neon.y);
    if (record.x > 0.0) {
      float halo = max(glow(d, record), glow(d, spindle)) * 0.75 * opacity;
      alpha = max(alpha, shape + halo * (1.0 - shape));
    }
  }
  color = vec4(paint * alpha, alpha);
}`;

type Wave = { x: number; y: number; born: number; strength: number };

export class WaterCanvas {
  private waves: Wave[] = [];
  private frame = 0;
  private readonly gl: WebGL2RenderingContext;
  private readonly at: (name: string) => WebGLUniformLocation | null;
  private readonly sizes: ResizeObserver;
  private readonly modes: MutationObserver;
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly onLost = () => {
    // The page's own record shows again.
    this.canvas.hidden = true;
  };

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly record: HTMLElement,
    private readonly spindle: HTMLElement,
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
  ) {
    this.gl = gl;
    this.at = (name) => gl.getUniformLocation(program, name);
    this.canvas.hidden = false;
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    // The record comes back at full size when mic mode ends.
    this.sizes = new ResizeObserver(() => {
      this.draw();
      this.wake();
    });
    this.sizes.observe(canvas);
    this.sizes.observe(record);
    this.modes = new MutationObserver(() => this.wake());
    this.modes.observe(document.documentElement, {
      attributeFilter: ["data-color", "data-font"],
    });
    this.draw();
  }

  /** Returns null where WebGL 2 is missing, and the page's record stays. */
  static start(
    canvas: HTMLCanvasElement,
    record: HTMLElement,
    spindle: HTMLElement,
  ) {
    const gl = canvas.getContext("webgl2", { antialias: false });
    if (!gl || gl.isContextLost()) return null;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    return new WaterCanvas(canvas, record, spindle, gl, program);
  }

  get running() {
    return !this.canvas.hidden;
  }

  ripple(x: number, y: number, strength: number) {
    this.waves.push({ x, y, born: performance.now(), strength });
    this.waves = this.waves.slice(-MAX_WAVES);
    this.wake();
  }

  /** Draws until the water is still and the record has stopped moving. */
  wake() {
    if (this.frame) return;
    let drawn = 0;
    const step = (time: number) => {
      const moving =
        this.waves.length > 0 ||
        this.record.getAnimations({ subtree: true }).length > 0;
      if (moving || time - drawn >= DRIFT_MS) {
        this.draw();
        drawn = time;
      }
      const again = this.running && (moving || this.drifting);
      this.frame = again ? requestAnimationFrame(step) : 0;
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Neon never stops sliding while the record shows. */
  private get drifting() {
    return isNeon() && this.record.offsetWidth > 0 && !this.still.matches;
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.sizes.disconnect();
    this.modes.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.hidden = true;
  }

  private draw() {
    const { canvas, gl } = this;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(canvas.clientWidth * scale);
    const height = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);

    const now = performance.now();
    this.waves = this.waves.filter(
      (wave) => now - wave.born < WAVE_LIFE * 1000,
    );
    const waves = new Float32Array(MAX_WAVES * 4);
    this.waves.forEach((wave, i) => {
      const age = Math.max(0, now - wave.born) / 1000;
      waves.set([wave.x, wave.y, age, wave.strength], i * 4);
    });

    const stage = canvas.getBoundingClientRect();
    const box = this.record.getBoundingClientRect();
    const style = getComputedStyle(this.record);
    // How far the press has scaled the record right now.
    const press = box.width / (this.record.offsetWidth || 1);
    const [red, green, blue] = (style.borderTopColor.match(/[\d.]+/g) ?? [])
      .slice(0, 3)
      .map((part) => Number(part) / 255);
    gl.uniform1f(this.at("scale"), scale);
    gl.uniform1f(this.at("height"), height);
    gl.uniform3f(this.at("ink"), red, green, blue);
    gl.uniform2f(this.at("neon"), isNeon() ? 1 : 0, neonPhase());
    gl.uniform3fv(
      this.at("loop"),
      Array.from({ length: NEON_COUNT }, (_, i) => neonAt(i / NEON_COUNT)).flat().map((v) => v / 255),
    );
    gl.uniform1f(this.at("opacity"), Number(style.opacity));
    gl.uniform2f(
      this.at("center"),
      box.left + box.width / 2 - stage.left,
      box.top + box.height / 2 - stage.top,
    );
    this.shape("record", this.record, style, press);
    this.shape("spindle", this.spindle, getComputedStyle(this.spindle), press);
    gl.uniform4fv(this.at("waves"), waves);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private shape(
    name: string,
    element: HTMLElement,
    style: CSSStyleDeclaration,
    press: number,
  ) {
    const radius = (element.offsetWidth / 2) * press;
    const border = parseFloat(style.borderTopWidth) * press;
    // No border means it is filled in. Hidden in mic mode means no size.
    const ring = radius === 0 ? 0 : border || radius + 4;
    this.gl.uniform2f(this.at(name), radius || -4, ring);
  }
}
