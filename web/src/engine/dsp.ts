// Numerical building blocks, written to match the NumPy/SciPy semantics used by the
// Python reference (research/tally_ref). Parity is checked on all 395 benchmark clips.

export type F64 = Float64Array;

// ---------------------------------------------------------------- statistics
export function median(a: ArrayLike<number>): number {
  const s = Float64Array.from(a).sort();
  const n = s.length;
  if (n === 0) return NaN;
  return n % 2 ? s[(n - 1) >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

/** Median of a finite, refillable scratch buffer, without allocation or sorting the entire sample. */
export function frameMedian(a: Float64Array): number {
  const k = a.length >> 1;
  let first = 0, last = a.length - 1;
  while (first < last) {
    const pivot = a[(first + last) >> 1];
    let lo = first, hi = last;
    while (lo <= hi) {
      while (a[lo] < pivot) lo++;
      while (a[hi] > pivot) hi--;
      if (lo <= hi) {
        const value = a[lo]; a[lo++] = a[hi]; a[hi--] = value;
      }
    }
    if (k <= hi) last = hi;
    else if (k >= lo) first = lo;
    else break;
  }
  if (a.length % 2 || k === 0) return a[k];
  let lower = a[0];
  for (let i = 1; i < k; i++) lower = Math.max(lower, a[i]);
  return .5 * (lower + a[k]);
}

export function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

export function std(a: ArrayLike<number>): number {
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
  return Math.sqrt(s / a.length);
}

// ---------------------------------------------------------------- image ops
/** scipy.ndimage.gaussian_filter1d kernel (truncate = 4.0). */
export function gaussKernel(sigma: number): F64 {
  const r = Math.floor(4.0 * sigma + 0.5);
  const k = new Float64Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) {
    k[i + r] = Math.exp(-0.5 * (i * i) / (sigma * sigma));
    s += k[i + r];
  }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** 'reflect' boundary (d c b a | a b c d | d c b a), as scipy.ndimage. */
function reflectIndex(i: number, n: number): number {
  if (n === 1) return 0;
  const p = 2 * n;
  i = ((i % p) + p) % p;
  return i < n ? i : p - 1 - i;
}

/** Separable Gaussian blur of a H x W float image: axis 0 (rows) then axis 1, like scipy. */
export function gaussianBlur(img: Float32Array, H: number, W: number, k: F64, tmp?: Float32Array): Float32Array {
  const r = (k.length - 1) >> 1;
  const t = tmp ?? new Float32Array(H * W);
  const out = new Float32Array(H * W);
  // along y
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = -r; j <= r; j++) s += k[j + r] * img[reflectIndex(y + j, H) * W + x];
      t[y * W + x] = s;
    }
  }
  // along x
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = -r; j <= r; j++) s += k[j + r] * t[row + reflectIndex(x + j, W)];
      out[row + x] = s;
    }
  }
  return out;
}

/** np.gradient(R) -> [d/dy, d/dx] with edge_order = 1. */
export function gradient2d(R: Float32Array, H: number, W: number): [Float32Array, Float32Array] {
  const gy = new Float32Array(H * W);
  const gx = new Float32Array(H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      gy[i] = y === 0 ? R[i + W] - R[i] : y === H - 1 ? R[i] - R[i - W] : 0.5 * (R[i + W] - R[i - W]);
      gx[i] = x === 0 ? R[i + 1] - R[i] : x === W - 1 ? R[i] - R[i - 1] : 0.5 * (R[i + 1] - R[i - 1]);
    }
  }
  return [gy, gx];
}

// ---------------------------------------------------------------- filters
export interface SOS { b: number[][]; a: number[][] } // each section: b0 b1 b2 / 1 a1 a2

/** Butterworth band-pass of order N (digital, bilinear), as scipy.signal.butter(..., output='sos').
 *  Section pairing may differ from scipy; the transfer function is identical. */
