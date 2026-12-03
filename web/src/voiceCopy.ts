// The page's own copy of a voice message, kept next to the browser's recording.
//
// Some iPhones cut the browser's recording short: Safari on iOS 26 wrote MP4 files that held only
// the first part of what was said (WebKit bug 299164), and a voice message came out at 6 seconds
// while the person went on talking. So while it records, Resonant also keeps the plain sound from
// the microphone (16 kHz, one channel, what the speech models hear anyway). When it stops, it
// checks how long the browser's file really plays; if that's well short of what was recorded, it
// sends its own copy instead, as a WAV.

/** The copy's sample rate: what the speech models hear. */
export const COPY_RATE = 16_000;
/** A copy sent in place of the recording stays under the 15 MB audio limit, with room to spare. */
export const COPY_MAX_BYTES = 14.5 * 1024 * 1024;
const WAV_HEADER = 44;

/** Sound from the microphone, brought down to `rate` as it comes in and kept as 16-bit samples. */
export class PcmCopy {
  private chunks: Int16Array[] = [];
  private length = 0;
  private acc = 0;
  private n = 0;
  private seen = 0;
  private made = 0;
  private loudest = 0;
  private readonly step: number;

  constructor(
    from: number,
    readonly rate = COPY_RATE,
    private readonly maxSeconds = 15 * 60,
  ) {
    this.step = from / rate;
  }

  /** Whether the microphone sent any sound at all: an iPhone whose microphone is held elsewhere sends pure silence. */
  get heardAnything(): boolean {
    return this.loudest >= 2;
  }

  /** Seconds of sound kept so far. */
  get seconds(): number {
    return this.length / this.rate;
  }

  /** More sound, at the rate given to the constructor. Each new sample is the average of the ones it stands for. */
  push(input: Float32Array): void {
    if (this.length >= this.maxSeconds * this.rate) return;
    const out = new Int16Array(Math.ceil(input.length / this.step) + 1);
    let k = 0;
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i]!;
      this.n++;
      this.seen++;
      if (this.seen >= (this.made + 1) * this.step) {
        const v = toInt16(this.acc / this.n);
        if (Math.abs(v) > this.loudest) this.loudest = Math.abs(v);
        out[k++] = v;
        this.made++;
        this.acc = 0;
        this.n = 0;
      }
    }
    if (k) {
      this.chunks.push(out.subarray(0, k));
      this.length += k;
    }
  }

  /** All of it in one piece. */
  samples(): Int16Array {
    const all = new Int16Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      all.set(c, at);
      at += c.length;
    }
    return all;
  }
}

const toInt16 = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff);

/** The highest rate (whole kHz, 8 at the least) at which `seconds` of sound fits under the limit. */
export function fitRate(seconds: number, max = COPY_MAX_BYTES): number {
  const most = Math.floor((max - WAV_HEADER) / 2 / Math.max(seconds, 0.001));
  return Math.max(8_000, Math.min(COPY_RATE, Math.floor(most / 1000) * 1000));
}

/** Samples at one rate brought down to a lower one. */
export function resample(samples: Int16Array, from: number, to: number): Int16Array {
  if (to >= from) return samples;
  const step = from / to;
  const out = new Int16Array(Math.floor(samples.length / step));
  for (let k = 0; k < out.length; k++) {
    const a = Math.floor(k * step);
    const b = Math.max(a + 1, Math.floor((k + 1) * step));
    let sum = 0;
    for (let i = a; i < b; i++) sum += samples[i]!;
    out[k] = Math.round(sum / (b - a));
  }
  return out;
}

/** A mono 16-bit WAV file. */
export function wavOf(samples: Int16Array, rate: number): Blob {
  const buf = new ArrayBuffer(WAV_HEADER + samples.length * 2);
  const v = new DataView(buf);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // one channel
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, samples.length * 2, true);
  new Int16Array(buf, WAV_HEADER).set(samples);
  return new Blob([buf], { type: "audio/wav" });
}

/** The copy as a WAV that fits under the audio limit (a long one at a lower rate). */
export function copyAsWav(copy: PcmCopy): Blob {
  const rate = fitRate(copy.seconds);
  return wavOf(resample(copy.samples(), copy.rate, rate), rate);
}

/**
 * How long a recording really plays, by decoding it (its own idea of its length can be wrong when
 * the file is cut short). Decoded at a low rate to save memory on a phone. Null when it won't
 * decode at all.
 */
export async function playsFor(file: Blob): Promise<number | null> {
  try {
    const Offline =
      window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Offline) return null;
    let ctx: OfflineAudioContext | null = null;
    for (const rate of [8_000, 22_050]) {
      try {
        ctx = new Offline(1, 1, rate);
        break;
      } catch {
        // this browser won't go that low
      }
    }
    if (!ctx) return null;
    const bytes = await file.arrayBuffer();
    const audio = await new Promise<AudioBuffer>((resolve, reject) => {
      // Older Safari only has the callback form.
      const p = ctx!.decodeAudioData(bytes, resolve, reject) as Promise<AudioBuffer> | undefined;
      p?.then(resolve, reject);
    });
    return audio.duration;
  } catch {
    return null;
  }
}

/**
 * Whether the browser's recording is short of what was said. `plays` is how long the file plays
 * (null: it won't decode), `heard` how much sound the copy holds (or the clock, without a copy).
 */
export function cutShort(plays: number | null, heard: number): boolean {
  if (plays === null) return true;
  return heard - plays > Math.max(1.5, heard * 0.1);
}
