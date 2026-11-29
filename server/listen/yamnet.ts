import { File as H5File, Dataset } from "jsfive";
import { MEL_BANDS, PATCH_FRAMES } from "./dsp.js";

// YAMNet (Google, Apache 2.0): MobileNet v1 trained on AudioSet's 521 sound classes. This runs
// its network in plain TypeScript from the original Keras weights (yamnet.h5), with batch norm
// folded into each layer, so nothing beyond Node is needed. It matches hear-music's NumPy port.

const BN_EPSILON = 1e-4;

/** [stride, filters] for YAMNet's 14 layers: one full 3x3 conv, then 13 depthwise-separable. */
const LAYERS: [number, number][] = [
  [2, 32],
  [1, 64], [2, 128], [1, 128], [2, 256], [1, 256], [2, 512],
  [1, 512], [1, 512], [1, 512], [1, 512], [1, 512], [2, 1024], [1, 1024],
];

interface Layer {
  stride: number;
  /** 3x3 kernel per channel, scaled by batch norm: [(i*3+j)*C + c]. */
  spatial: Float32Array;
  spatialShift: Float32Array;
  /** Pointwise C x F, scaled by batch norm (none for the first layer). */
  point: Float32Array | null;
  pointShift: Float32Array | null;
  filters: number;
}

/** TensorFlow "same" padding for a 3x3 kernel: output size and the padding before. */
function same(size: number, stride: number): [number, number] {
  const out = Math.ceil(size / stride);
  const total = Math.max((out - 1) * stride + 3 - size, 0);
  return [out, Math.floor(total / 2)];
}

export class Yamnet {
  private readonly layers: Layer[] = [];
  private readonly denseW: Float32Array;
  private readonly denseB: Float32Array;
  readonly classes: number;

  /** From the bytes of yamnet.h5. */
  constructor(h5: Buffer) {
    const file = new H5File(h5.buffer.slice(h5.byteOffset, h5.byteOffset + h5.byteLength) as ArrayBuffer, "yamnet.h5");
    const get = (p: string): Float32Array => {
      const d = file.get(p);
      if (!(d instanceof Dataset)) throw new Error(`The sound model is missing ${p}.`);
      return Float32Array.from(d.value);
    };
    const bn = (prefix: string): [Float32Array, Float32Array] => {
      const base = `${prefix}/bn/${prefix}/bn`;
      const mean = get(`${base}/moving_mean:0`);
      const variance = get(`${base}/moving_variance:0`);
      const beta = get(`${base}/beta:0`);
      const scale = variance.map((v) => 1 / Math.sqrt(v + BN_EPSILON));
      return [scale, beta.map((b, i) => b - mean[i]! * scale[i]!)];
    };
    LAYERS.forEach(([stride, filters], index) => {
      const name = `layer${index + 1}`;
      if (index === 0) {
        // (3, 3, 1, 32): per output filter, so it is "spatial" over one input channel.
        const k = get(`${name}/conv/${name}/conv/kernel:0`);
        const [scale, shift] = bn(`${name}/conv`);
        this.layers.push({ stride, spatial: k.map((v, i) => v * scale[i % filters]!), spatialShift: shift, point: null, pointShift: null, filters });
        return;
      }
      const dw = get(`${name}/depthwise_conv/${name}/depthwise_conv/depthwise_kernel:0`); // (3, 3, C, 1)
      const [dscale, dshift] = bn(`${name}/depthwise_conv`);
      const channels = dw.length / 9;
      const pw = get(`${name}/pointwise_conv/${name}/pointwise_conv/kernel:0`); // (1, 1, C, F)
      const [pscale, pshift] = bn(`${name}/pointwise_conv`);
      this.layers.push({
        stride,
        spatial: dw.map((v, i) => v * dscale[i % channels]!),
        spatialShift: dshift,
        point: pw.map((v, i) => v * pscale[i % filters]!),
        pointShift: pshift,
        filters,
      });
    });
    this.denseW = get("logits/logits/kernel:0"); // (1024, 521)
    this.denseB = get("logits/logits/bias:0");
    this.classes = this.denseB.length;
  }

  /** One patch (96 x 64 log-mel, time-major) to 521 scores in [0, 1]. */
  scores(patch: Float32Array): Float32Array {
    let h = PATCH_FRAMES;
    let w = MEL_BANDS;
    let c = 1;
    let x = patch;
    for (const layer of this.layers) {
      const [oh, padTop] = same(h, layer.stride);
      const [ow, padLeft] = same(w, layer.stride);
      const first = layer.point === null;
      // The 3x3 step: the first layer maps 1 channel to F filters; the others go channel by channel.
      const sc = first ? layer.filters : c;
      const spatial = new Float32Array(oh * ow * sc);
      for (let y = 0; y < oh; y++) {
        for (let xo = 0; xo < ow; xo++) {
          const o = (y * ow + xo) * sc;
          for (let i = 0; i < 3; i++) {
            const iy = y * layer.stride + i - padTop;
            if (iy < 0 || iy >= h) continue;
            for (let j = 0; j < 3; j++) {
              const ix = xo * layer.stride + j - padLeft;
              if (ix < 0 || ix >= w) continue;
              const k = (i * 3 + j) * sc;
              if (first) {
                const v = x[iy * w + ix]!;
                for (let f = 0; f < sc; f++) spatial[o + f] += v * layer.spatial[k + f]!;
              } else {
                const at = (iy * w + ix) * c;
                for (let ch = 0; ch < sc; ch++) spatial[o + ch] += x[at + ch]! * layer.spatial[k + ch]!;
              }
            }
          }
          for (let ch = 0; ch < sc; ch++) {
            const v = spatial[o + ch]! + layer.spatialShift[ch]!;
            spatial[o + ch] = v > 0 ? v : 0;
          }
        }
      }
      h = oh;
      w = ow;
      if (first) {
        x = spatial;
        c = sc;
        continue;
      }
      // The 1x1 step: every pixel's channels through a C x F matrix.
      const f = layer.filters;
      const point = layer.point!;
      const out = new Float32Array(h * w * f);
      for (let p = 0; p < h * w; p++) {
        const o = p * f;
        out.set(layer.pointShift!, o);
        const at = p * c;
        for (let ch = 0; ch < c; ch++) {
          const a = spatial[at + ch]!;
          if (a === 0) continue;
          const row = ch * f;
          for (let q = 0; q < f; q++) out[o + q] += a * point[row + q]!;
        }
        for (let q = 0; q < f; q++) if (out[o + q]! < 0) out[o + q] = 0;
      }
      x = out;
      c = f;
    }
    // Average over the remaining 3 x 2, then the classifier.
    const emb = new Float64Array(c);
    const pixels = h * w;
    for (let p = 0; p < pixels; p++) for (let ch = 0; ch < c; ch++) emb[ch] += x[p * c + ch]!;
    const out = new Float32Array(this.classes);
    for (let k = 0; k < this.classes; k++) out[k] = this.denseB[k]!;
    for (let ch = 0; ch < c; ch++) {
      const a = emb[ch]! / pixels;
      if (a === 0) continue;
      const row = ch * this.classes;
      for (let k = 0; k < this.classes; k++) out[k] += a * this.denseW[row + k]!;
    }
    for (let k = 0; k < this.classes; k++) out[k] = 1 / (1 + Math.exp(-out[k]!));
    return out;
  }
}
