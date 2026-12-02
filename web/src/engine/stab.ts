// Camera-shake tracking and removal. Mirrors research/tally_ref/stab.py exactly.
// track: per-frame global translation relative to the median of the first 10 s (inverse-compositional
// Lucas-Kanade with gain/bias compensation, half resolution then full, warm-started from the previous frame).
// shift: dst(x, y) = img(x + dx, y + dy), separable Keys cubic (a = -0.5), edge pixels replicated.
import { frameMedian, median } from './dsp';

type F64 = Float64Array;
const K5 = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
const MARGIN = 6;

export interface Img { d: F64; H: number; W: number }

export function smooth(src: ArrayLike<number>, H: number, W: number): Img {
  const h = new Float64Array(H * W), o = new Float64Array(H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = 0; k < 5; k++) s += K5[k] * src[y * W + Math.min(W - 1, Math.max(0, x + k - 2))];
      h[y * W + x] = s;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = 0; k < 5; k++) s += K5[k] * h[Math.min(H - 1, Math.max(0, y + k - 2)) * W + x];
      o[y * W + x] = s;
    }
  }
  return { d: o, H, W };
}

export function down2(a: Img): Img {
  const H = a.H >> 1, W = a.W >> 1, o = new Float64Array(H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = 2 * y * a.W + 2 * x;
      o[y * W + x] = 0.25 * (a.d[i] + a.d[i + a.W] + a.d[i + 1] + a.d[i + a.W + 1]);
    }
  }
  return { d: o, H, W };
}

function cubicW(t: number): number[] {
  const a = -0.5;
  return [1 + t, t, 1 - t, 2 - t].map((x) =>
    x <= 1 ? (a + 2) * x ** 3 - (a + 3) * x ** 2 + 1 : a * x ** 3 - 5 * a * x ** 2 + 8 * a * x - 4 * a);
}

export function shift(a: Img, dx: number, dy: number): Img {
  if (dx === 0 && dy === 0) return a;
  const { H, W } = a;
  const ix = Math.floor(dx), iy = Math.floor(dy);
  const wx = cubicW(dx - ix), wy = cubicW(dy - iy);
  const h = new Float64Array(H * W), o = new Float64Array(H * W);
  const xs: number[][] = [0, 1, 2, 3].map((k) => Array.from({ length: W }, (_, x) => Math.min(W - 1, Math.max(0, x + ix + k - 1))));
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = 0; x < W; x++) {
      h[r + x] = wx[0] * a.d[r + xs[0][x]] + wx[1] * a.d[r + xs[1][x]] + wx[2] * a.d[r + xs[2][x]] + wx[3] * a.d[r + xs[3][x]];
    }
  }
  for (let y = 0; y < H; y++) {
    const r = [0, 1, 2, 3].map((k) => Math.min(H - 1, Math.max(0, y + iy + k - 1)) * W);
    for (let x = 0; x < W; x++) {
      o[y * W + x] = wy[0] * h[r[0] + x] + wy[1] * h[r[1] + x] + wy[2] * h[r[2] + x] + wy[3] * h[r[3] + x];
    }
  }
  return { d: o, H, W };
}

