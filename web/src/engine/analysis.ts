// Stage 1: video -> per-block respiratory spectra and descriptors.
// Mirrors research/tally_ref/core.py + pipeline.py (parity-tested on 395 clips).
import { cameraSpread, trackCamera, warpFrame } from './stab';
import {
  bartlett, butterBandpass, frameMedian, gaussKernel, gaussianBlur, gradient2d, hanning, median, RFFT, searchsorted, sosfiltfilt,
} from './dsp';

export interface Params {
  cell: number; bcells: number; blur: number; seg: number; hop: number; band: [number, number];
  nfft: number; topk: number; reg: number; edge: number; jump_z: number; imp_max: number; pool: number; fs: number;
  gmc?: number;   // v7 global motion compensation (0 off, 1 translation, 2 + brightness)
  stab?: number;  // v7 per-segment gated frame stabilisation
}

export interface Analysis {
  T: number; S: number; F: number; gh: number; gw: number; nch: number;
  fb: Float64Array;              // band frequencies (Hz)
  inner: Uint8Array;             // bins usable for peak picking
  X: Float64Array;               // band-passed signals, signal-major [s * T + t]
  Qn: Float64Array;              // normalised whitened spectra [s * F + f]
  Qp: Float64Array;              // spatially pooled [s * F + f]
  feats: Record<string, Float64Array>;
  nJumps: number;
  jumpFrames: number[];
  cam: number;                   // v7: robust spread (px) of the camera shift track (0 if not tracked)
}

export const STAB_MIN_SPREAD = 0.3;

const CH = 3; // u, v, intensity

/** Blur a frame (H x W float, gray levels 0..255). */
export function prepareFrame(gray: Float32Array, H: number, W: number, p: Params): Float32Array {
  return p.blur > 0 ? gaussianBlur(gray, H, W, gaussKernel(p.blur)) : gray;
}

function cellSums(img: Float32Array, H: number, W: number, c: number, out: Float64Array) {
  const h = Math.floor(H / c), w = Math.floor(W / c);
  out.fill(0, 0, h * w);
  for (let y = 0; y < h * c; y++) {
    const cy = Math.floor(y / c) * w, row = y * W;
    for (let x = 0; x < w * c; x++) out[cy + Math.floor(x / c)] += img[row + x];
  }
}

function blockSums(cells: Float64Array, h: number, w: number, m: number, out: Float64Array) {
  const gh = h - m + 1, gw = w - m + 1;
  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      let s = 0;
      for (let dy = 0; dy < m; dy++) for (let dx = 0; dx < m; dx++) s += cells[(by + dy) * w + bx + dx];
      out[by * gw + bx] = s;
    }
  }
}

export function gridShape(H: number, W: number, p: Params): [number, number] {
  return [Math.floor(H / p.cell) - p.bcells + 1, Math.floor(W / p.cell) - p.bcells + 1];
}

export function segmentStarts(T: number, p: Params): { starts: number[]; L: number } {
  const L = Math.round(p.seg * p.fs);
  const hop = Math.round(p.hop * p.fs);
  if (T <= L) return { starts: [0], L: T };
  const starts: number[] = [];
  for (let a = 0; a + L <= T; a += hop) starts.push(a);
  if (starts[starts.length - 1] + L < T) starts.push(T - L);
  return { starts, L };
}

