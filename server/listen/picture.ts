import zlib from "node:zlib";
import { Fft, hann, SAMPLE_RATE } from "./dsp.js";

// A picture of a sound, for Claude to look at: the waveform on top, a mel spectrogram (0 to
// 8 kHz, low notes at the bottom) in the middle, and a chromagram (pitch classes C to B, C at
// the bottom) below. Time runs left to right across the whole file. Written as a PNG by hand.

export const PICTURE_LAYOUT =
  "top: waveform; middle: mel spectrogram from 0 Hz (bottom) to 8 kHz (top), brighter is louder; bottom: chromagram, the 12 pitch classes from C (bottom) to B (top). Time runs left to right over the whole file.";

const WIDTH = 1200;
const WAVE_H = 110;
const SPEC_H = 300;
const CHROMA_ROW = 9;
const CHROMA_H = CHROMA_ROW * 12;
const GAP = 4;
const HEIGHT = WAVE_H + GAP + SPEC_H + GAP + CHROMA_H;
const FFT_SIZE = 1024;
const FRAMES_PER_COLUMN = 6;
const BG: Rgb = [14, 12, 22];
const WAVE: Rgb = [242, 180, 120];

type Rgb = [number, number, number];

// Magma, roughly: dark purple to pale yellow.
const STOPS: Rgb[] = [[0, 0, 4], [59, 15, 112], [140, 41, 129], [222, 73, 104], [254, 159, 109], [252, 253, 191]];
function color(t: number): Rgb {
  const x = Math.min(1, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = STOPS[i]!;
  const b = STOPS[i + 1]!;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const fromMel = (m: number) => 700 * (10 ** (m / 2595) - 1);

/** Draw 16 kHz mono audio as a PNG. */
export function drawPicture(wave: Float32Array): Buffer {
  const px = new Uint8Array(WIDTH * HEIGHT * 3);
  const put = (x: number, y: number, c: Rgb) => {
    const o = (y * WIDTH + x) * 3;
    px[o] = c[0];
    px[o + 1] = c[1];
    px[o + 2] = c[2];
  };
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) put(x, y, BG);

  const n = wave.length;
  const perCol = n / WIDTH;

  // Waveform: each column's lowest and highest sample.
  let loudest = 1e-9;
  for (let i = 0; i < n; i++) loudest = Math.max(loudest, Math.abs(wave[i]!));
  const mid = WAVE_H / 2;
  for (let x = 0; x < WIDTH; x++) {
    const a = Math.floor(x * perCol);
    const b = Math.max(a + 1, Math.floor((x + 1) * perCol));
    let lo = 0;
    let hi = 0;
    for (let i = a; i < Math.min(b, n); i++) {
      const v = wave[i]! / loudest;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const top = Math.round(mid - hi * (mid - 4));
    const bottom = Math.round(mid - lo * (mid - 4));
    for (let y = Math.min(top, mid); y <= Math.max(bottom, mid); y++) put(x, y, WAVE);
  }

  // Spectrogram and chroma: a few FFT frames averaged per column.
  const fft = new Fft(FFT_SIZE);
  const window = hann(FFT_SIZE, true);
  const bins = FFT_SIZE / 2 + 1;
  const mag = new Float64Array(bins);
  const hz = (k: number) => (k * SAMPLE_RATE) / FFT_SIZE;
  // Which FFT bins make each spectrogram row (mel spaced) and each pitch class.
  const rowBins: [number, number][] = [];
  const top = mel(SAMPLE_RATE / 2);
  for (let r = 0; r < SPEC_H; r++) {
    const f0 = fromMel((top * r) / SPEC_H);
    const f1 = fromMel((top * (r + 1)) / SPEC_H);
    const k0 = Math.floor((f0 * FFT_SIZE) / SAMPLE_RATE);
    rowBins.push([k0, Math.max(k0 + 1, Math.ceil((f1 * FFT_SIZE) / SAMPLE_RATE))]);
  }
  const pitch = Array.from({ length: bins }, (_, k) => {
    const f = hz(k);
    return f >= 27.5 && f <= 5000 ? (((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12) : -1;
  });
  const spec: Float64Array[] = [];
  const chroma: Float64Array[] = [];
  for (let x = 0; x < WIDTH; x++) {
    const col = new Float64Array(bins);
    for (let s = 0; s < FRAMES_PER_COLUMN; s++) {
      const centre = Math.floor((x + (s + 0.5) / FRAMES_PER_COLUMN) * perCol);
      const start = Math.max(0, Math.min(n - FFT_SIZE, centre - FFT_SIZE / 2));
      fft.magnitude(wave, mag, start, FFT_SIZE, window);
      for (let k = 0; k < bins; k++) col[k] += mag[k]! / FRAMES_PER_COLUMN;
    }
    const rows = new Float64Array(SPEC_H);
    rowBins.forEach(([k0, k1], r) => {
      let peak = 0;
      for (let k = k0; k < Math.min(k1, bins); k++) peak = Math.max(peak, col[k]!);
      rows[r] = 20 * Math.log10(peak + 1e-9);
    });
    spec.push(rows);
    const c = new Float64Array(12);
    for (let k = 0; k < bins; k++) if (pitch[k]! >= 0) c[pitch[k]!] += col[k]! * col[k]!;
    chroma.push(c);
  }
  let maxDb = -Infinity;
  for (const rows of spec) for (const v of rows) maxDb = Math.max(maxDb, v);
  const specTop = WAVE_H + GAP;
  spec.forEach((rows, x) => {
    for (let r = 0; r < SPEC_H; r++) put(x, specTop + SPEC_H - 1 - r, color((rows[r]! - (maxDb - 80)) / 80));
  });
  const chromaTop = specTop + SPEC_H + GAP;
  chroma.forEach((c, x) => {
    const peak = Math.max(...c);
    for (let p = 0; p < 12; p++) {
      const col = color(peak > 0 ? c[p]! / peak : 0);
      for (let y = 0; y < CHROMA_ROW; y++) put(x, chromaTop + (11 - p) * CHROMA_ROW + y, col);
    }
  });
  return png(WIDTH, HEIGHT, px);
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An 8-bit RGB PNG. */
export function png(width: number, height: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
