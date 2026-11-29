// The orb: a soft, flowing light drawn by a small WebGL shader (no library).
//
// One or two colours pool and flow together; a faint glow runs along the seam where they meet.
// The energy sets how it moves, and each level moves in its own way, not just faster:
//   resting  almost still; only the glow breathes
//   calm     a slow, steady flow (the default)
//   lively   turns (about once every 20 s), swirls, and a soft pulse goes out every 4 s
//   bright   a quick swirl (about every 8 s), a brighter pulse every 2 s, more glow
// A change fades the colours across while the light turns once. With Reduce Motion on, every
// orb holds one still frame, colours and all.

export const ORB_HEX: Record<string, string> = {
  amber: "#d89b3a",
  lavender: "#a893c0",
  teal: "#5eaba5",
  rose: "#c97a8f",
  gold: "#c4a872",
  violet: "#8a5cc0",
  red: "#b8324a",
  white: "#e8e4dc",
};

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;

/** The two colours the shader flows between. One colour flows with a deeper shade of itself. */
export function orbPair(colors: readonly string[]): [Rgb, Rgb] {
  const a = rgb(ORB_HEX[colors[0] ?? "amber"] ?? ORB_HEX.amber!);
  const b = colors[1] && ORB_HEX[colors[1]] ? rgb(ORB_HEX[colors[1]]!) : (a.map((v, i) => v * 0.62 + [0.16, 0.09, 0.05][i]! * 0.38) as Rgb);
  return [a, b];
}

export interface EnergyFeel {
  speed: number;
  warp: number;
  bright: number;
  edgeAmp: number;
  glowAmt: number;
  spin: number;
  swirl: number;
  pulseEvery: number;
  pulseAmt: number;
  breathe: number;
}

export const ENERGY: Record<string, EnergyFeel> = {
  resting: { speed: 0.025, warp: 0.6, bright: 0.74, edgeAmp: 0, glowAmt: 0.34, spin: 0, swirl: 0, pulseEvery: 0, pulseAmt: 0, breathe: 0.6 },
  calm: { speed: 0.1, warp: 1.1, bright: 0.95, edgeAmp: 0.01, glowAmt: 0.55, spin: 0.03, swirl: 0, pulseEvery: 0, pulseAmt: 0, breathe: 0.25 },
  lively: { speed: 0.28, warp: 1.6, bright: 1.05, edgeAmp: 0.03, glowAmt: 0.72, spin: 0.32, swirl: 1.4, pulseEvery: 4, pulseAmt: 0.22, breathe: 0 },
  bright: { speed: 0.6, warp: 2.3, bright: 1.22, edgeAmp: 0.045, glowAmt: 1, spin: 0.8, swirl: 2.6, pulseEvery: 2, pulseAmt: 0.35, breathe: 0 },
};

const VS = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
const FS = `precision highp float;
uniform vec2 res;
uniform float seed, t, speed, warp, bright, edgeAmp, glowAmt, twist, spin, swirl, pulseEvery, pulseAmt, breathe;
uniform vec3 ca, cb;
float h(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .55; mat2 m = mat2(1.3, .9, -.9, 1.3); for (int i = 0; i < 3; i++){ v += a*n(p); p = m*p; a *= .45; } return v / .9; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
void main(){
  vec2 p = (gl_FragCoord.xy - .5*res) / res.y;
  float R = .25, r = length(p);
  vec2 dir = r > 0. ? p / r : vec2(1, 0);
  float T = t * speed;
  float e = R * (1. + edgeAmp * (n(dir*1.8 + vec2(T*1.5, -T)) - .5) * 2.);
  float rr = clamp(r/R, 0., 1.);
  float ang = t*spin + swirl*sin(t*.55)*(1. - rr)*(1. - rr) + twist*(1. - rr);
  vec2 q0 = rot(ang) * (p / R) + vec2(seed, seed*.7);
  vec2 a1 = vec2(fbm(q0*.7 + vec2(0., T)), fbm(q0*.7 + vec2(5.2, 1.3) - vec2(T*.8, 0.)));
  vec2 p2 = q0 + warp*.7*(a1 - .5);
  float m1 = fbm(p2*.95 + vec2(T*.5, -T*.3)), m2 = fbm(p2*.95 + vec2(3.1, 7.7) - vec2(T*.4, T*.25));
  float d = m1 - m2;
  vec3 col = mix(ca, cb, smoothstep(-.24, .24, d));
  vec3 warm = mix(mix(ca, cb, .5), vec3(1., .96, .9), .55);
  col = mix(col, warm, (1. - smoothstep(0., .16, abs(d))) * .22);
  col *= bright * (.86 + .28*(m1 + m2 - .9));
  float ph = pulseEvery > 0. ? fract(t / pulseEvery) : 2.;
  float wave = exp(-pow((rr - ph*1.3) / .26, 2.)) * (1. - ph) * (1. - ph);
  col += warm * wave * pulseAmt;
  float inside = smoothstep(e, e - R*.42, r);
  float g = exp(-max(r - e*.7, 0.) * 6.5) * glowAmt * (1. - breathe*.5 + breathe*.5*sin(t*.7));
  vec3 gcol = mix(cb, ca, .35);
  float ga = g * .85 * (1. - inside) * smoothstep(.5, .36, r);
  gl_FragColor = vec4(col*inside + gcol*ga, max(inside, ga));
}`;

