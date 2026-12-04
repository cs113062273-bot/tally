import type { Analysis, Params } from './analysis';
import { peripheralMotion } from './motionEvidence';

export interface MotionField {
  rows: number;
  columns: number;
  frames: number;
  fs: number;
  x: Float32Array;
  y: Float32Array;
  support: Float32Array;
  margins: Float64Array[];
}

/** Signed Lucas–Kanade displacement after removing an edge-derived similarity field. */
export function previewField(a: Analysis, weights: Float32Array, p: Params, amplify: boolean): MotionField | null {
  const margins = peripheralMotion(a);
  if (!margins.length || a.T < 20 * p.fs) return null;
  const rows = Math.ceil(a.gh / 2), columns = Math.ceil(a.gw / 2), cells = rows * columns;
  const blocks = a.gh * a.gw;
  const [u, v, expand, rotate] = margins;
  const support = new Float32Array(cells);
  const x = new Float32Array(a.T * cells), y = new Float32Array(x.length);
  if (amplify) for (let row = 1; row < a.gh - 1; row++) for (let col = 1; col < a.gw - 1; col++) {
    const block = row * a.gw + col;
    const evidence = Math.max(0, (weights[block] - .52) / .48);
    if (!evidence) continue;
    const tile = Math.floor(row / 2) * columns + Math.floor(col / 2);
    support[tile] += evidence / 4;
    const dx = 2 * col / (a.gw - 1) - 1, dy = 2 * row / (a.gh - 1) - 1;
    for (let t = 0; t < a.T; t++) {
      x[t * cells + tile] += evidence * (a.X[block * a.T + t] - u[t] - dx * expand[t] + dy * rotate[t]) / 4;
      y[t * cells + tile] += evidence * (a.X[(blocks + block) * a.T + t] - v[t] - dy * expand[t] - dx * rotate[t]) / 4;
    }
  }
  return { rows, columns, frames: a.T, fs: p.fs, x, y, support, margins };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, portion: number) => a + (b - a) * portion;

export function warpPreview(source: ArrayLike<number>, target: Uint8ClampedArray | Float32Array,
  W: number, H: number, channels: number, field: MotionField, seconds: number, gain: number, steady: boolean) {
  const { rows, columns, frames, margins } = field;
  const time = clamp(seconds * field.fs, 0, frames - 1);
  const start = Math.floor(time), next = Math.min(frames - 1, start + 1), fraction = time - start;
  const cells = rows * columns;
  const frameX = new Float32Array(cells), frameY = new Float32Array(cells);
  for (let cell = 0; cell < cells; cell++) {
    frameX[cell] = mix(field.x[start * cells + cell], field.x[next * cells + cell], fraction);
    frameY[cell] = mix(field.y[start * cells + cell], field.y[next * cells + cell], fraction);
  }
  const [tx, ty, expansion, rotation] = steady ? margins.map(axis => mix(axis[start], axis[next], fraction)) : [0, 0, 0, 0];
  const extra = clamp(gain - 1, 0, 2);
  const sampleField = (values: Float32Array, a: number, b: number, c: number, d: number, fx: number, fy: number) =>
    mix(mix(values[a], values[b], fx), mix(values[c], values[d], fx), fy);
  for (let py = 0; py < H; py++) {
    const ny = py / (H - 1), gy = clamp(ny * rows - .5, 0, rows - 1);
    const top = Math.floor(gy), bot = Math.min(rows - 1, top + 1), fy = gy - top;
    const dy = 2 * ny - 1;
    for (let px = 0; px < W; px++) {
      const nx = px / (W - 1), gx = clamp(nx * columns - .5, 0, columns - 1);
      const left = Math.floor(gx), right = Math.min(columns - 1, left + 1), fx = gx - left;
      const a = top * columns + left, b = top * columns + right, c = bot * columns + left, d = bot * columns + right;
      const dx = 2 * nx - 1;
      const u = tx + expansion * dx - rotation * dy - extra * sampleField(frameX, a, b, c, d, fx, fy);
      const v = ty + expansion * dy + rotation * dx - extra * sampleField(frameY, a, b, c, d, fx, fy);
      const sx = clamp(px + clamp(u, -6, 6), 0, W - 1), sy = clamp(py + clamp(v, -6, 6), 0, H - 1);
      const ix = Math.floor(sx), iy = Math.floor(sy), jx = Math.min(W - 1, ix + 1), jy = Math.min(H - 1, iy + 1);
      for (let ch = 0; ch < channels; ch++) {
        target[(py * W + px) * channels + ch] = mix(
          mix(source[(iy * W + ix) * channels + ch], source[(iy * W + jx) * channels + ch], sx - ix),
          mix(source[(jy * W + ix) * channels + ch], source[(jy * W + jx) * channels + ch], sx - ix), sy - iy);
      }
    }
  }
}
