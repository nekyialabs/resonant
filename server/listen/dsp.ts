// Signal processing for listening: an FFT, YAMNet's log-mel front end (matching its TensorFlow
// version), and the tempo and key guesses hear-music makes for music. Plain TypeScript.

export const SAMPLE_RATE = 16000;
const STFT_WINDOW = 400; // 25 ms
const STFT_HOP = 160; // 10 ms
const FFT_LENGTH = 512;
export const MEL_BANDS = 64;
const MEL_MIN_HZ = 125;
const MEL_MAX_HZ = 7500;
const LOG_OFFSET = 0.001;
export const PATCH_FRAMES = 96; // 0.96 s
const PATCH_HOP_FRAMES = 48; // 0.48 s
export const PATCH_SECONDS = 0.96;
export const PATCH_HOP_SECONDS = 0.48;

/** A real FFT of one power-of-two size, giving magnitudes of bins 0..n/2. */
export class Fft {
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(readonly n: number) {
    if (n & (n - 1)) throw new Error("FFT size must be a power of two");
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
  }

  /** |FFT(x)| for bins 0..n/2 into out; x shorter than n is zero padded. */
  magnitude(x: ArrayLike<number>, out: Float64Array, offset = 0, length = x.length, window?: ArrayLike<number>): Float64Array {
    const { n, re, im, rev } = this;
    re.fill(0);
    im.fill(0);
    const m = Math.min(length, n);
    for (let i = 0; i < m; i++) re[rev[i]!] = (x[offset + i] ?? 0) * (window ? window[i]! : 1);
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step]!;
          const wi = this.sin[k * step]!;
          const a = start + k;
          const b = a + half;
          const tr = re[b]! * wr - im[b]! * wi;
          const ti = re[b]! * wi + im[b]! * wr;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
    for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k]!, im[k]!);
    return out;
  }
}

/** Hann window: periodic (TensorFlow's, for YAMNet) or symmetric (NumPy's np.hanning). */
export function hann(n: number, periodic: boolean): Float64Array {
  const w = new Float64Array(n);
  const d = periodic ? n : n - 1;
  for (let i = 0; i < n; i++) w[i] = d > 0 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / d) : 1;
  return w;
}

const hzToMel = (hz: number) => 1127 * Math.log1p(hz / 700);

/** tf.signal.linear_to_mel_weight_matrix(64, 257, 16000, 125, 7500), as rows per FFT bin. */
export function melMatrix(): Float64Array[] {
  const bins = FFT_LENGTH / 2 + 1;
  const lo = hzToMel(MEL_MIN_HZ);
  const hi = hzToMel(MEL_MAX_HZ);
  const edges = Array.from({ length: MEL_BANDS + 2 }, (_, i) => lo + ((hi - lo) * i) / (MEL_BANDS + 1));
  const rows: Float64Array[] = [new Float64Array(MEL_BANDS)];
  for (let k = 1; k < bins; k++) {
    const mel = hzToMel(((SAMPLE_RATE / 2) * k) / (bins - 1));
    const row = new Float64Array(MEL_BANDS);
    for (let m = 0; m < MEL_BANDS; m++) {
      const lower = (mel - edges[m]!) / (edges[m + 1]! - edges[m]!);
      const upper = (edges[m + 2]! - mel) / (edges[m + 2]! - edges[m + 1]!);
      row[m] = Math.max(0, Math.min(lower, upper));
    }
    rows.push(row);
  }
  return rows;
}

/** Zero-pad so there is at least one window and the last hop is complete (as YAMNet does). */
export function padWaveform(wave: Float32Array): Float32Array {
  const min = Math.trunc((PATCH_SECONDS + (STFT_WINDOW - STFT_HOP) / SAMPLE_RATE) * SAMPLE_RATE);
  const hop = Math.trunc(PATCH_HOP_SECONDS * SAMPLE_RATE);
  const n = Math.max(wave.length, min);
  const total = min + Math.ceil((n - min) / hop) * hop;
  if (total === wave.length) return wave;
  const out = new Float32Array(total);
  out.set(wave);
  return out;
}

/** Log-mel frames (frames x 64), YAMNet's features. */
export function logMel(wave16k: Float32Array): Float32Array[] {
  const wave = padWaveform(wave16k);
  const count = 1 + Math.floor((wave.length - STFT_WINDOW) / STFT_HOP);
  const fft = new Fft(FFT_LENGTH);
  const window = hann(STFT_WINDOW, true);
  const mel = melMatrix();
  const mag = new Float64Array(FFT_LENGTH / 2 + 1);
  const frames: Float32Array[] = [];
  for (let f = 0; f < count; f++) {
    fft.magnitude(wave, mag, f * STFT_HOP, STFT_WINDOW, window);
    const row = new Float32Array(MEL_BANDS);
    const acc = new Float64Array(MEL_BANDS);
    for (let k = 1; k < mag.length; k++) {
      const a = mag[k]!;
      if (a === 0) continue;
      const w = mel[k]!;
      for (let m = 0; m < MEL_BANDS; m++) acc[m] += a * w[m]!;
    }
    for (let m = 0; m < MEL_BANDS; m++) row[m] = Math.log(acc[m]! + LOG_OFFSET);
    frames.push(row);
  }
  return frames;
}