const UNIFORMS = ["res", "seed", "t", "speed", "warp", "bright", "edgeAmp", "glowAmt", "twist", "spin", "swirl", "pulseEvery", "pulseAmt", "breathe", "ca", "cb"] as const;
const FEEL_KEYS = ["speed", "warp", "bright", "edgeAmp", "glowAmt", "spin", "swirl", "pulseEvery", "pulseAmt", "breathe"] as const;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const clock = () => performance.now() / 1000;

/** One orb on one canvas. Throws when the browser can't draw WebGL (the page falls back to a still light). */
export class LiquidOrb {
  private gl: WebGLRenderingContext;
  private u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private from: [Rgb, Rgb];
  private to: [Rgb, Rgb];
  private changedAt = -99;
  private energy = "calm";
  private lastDraw = 0;
  readonly seed = Math.random() * 20;
  visible = true;

  constructor(
    private canvas: HTMLCanvasElement,
    colors: readonly string[],
    energy: string | null,
  ) {
    const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("No WebGL");
    this.gl = gl;
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(UNIFORMS.map((k) => [k, gl.getUniformLocation(prog, k)])) as LiquidOrb["u"];
    this.from = this.to = orbPair(colors);
    this.energy = energy && ENERGY[energy] ? energy : "calm";
  }

  get moving(): boolean {
    return !reduced();
  }

  /** New colours or energy. A change of colour fades across and turns the light once. */
  set(colors: readonly string[], energy: string | null): void {
    const next = orbPair(colors);
    const t = clock();
    if (next.flat().join() !== this.to.flat().join()) {
      this.from = this.colours(t);
      this.to = next;
      this.changedAt = reduced() ? -99 : t;
    }
    this.energy = energy && ENERGY[energy] ? energy : "calm";
    this.draw(t, true);
  }

  private colours(t: number): [Rgb, Rgb] {
    const k = Math.min(1, Math.max(0, (t - this.changedAt) / 1.6));
    const s = k * k * (3 - 2 * k);
    const mix = (x: Rgb, y: Rgb) => x.map((v, i) => v + (y[i]! - v) * s) as Rgb;
    return [mix(this.from[0], this.to[0]), mix(this.from[1], this.to[1])];
  }

  draw(now: number, force = false): void {
    const still = reduced();
    // Resting and calm move slowly: 30 frames a second is plenty, and kinder to a phone's battery.
    if (!force && !still && this.energy !== "lively" && this.energy !== "bright" && now - this.lastDraw < 1 / 30) return;
    this.lastDraw = now;
    const gl = this.gl;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(2, Math.round(this.canvas.clientWidth * dpr));
    if (this.canvas.width !== w) this.canvas.width = this.canvas.height = w;
    gl.viewport(0, 0, w, w);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const feel = ENERGY[this.energy]!;
    const t = still ? 7 : now;
    const [a, b] = still ? this.to : this.colours(now);
    const since = now - this.changedAt;
    gl.uniform2f(this.u.res, w, w);
    gl.uniform1f(this.u.seed, this.seed);
    gl.uniform1f(this.u.t, t + 40);
    for (const k of FEEL_KEYS) gl.uniform1f(this.u[k], feel[k]);
    gl.uniform1f(this.u.twist, !still && since >= 0 && since < 4 ? 7 * Math.sin((Math.min(1, since / 2.2) * Math.PI) / 2) * Math.exp(-since * 0.9) : 0);
    gl.uniform3fv(this.u.ca, a);
    gl.uniform3fv(this.u.cb, b);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy(): void {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

// One loop draws every orb on the page, only while it's on screen and only when motion is allowed.
const live = new Set<LiquidOrb>();
let frame = 0;
function tick(): void {
  frame = 0;
  if (reduced()) return;
  const now = clock();
  for (const o of live) if (o.visible) o.draw(now);
  if (live.size) frame = requestAnimationFrame(tick);
}
export function startOrb(o: LiquidOrb): () => void {
  live.add(o);
  o.draw(clock(), true);
  if (!frame && !reduced()) frame = requestAnimationFrame(tick);
  return () => {
    live.delete(o);
    if (!live.size && frame) cancelAnimationFrame(frame), (frame = 0);
  };
}
if (typeof matchMedia === "function") {
  // Turning Reduce Motion on or off: redraw still, or start moving again.
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => {
    for (const o of live) o.draw(clock(), true);
    if (!reduced() && !frame && live.size) frame = requestAnimationFrame(tick);
  });
}