export function butterBandpass(N: number, lo: number, hi: number, fs: number): SOS {
  // pre-warp
  const fs2 = 2 * fs;
  const wl = fs2 * Math.tan((Math.PI * lo) / fs);
  const wh = fs2 * Math.tan((Math.PI * hi) / fs);
  const bw = wh - wl;
  const w0 = Math.sqrt(wl * wh);
  // analog low-pass prototype poles
  const protoPoles: [number, number][] = [];
  for (let k = 0; k < N; k++) {
    const th = (Math.PI * (2 * k + 1 + N)) / (2 * N);
    protoPoles.push([Math.cos(th), Math.sin(th)]);
  }
  // lp2bp: each pole p -> roots of s^2 - p*bw*s + w0^2 = 0
  const poles: [number, number][] = [];
  for (const [pr, pi] of protoPoles) {
    const ar = (pr * bw) / 2, ai = (pi * bw) / 2;
    // sqrt(a^2 - w0^2)
    const dr = ar * ar - ai * ai - w0 * w0, di = 2 * ar * ai;
    const mag = Math.sqrt(Math.hypot(dr, di));
    const ang = Math.atan2(di, dr) / 2;
    const sr = mag * Math.cos(ang), si = mag * Math.sin(ang);
    poles.push([ar + sr, ai + si], [ar - sr, ai - si]);
  }
  // analog gain: k = bw^N; N zeros at s=0, N zeros at infinity
  // bilinear transform
  const zp: [number, number][] = poles.map(([r, i]) => {
    const nr = fs2 + r, ni = i, dr2 = fs2 - r, di2 = -i;
    const den = dr2 * dr2 + di2 * di2;
    return [(nr * dr2 + ni * di2) / den, (ni * dr2 - nr * di2) / den];
  });
  // digital zeros: N at z=+1 (from s=0), N at z=-1 (from infinity)
  // gain: k * prod(fs2 - z_s) / prod(fs2 - p_s) where z_s = 0
  let gr = Math.pow(bw, N) * Math.pow(fs2, N), gi = 0;
  for (const [r, i] of poles) {
    const dr2 = fs2 - r, di2 = -i;
    const den = dr2 * dr2 + di2 * di2;
    const nr = (gr * dr2 + gi * di2) / den, ni = (gi * dr2 - gr * di2) / den;
    gr = nr; gi = ni;
  }
  const gain = gr; // imaginary part ~ 0
  // pair complex-conjugate poles into sections, zeros (+1,-1) per section
  const used = new Array(zp.length).fill(false);
  const pairs: [number, number][][] = [];
  for (let i = 0; i < zp.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let best = -1, bd = Infinity;
    for (let j = 0; j < zp.length; j++) {
      if (used[j]) continue;
      const d = Math.hypot(zp[j][0] - zp[i][0], zp[j][1] + zp[i][1]);
      if (d < bd) { bd = d; best = j; }
    }
    used[best] = true;
    pairs.push([zp[i], zp[best]]);
  }
  const b: number[][] = [], a: number[][] = [];
  pairs.forEach((pp, s) => {
    const [p1, p2] = pp;
    // (1 - p1 z^-1)(1 - p2 z^-1)
    a.push([1, -(p1[0] + p2[0]), p1[0] * p2[0] - p1[1] * p2[1]]);
    // zeros +1 and -1: (1 - z^-1)(1 + z^-1) = 1 - z^-2
    const g = s === 0 ? gain : 1;
    b.push([g, 0, -g]);
  });
  return { b, a };
}

function lfilterZi(b: number[], a: number[]): number[] {
  // scipy.signal.lfilter_zi for a 2nd-order section (a[0] = 1):
  // solve (I - companion(a).T) zi = b[1:] - a[1:] * b[0], companion(a).T = [[-a1, 1], [-a2, 0]]
  const M = [[1 + a[1], -1], [a[2], 1]];
  const B = [b[1] - a[1] * b[0], b[2] - a[2] * b[0]];
  const det = M[0][0] * M[1][1] - M[0][1] * M[1][0];
  return [(B[0] * M[1][1] - M[0][1] * B[1]) / det, (M[0][0] * B[1] - B[0] * M[1][0]) / det];
}

function sosfiltZi(sos: SOS): number[][] {
  const zi: number[][] = [];
  let scale = 1;
  for (let s = 0; s < sos.b.length; s++) {
    const b = sos.b[s], a = sos.a[s];
    const z = lfilterZi(b, a);
    zi.push([scale * z[0], scale * z[1]]);
    scale *= (b[0] + b[1] + b[2]) / (a[0] + a[1] + a[2]);
  }
  return zi;
}

function sosfiltInPlace(sos: SOS, x: F64, zi0: number[][] | null, x0: number) {
  for (let s = 0; s < sos.b.length; s++) {
    const [b0, b1, b2] = sos.b[s];
    const [, a1, a2] = sos.a[s];
    let z1 = zi0 ? zi0[s][0] * x0 : 0, z2 = zi0 ? zi0[s][1] * x0 : 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const y = b0 * xi + z1;
      z1 = b1 * xi - a1 * y + z2;
      z2 = b2 * xi - a2 * y;
      x[i] = y;
    }
  }
}

/** scipy.signal.sosfiltfilt with default padtype='odd'. */
export function sosfiltfilt(sos: SOS, x: ArrayLike<number>): F64 {
  const n = x.length;
  let nz0 = 0, nz5 = 0;
  for (let s = 0; s < sos.b.length; s++) {
    if (sos.b[s][2] === 0) nz0++;
    if (sos.a[s][2] === 0) nz5++;
  }
  let padlen = 3 * (2 * sos.b.length + 1 - Math.min(nz0, nz5));
  if (padlen > n - 1) padlen = Math.max(0, n - 1);
  const ext = new Float64Array(n + 2 * padlen);
  for (let i = 0; i < padlen; i++) ext[i] = 2 * x[0] - x[padlen - i];
  for (let i = 0; i < n; i++) ext[padlen + i] = x[i];
  for (let i = 0; i < padlen; i++) ext[padlen + n + i] = 2 * x[n - 1] - x[n - 2 - i];
  const zi = sosfiltZi(sos);
  sosfiltInPlace(sos, ext, zi, ext[0]);
  ext.reverse();
  sosfiltInPlace(sos, ext, zi, ext[0]);
  ext.reverse();
  return ext.slice(padlen, padlen + n);
}