function inv4(M: number[][]): number[][] {
  const n = 4, A = M.map((r, i) => [...r, ...[0, 1, 2, 3].map((j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const v = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= v;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f !== 0) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((r) => r.slice(n));
}

class Level {
  R: Img; gx: F64; gy: F64; idx: number[]; Hinv: number[][];
  constructor(R: Img) {
    this.R = R;
    const { H, W, d } = R;
    this.gx = new Float64Array(H * W); this.gy = new Float64Array(H * W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        this.gy[i] = y === 0 ? d[i + W] - d[i] : y === H - 1 ? d[i] - d[i - W] : 0.5 * (d[i + W] - d[i - W]);
        this.gx[i] = x === 0 ? d[i + 1] - d[i] : x === W - 1 ? d[i] - d[i - 1] : 0.5 * (d[i + 1] - d[i - 1]);
      }
    }
    this.idx = [];
    for (let y = MARGIN; y < H - MARGIN; y++) for (let x = MARGIN; x < W - MARGIN; x++) this.idx.push(y * W + x);
    const JtJ = [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
    for (const i of this.idx) {
      const j = [this.gx[i], this.gy[i], d[i], 1];
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) JtJ[a][b] += j[a] * j[b];
    }
    for (let a = 0; a < 4; a++) JtJ[a][a] += 1e-6;
    this.Hinv = inv4(JtJ);
  }

  solve(I: Img, d0: [number, number], iters: number, eps: number): [number, number] {
    let dx = d0[0], dy = d0[1];
    const R = this.R.d;
    for (let it = 0; it < iters; it++) {
      const w = shift(I, dx, dy).d;
      const g = [0, 0, 0, 0];
      for (const i of this.idx) {
        const e = w[i] - R[i];
        g[0] += this.gx[i] * e; g[1] += this.gy[i] * e; g[2] += R[i] * e; g[3] += e;
      }
      const ddx = this.Hinv[0][0] * g[0] + this.Hinv[0][1] * g[1] + this.Hinv[0][2] * g[2] + this.Hinv[0][3] * g[3];
      const ddy = this.Hinv[1][0] * g[0] + this.Hinv[1][1] * g[1] + this.Hinv[1][2] * g[2] + this.Hinv[1][3] * g[3];
      dx -= ddx; dy -= ddy;
      if (Math.max(Math.abs(ddx), Math.abs(ddy)) < eps) break;
    }
    return [dx, dy];
  }
}

/** Incremental tracker: give it the reference frames once, then frames in order. */
export class ShakeTracker {
  private fine: Level; private coarse: Level; private d: [number, number] = [0, 0];
  readonly maxShift: number; readonly iters: number; readonly eps: number; readonly k: number;
  /** half = true (stab = 2, shipped): pyramid at 1/4 and 1/2 resolution, result doubled. */
  constructor(refFrames: Float32Array[], H: number, W: number, half = false, maxShift = 40, iters = 20, eps = 1e-3) {
    const n = refFrames.length, R = new Float64Array(H * W), col = new Float64Array(n);
    for (let i = 0; i < H * W; i++) {
      for (let t = 0; t < n; t++) col[t] = refFrames[t][i];
      R[i] = Math.fround(frameMedian(col));  // numpy keeps the float32 median
    }
    this.k = half ? 2 : 1;
    const Rs = half ? down2(smooth(R, H, W)) : smooth(R, H, W);
    this.fine = new Level(Rs); this.coarse = new Level(down2(Rs));
    this.maxShift = maxShift; this.iters = iters; this.eps = eps;
  }

  next(frame: Float32Array, H: number, W: number): [number, number] {
    const k = this.k;
    const I = k === 2 ? down2(smooth(frame, H, W)) : smooth(frame, H, W);
    const c = this.coarse.solve(down2(I), [this.d[0] / (2 * k), this.d[1] / (2 * k)], this.iters, this.eps / (2 * k));
    const f = this.fine.solve(I, [c[0] * 2, c[1] * 2], this.iters, this.eps / k);
    let d: [number, number] = [f[0] * k, f[1] * k];
    if (!Number.isFinite(d[0]) || !Number.isFinite(d[1]) || Math.max(Math.abs(d[0]), Math.abs(d[1])) > this.maxShift) d = [0, 0];
    this.d = d;
    return d;
  }
}

export function warpFrame(frame: Float32Array, H: number, W: number, d: [number, number]): Float32Array {
  return Float32Array.from(shift({ d: Float64Array.from(frame), H, W }, d[0], d[1]).d);
}

/** Robust spread (px) of a shift track: 1.4826 x median absolute deviation, worst axis. */
export function trackCamera(frames: Float32Array[], H: number, W: number, halfResolution: boolean) {
  const tracker = new ShakeTracker(frames.slice(0, Math.min(frames.length, 100)), H, W, halfResolution);
  return frames.map((frame) => tracker.next(frame, H, W));
}

export function cameraSpread(sh: [number, number][]): number {
  let best = 0;
  for (const ax of [0, 1]) {
    const v = sh.map((s) => s[ax]);
    const m = median(v);
    best = Math.max(best, 1.4826 * median(v.map((x) => Math.abs(x - m))));
  }
  return best;
}