/** Per-block u/v displacement and intensity change vs the segment's median frame, for one segment. */
export function segmentLK(seg: Float32Array[], H: number, W: number, p: Params): Float64Array[] {
  const L = seg.length, N = H * W;
  const R = new Float32Array(N);
  const col = new Float64Array(L);
  for (let i = 0; i < N; i++) {
    for (let t = 0; t < L; t++) col[t] = seg[t][i];
    R[i] = frameMedian(col);
  }
  const [gy, gx] = gradient2d(R, H, W);
  const c = p.cell, m = p.bcells;
  const h = Math.floor(H / c), w = Math.floor(W / c);
  const [gh, gw] = gridShape(H, W, p);
  const nb = gh * gw;
  const cells = new Float64Array(h * w);
  const tmp = new Float32Array(N);
  const bsum = (img: Float32Array) => { const o = new Float64Array(nb); cellSums(img, H, W, c, cells); blockSums(cells, h, w, m, o); return o; };
  for (let i = 0; i < N; i++) tmp[i] = gx[i] * gx[i];
  const sxx = bsum(tmp);
  for (let i = 0; i < N; i++) tmp[i] = gy[i] * gy[i];
  const syy = bsum(tmp);
  for (let i = 0; i < N; i++) tmp[i] = gx[i] * gy[i];
  const sxy = bsum(tmp);
  const tr = new Float64Array(nb);
  for (let b = 0; b < nb; b++) tr[b] = sxx[b] + syy[b];
  const lam = p.reg * (median(tr) + 1e-6);
  const U = new Float64Array(L * nb), V = new Float64Array(L * nb), I = new Float64Array(L * nb);
  const area = (c * m) * (c * m);
  const it = new Float32Array(N);
  for (let t = 0; t < L; t++) {
    const f = seg[t];
    for (let i = 0; i < N; i++) it[i] = f[i] - R[i];
    for (let i = 0; i < N; i++) tmp[i] = gx[i] * it[i];
    const sxt = bsum(tmp);
    for (let i = 0; i < N; i++) tmp[i] = gy[i] * it[i];
    const syt = bsum(tmp);
    const si = bsum(it);
    for (let b = 0; b < nb; b++) {
      const a11 = sxx[b] + lam, a22 = syy[b] + lam, a12 = sxy[b];
      const det = a11 * a22 - a12 * a12;
      U[t * nb + b] = -(a22 * sxt[b] - a12 * syt[b]) / det;
      V[t * nb + b] = -(a11 * syt[b] - a12 * sxt[b]) / det;
      I[t * nb + b] = si[b] / area;
    }
  }
  if (p.gmc) compensate(U, V, I, L, nb, tr, bsum(gx), bsum(gy), area, p.gmc);
  return [U, V, I];
}

/** v7: remove the camera's own motion (mirrors core.compensate). Per frame, the median displacement of the
 *  better-textured half of the blocks is a global translation; it is subtracted from u, v and its predicted
 *  intensity change from i (mode 2 also removes the median intensity change). */
function compensate(U: Float64Array, V: Float64Array, I: Float64Array, L: number, nb: number, tex: Float64Array,
  bgx: Float64Array, bgy: Float64Array, area: number, mode: number) {
  const tm = median(tex);
  const good: number[] = [];
  for (let b = 0; b < nb; b++) if (tex[b] >= tm) good.push(b);
  const cu = new Float64Array(good.length), cv = new Float64Array(good.length), ci = new Float64Array(nb);
  for (let t = 0; t < L; t++) {
    const o = t * nb;
    for (let k = 0; k < good.length; k++) { cu[k] = U[o + good[k]]; cv[k] = V[o + good[k]]; }
    const gu = median(cu), gv = median(cv);
    for (let b = 0; b < nb; b++) {
      U[o + b] -= gu; V[o + b] -= gv;
      I[o + b] += gu * (bgx[b] / area) + gv * (bgy[b] / area);
    }
    if (mode >= 2) {
      for (let b = 0; b < nb; b++) ci[b] = I[o + b];
      const mi = median(ci);
      for (let b = 0; b < nb; b++) I[o + b] -= mi;
    }
  }
}