/** 0.96 s patches every 0.48 s, each 96 x 64 flattened (time-major), ready for YAMNet. */
export function patches(frames: Float32Array[]): Float32Array[] {
  const out: Float32Array[] = [];
  for (let s = 0; s + PATCH_FRAMES <= frames.length; s += PATCH_HOP_FRAMES) {
    const p = new Float32Array(PATCH_FRAMES * MEL_BANDS);
    for (let t = 0; t < PATCH_FRAMES; t++) p.set(frames[s + t]!, t * MEL_BANDS);
    out.push(p);
  }
  return out;
}

// ---------- tempo and key (hear-music's analysis.py, for 22050 Hz audio) ----------

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function frameStarts(length: number, size: number, hop: number): number[] {
  if (length < size) return [0];
  const starts: number[] = [];
  for (let s = 0; s + size <= length; s += hop) starts.push(s);
  return starts;
}

/** Spectral flux: the sum of rises in log magnitude from one frame to the next. */
export function onsetEnvelope(audio: Float32Array, size = 2048, hop = 512): Float64Array {
  const starts = frameStarts(audio.length, size, hop);
  if (starts.length < 2) return new Float64Array(0);
  const fft = new Fft(size);
  const window = hann(size, false);
  let prev = new Float64Array(size / 2 + 1);
  let cur = new Float64Array(size / 2 + 1);
  const flux = new Float64Array(starts.length - 1);
  starts.forEach((s, i) => {
    fft.magnitude(audio, cur, s, size, window);
    for (let k = 0; k < cur.length; k++) cur[k] = Math.log1p(cur[k]!);
    if (i > 0) {
      let sum = 0;
      for (let k = 0; k < cur.length; k++) {
        const d = cur[k]! - prev[k]!;
        if (d > 0) sum += d;
      }
      flux[i - 1] = sum;
    }
    [prev, cur] = [cur, prev];
  });
  return flux;
}

/** Tempo from the onset envelope's autocorrelation, preferring the fastest strong beat. */
export function estimateTempo(env: Float64Array, rate: number, hop = 512, minBpm = 60, maxBpm = 200): number | null {
  if (env.length < 8) return null;
  let mean = 0;
  for (const v of env) mean += v;
  mean /= env.length;
  const c = env.map((v) => v - mean);
  const frameRate = rate / hop;
  const minLag = Math.max(1, Math.round((60 / maxBpm) * frameRate));
  const maxLag = Math.min(c.length - 1, Math.round((60 / minBpm) * frameRate));
  let zero = 0;
  for (const v of c) zero += v * v;
  if (zero <= 0 || maxLag <= minLag) return null;
  const ac: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < c.length; i++) s += c[i]! * c[i + lag]!;
    ac.push(s);
  }
  const best = Math.max(...ac);
  if (!(best > 0)) return null;
  const lag = ac.findIndex((v) => v >= best * 0.85) + minLag;
  return lag > 0 ? Math.round(((60 * frameRate) / lag) * 100) / 100 : null;
}

/** Energy in each of the 12 pitch classes across the whole file. */
export function chromaVector(audio: Float32Array, rate: number, size = 4096, hop = 2048): number[] {
  const fft = new Fft(size);
  const window = hann(size, false);
  const mag = new Float64Array(size / 2 + 1);
  const pcs: number[] = [];
  for (let k = 0; k <= size / 2; k++) {
    const f = (k * rate) / size;
    pcs.push(f >= 27.5 && f <= 5000 && f > 0 ? (((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12) : -1);
  }
  const chroma = new Array<number>(12).fill(0);
  for (const s of frameStarts(audio.length, size, hop)) {
    fft.magnitude(audio, mag, s, size, window);
    for (let k = 0; k < mag.length; k++) if (pcs[k]! >= 0) chroma[pcs[k]!] += mag[k]!;
  }
  const total = chroma.reduce((a, b) => a + b, 0);
  return total > 0 ? chroma.map((v) => v / total) : chroma;
}

function corr(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : NaN;
}

/** The key whose Krumhansl profile best matches the chroma. */
export function estimateKey(chroma: number[]): { tonic: string; mode: "major" | "minor"; confidence: number } | null {
  if (chroma.length !== 12 || chroma.every((v) => v === 0)) return null;
  let best: { tonic: string; mode: "major" | "minor"; confidence: number } | null = null;
  for (let shift = 0; shift < 12; shift++) {
    const rotated = chroma.map((_, i) => chroma[(i + shift) % 12]!);
    for (const [mode, profile] of [["major", KRUMHANSL_MAJOR], ["minor", KRUMHANSL_MINOR]] as const) {
      const r = corr(rotated, profile);
      if (Number.isFinite(r) && (!best || r > best.confidence)) best = { tonic: NOTE_NAMES[shift]!, mode, confidence: r };
    }
  }
  return best && { ...best, confidence: Math.round(best.confidence * 1000) / 1000 };
}