// ---------------------------------------------------------------- FFT
export class RFFT {
  n: number; rev: Uint32Array; cos: F64; sin: F64;
  constructor(n: number) {
    this.n = n;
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
  }
  /** Power |X_k|^2 for k = 0..n/2 of the zero-padded real input. */
  power(x: ArrayLike<number>, out?: F64): F64 {
    const n = this.n;
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < x.length && i < n; i++) re[this.rev[i]] = x[i];
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) {
        for (let j = 0; j < half; j++) {
          const wr = this.cos[j * step], wi = this.sin[j * step];
          const a = s + j, b = a + half;
          const tr = wr * re[b] - wi * im[b];
          const ti = wr * im[b] + wi * re[b];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    const P = out ?? new Float64Array(n / 2 + 1);
    for (let k = 0; k <= n / 2; k++) P[k] = re[k] * re[k] + im[k] * im[k];
    return P;
  }
}

export function hanning(T: number): F64 {
  const w = new Float64Array(T);
  if (T === 1) { w[0] = 1; return w; }
  for (let i = 0; i < T; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (T - 1));
  return w;
}

export function bartlett(M: number): F64 {
  const w = new Float64Array(M);
  for (let n = 0; n < M; n++) w[n] = (2 / (M - 1)) * ((M - 1) / 2 - Math.abs(n - (M - 1) / 2));
  return w;
}

// ---------------------------------------------------------------- peaks
/** scipy.signal.find_peaks(x, prominence=p, distance=d). Returns sorted peak indices. */
export function findPeaks(x: ArrayLike<number>, prominence: number, distance: number): number[] {
  const n = x.length;
  // _local_maxima_1d (plateaus -> midpoint)
  const peaks: number[] = [];
  let i = 1;
  const iMax = n - 1;
  while (i < iMax) {
    if (x[i - 1] < x[i]) {
      let ia = i + 1;
      while (ia < iMax && x[ia] === x[i]) ia++;
      if (x[ia] < x[i]) {
        peaks.push((i + ia - 1) >> 1);
        i = ia;
      }
    }
    i++;
  }
  // _select_by_peak_distance
  const keep = new Array(peaks.length).fill(true);
  if (distance > 1 && peaks.length) {
    const order = peaks.map((_, k) => k).sort((p, q) => x[peaks[p]] - x[peaks[q]] || p - q);
    const d = Math.ceil(distance);
    for (let oi = order.length - 1; oi >= 0; oi--) {
      const j = order[oi];
      if (!keep[j]) continue;
      let k = j - 1;
      while (k >= 0 && peaks[j] - peaks[k] < d) { keep[k] = false; k--; }
      k = j + 1;
      while (k < peaks.length && peaks[k] - peaks[j] < d) { keep[k] = false; k++; }
    }
  }
  let sel = peaks.filter((_, k) => keep[k]);
  // _peak_prominences (wlen = None)
  if (prominence > 0) {
    sel = sel.filter((p) => {
      const iMin = 0, iMaxw = n - 1;
      let li = p, lmin = x[p];
      for (let k = p; k >= iMin; k--) { if (x[k] > x[p]) break; if (x[k] < lmin) { lmin = x[k]; li = k; } }
      let ri = p, rmin = x[p];
      for (let k = p; k <= iMaxw; k++) { if (x[k] > x[p]) break; if (x[k] < rmin) { rmin = x[k]; ri = k; } }
      void li; void ri;
      return x[p] - Math.max(lmin, rmin) >= prominence;
    });
  }
  return sel;
}

export function interp(xq: number, xp: ArrayLike<number>, fp: ArrayLike<number>, left?: number, right?: number): number {
  const n = xp.length;
  if (xq <= xp[0]) return xq < xp[0] && left !== undefined ? left : fp[0];
  if (xq >= xp[n - 1]) return xq > xp[n - 1] && right !== undefined ? right : fp[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xp[m] <= xq) lo = m; else hi = m; }
  const t = (xq - xp[lo]) / (xp[hi] - xp[lo]);
  return fp[lo] + t * (fp[hi] - fp[lo]);
}

/** np.searchsorted(a, v, side='left') */
export function searchsorted(a: ArrayLike<number>, v: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < v) lo = m + 1; else hi = m; }
  return lo;
}