/** Stitch overlapping segment outputs (offset matching + triangular cross-fade). Returns signal-major X. */
export class Stitcher {
  T: number; nb: number; S: number; full: Float64Array; wsum: Float64Array; multi: boolean;
  constructor(T: number, nb: number, multi: boolean) {
    this.T = T; this.nb = nb; this.S = CH * nb; this.multi = multi;
    this.full = new Float64Array(this.S * T);
    this.wsum = new Float64Array(T);
  }
  add(a: number, L: number, segOut: Float64Array[]) {
    const { T, nb } = this;
    const w = this.multi ? bartlett(L + 2).slice(1, L + 1) : new Float64Array(L).fill(1);
    const cov: number[] = [];
    for (let t = 0; t < L; t++) if (this.wsum[a + t] > 0) cov.push(t);
    for (let ch = 0; ch < CH; ch++) {
      const src = segOut[ch];
      for (let b = 0; b < nb; b++) {
        const s = ch * nb + b;
        let off = 0;
        if (cov.length) {
          for (const t of cov) off += src[t * nb + b] - this.full[s * T + a + t] / this.wsum[a + t];
          off /= cov.length;
        }
        for (let t = 0; t < L; t++) this.full[s * T + a + t] += w[t] * (src[t * nb + b] - off);
      }
    }
    for (let t = 0; t < L; t++) this.wsum[a + t] += w[t];
  }
  result(): Float64Array { return this.resultUpTo(this.T); }
  /** Stitched signals for the first n frames (signal-major, length S * n). */
  resultUpTo(n: number): Float64Array {
    const { T, S } = this;
    const X = new Float64Array(S * n);
    for (let s = 0; s < S; s++) for (let t = 0; t < n; t++) X[s * n + t] = this.full[s * T + t] / Math.max(this.wsum[t], 1e-9);
    return X;
  }
}

export function jumpFrames(gm: Float64Array, z: number): number[] {
  // gm[t-1] = mean |f[t] - f[t-1]| for t = 1..T-1
  const med = median(gm);
  const dev = Float64Array.from(gm, (v) => Math.abs(v - med));
  const mad = median(dev) * 1.4826 + 1e-9;
  const J: number[] = [];
  for (let i = 0; i < gm.length; i++) if ((gm[i] - med) / mad > z) J.push(i + 1);
  return J;
}

export function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/** Stage-1 analysis from the stitched displacement signals. */
export function analyzeSignals(Xraw: Float64Array, T: number, gh: number, gw: number, J: number[], p: Params,
  prefilteredImpulsiveness?: Float64Array): Analysis {
  const nb = gh * gw, S = CH * nb;
  const X = Xraw; // modified in place
  const col = new Float64Array(T);
  const imp = prefilteredImpulsiveness ?? new Float64Array(S);
  if (!prefilteredImpulsiveness) {
    const isJ = new Uint8Array(T);
    for (const j of J) isJ[j] = 1;
    const kTop = Math.max(1, Math.floor(0.03 * (T - 1)));
    const d = new Float64Array(T - 1);
    for (let s = 0; s < S; s++) {
      const o = s * T;
      // Remove jumps by zeroing increments at refresh frames, then re-integrating.
      if (J.length) {
        let acc = X[o], prev = X[o];
        for (let t = 1; t < T; t++) {
          const cur = X[o + t];
          const inc = isJ[t] ? 0 : cur - prev;
          prev = cur;
          acc += inc;
          X[o + t] = acc;
        }
      }
      let tot = 0;
      for (let t = 1; t < T; t++) { d[t - 1] = Math.abs(X[o + t] - X[o + t - 1]); tot += d[t - 1]; }
      const sd = Float64Array.from(d).sort();
      let top = 0;
      for (let k = 0; k < kTop; k++) top += sd[sd.length - 1 - k];
      imp[s] = top / (tot + 1e-12);
    }
    const sos = butterBandpass(2, p.band[0], p.band[1], p.fs);
    for (let s = 0; s < S; s++) {
      const o = s * T;
      let m = 0;
      for (let t = 0; t < T; t++) m += X[o + t];
      m /= T;
      for (let t = 0; t < T; t++) col[t] = X[o + t] - m;
      X.set(sosfiltfilt(sos, col), o);
    }
  }
  // spectra on the band
  const fft = new RFFT(p.nfft);
  const df = p.fs / p.nfft;
  const k0 = Math.ceil(p.band[0] / df - 1e-9), k1 = Math.floor(p.band[1] / df + 1e-9);
  const F = k1 - k0 + 1;
  const fb = new Float64Array(F);
  for (let k = 0; k < F; k++) fb[k] = (k0 + k) * df;
  const inner = new Uint8Array(F);
  for (let k = 0; k < F; k++) inner[k] = fb[k] >= p.band[0] + p.edge && fb[k] <= p.band[1] - p.edge ? 1 : 0;
  const win = hanning(T);
  const Qn = new Float64Array(S * F);
  const lf = Float64Array.from(fb, Math.log);
  let sx = 0, sxx = 0;
  for (let k = 0; k < F; k++) { sx += lf[k]; sxx += lf[k] * lf[k]; }
  const amp = new Float64Array(S);
  const P = new Float64Array(p.nfft / 2 + 1);
  for (let s = 0; s < S; s++) {
    const o = s * T;
    let m = 0;
    for (let t = 0; t < T; t++) m += X[o + t];
    m /= T;
    let v = 0;
    for (let t = 0; t < T; t++) { col[t] = (X[o + t] - m) * win[t]; v += (X[o + t] - m) ** 2; }
    amp[s] = Math.sqrt(v / T);
    fft.power(col, P);
    // whiten: least squares log P ~ a + b log f
    let sy = 0, sxy = 0;
    const lp = new Float64Array(F);
    for (let k = 0; k < F; k++) { lp[k] = Math.log(P[k0 + k] + 1e-20); sy += lp[k]; sxy += lf[k] * lp[k]; }
    const b = (F * sxy - sx * sy) / (F * sxx - sx * sx);
    const a = (sy - b * sx) / F;
    let qs = 0;
    for (let k = 0; k < F; k++) { const q = Math.exp(lp[k] - a - b * lf[k]); Qn[s * F + k] = q; qs += q; }
    qs /= F;
    for (let k = 0; k < F; k++) Qn[s * F + k] /= qs;
  }
  // spatial pooling (3x3, 'nearest'), invalid signals zeroed first
  const r = p.pool;
  const Qp = new Float64Array(S * F);
  for (let ch = 0; ch < CH; ch++) {
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      const s = ch * nb + by * gw + bx;
      const n = (2 * r + 1) ** 2;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const yy = Math.min(gh - 1, Math.max(0, by + dy)), xx = Math.min(gw - 1, Math.max(0, bx + dx));
        const sn = ch * nb + yy * gw + xx;
        if (imp[sn] > p.imp_max) continue;
        for (let k = 0; k < F; k++) Qp[s * F + k] += Qn[sn * F + k] / n;
      }
    }
  }
  // descriptors
  const prom = new Float64Array(S), promPool = new Float64Array(S), peakHz = new Float64Array(S);
  for (let s = 0; s < S; s++) {
    let best = -1, bk = 0, bp = -1;
    for (let k = 0; k < F; k++) {
      if (!inner[k]) continue;
      const q = Qn[s * F + k];
      if (q > best) { best = q; bk = k; }
      if (Qp[s * F + k] > bp) bp = Qp[s * F + k];
    }
    prom[s] = best; peakHz[s] = fb[bk]; promPool[s] = bp;
  }
  const nbAgree = new Float64Array(S);
  for (let ch = 0; ch < CH; ch++) for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    const s = ch * nb + by * gw + bx;
    let ag = 0, cnt = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dy && !dx) continue;
      const yy = by + dy, xx = bx + dx;
      if (yy < 0 || yy >= gh || xx < 0 || xx >= gw) continue;
      cnt++;
      if (Math.abs(peakHz[ch * nb + yy * gw + xx] - peakHz[s]) < 0.04) ag++;
    }
    nbAgree[s] = ag / Math.max(cnt, 1);
  }
  const harm = new Float64Array(S), sub = new Float64Array(S), logamp = new Float64Array(S);
  for (let s = 0; s < S; s++) {
    const i2 = Math.min(F - 1, searchsorted(fb, 2 * peakHz[s]));
    const i05 = Math.min(F - 1, searchsorted(fb, 0.5 * peakHz[s]));
    harm[s] = (Qn[s * F + i2] / (prom[s] + 1e-9)) * (2 * peakHz[s] <= fb[F - 1] ? 1 : 0);
    sub[s] = (Qn[s * F + i05] / (prom[s] + 1e-9)) * (0.5 * peakHz[s] >= fb[0] ? 1 : 0);
    logamp[s] = Math.log(amp[s] + 1e-9);
  }
  const medLog = median(logamp);
  const rank = new Float64Array(S);
  const idx = Array.from({ length: S }, (_, i) => i).sort((i, j) => promPool[j] - promPool[i]);
  idx.forEach((s, r2) => { rank[s] = r2 / S; });
  const chU = new Float64Array(S), chV = new Float64Array(S), chI = new Float64Array(S);
  const ych = new Float64Array(S), xch = new Float64Array(S);
  for (let s = 0; s < S; s++) {
    const ch = Math.floor(s / nb), blk = s % nb;
    chU[s] = +(ch === 0); chV[s] = +(ch === 1); chI[s] = +(ch === 2);
    ych[s] = Math.floor(blk / gw) / Math.max(gh - 1, 1); xch[s] = (blk % gw) / Math.max(gw - 1, 1);
  }
  // logamp_rel is the block-model feature; logamp / ych / xch feed the v7 hypothesis features (pipeline.FEAT_NAMES)
  const feats: Record<string, Float64Array> = {
    prom, prom_pool: promPool, imp, logamp, logamp_rel: Float64Array.from(logamp, (v) => v - medLog),
    ch_u: chU, ch_v: chV, ch_i: chI, nb_agree: nbAgree, harm_ratio: harm, sub_ratio: sub, rank_pool: rank,
    peak_hz: peakHz, ych, xch,
  };
  // The reference implementation stores these as float32; round identically so tree thresholds agree.
  const f32 = (v: Float64Array) => { for (let i = 0; i < v.length; i++) v[i] = Math.fround(v[i]); };
  f32(X); f32(Qn); f32(Qp);
  for (const k in feats) f32(feats[k]);
  return { T, S, F, gh, gw, nch: CH, fb, inner, X, Qn, Qp, feats, nJumps: J.length, jumpFrames: J, cam: 0 };
}

/** Batch analysis of a whole clip (frames already in gray levels 0..255). */
export function analyze(frames: Float32Array[], H: number, W: number, p: Params, cameraTrack?: [number, number][]): Analysis {
  const T = frames.length;
  const bl = frames.map((f) => prepareFrame(f, H, W, p));
  let sh: [number, number][] = [];
  const bs = new Array<Float32Array | undefined>(T);
  if (p.stab) {
    sh = cameraTrack ?? trackCamera(frames, H, W, p.stab >= 2);
    if (sh.length !== T) throw new Error('The camera track must cover every frame.');
  }
  const gm = new Float64Array(T - 1);
  for (let t = 1; t < T; t++) gm[t - 1] = meanAbsDiff(bl[t], bl[t - 1]);
  const J = p.jump_z > 0 ? jumpFrames(gm, p.jump_z) : [];
  const { starts, L } = segmentStarts(T, p);
  const [gh, gw] = gridShape(H, W, p);
  const st = new Stitcher(T, gh * gw, starts.length > 1);
  for (const a of starts) {
    const moved = p.stab && cameraSpread(sh.slice(a, a + L)) >= STAB_MIN_SPREAD;
    // GMC only where the camera moved (as research/tally_ref/core.py): on a still camera it can remove breathing
    const segment = moved ? Array.from({ length: L }, (_, i) => {
      const t = a + i;
      return bs[t] ??= prepareFrame(warpFrame(frames[t], H, W, sh[t]), H, W, p);
    }) : bl.slice(a, a + L);
    st.add(a, L, segmentLK(segment, H, W, moved || !p.stab ? p : { ...p, gmc: 0 }));
  }
  const res = analyzeSignals(st.result(), T, gh, gw, J, p);
  res.cam = p.stab ? cameraSpread(sh) : 0;
  return res;
}
