// Stage 2: learned block reliability -> consensus spectrum -> breath count -> octave arbitration ->
// calibrated interval. Mirrors research/tally_ref/{decide,octave,deploy}.py (v5).
import type { Analysis, Params } from './analysis';
import { butterBandpass, findPeaks, interp, mean, sosfiltfilt, std } from './dsp';
import { hypotheses, rankHypotheses, addMotionEvidence, type CandidateSources, type Pool } from './hypotheses';
import { credibleFastEvidence, type ThresholdEvidence } from './thresholdEvidence';

type Node = [number, number, number, number, number, number, number]; // feat, thr, left, right, leaf, value, missLeft
export interface HGB { features: string[]; baseline: number; trees: Node[][] }
export interface HGBMulti { features: string[]; classes: number[]; baselines: number[]; trees: Node[][][] }
export interface Models {
  version: string; params: Params; block: HGB; difficulty: HGB; arbiter?: HGBMulti;
  /** v7: pairwise ranker over the hypothesis pool (replaces the octave arbiter when present). */
  ranker?: HGB;
  candidateSources?: CandidateSources;
  authenticity?: HGB;
  conformal: Record<'80' | '90' | '95', number>; abstain_hw90: number;
  /** Frozen v5.1 rule: per-bin (predicted rate) conformal quantiles + relative quality gate. */
  mondrian?: { edges: number[]; q: Record<'80' | '90' | '95', number[]> }; gate?: number;
  /** v6 hidden-fast safety rule: NOT FAST only if the consensus evidence above the cut-off is below tau. */
  safety?: { tau: number };
}

export type Call = 'fast' | 'notfast' | 'recount';
/** Cut-offs at which the hidden-fast evidence is precomputed (IMCI). */
export const SAFETY_CUTOFFS = [40, 50, 60] as const;
/**
 * Fast-breathing call at cut-off thr: FAST if the 90% interval lies at/above it; NOT FAST if it lies wholly below
 * AND (when a safety tau is given) the consensus spectrum shows no strong peak at or above the cut-off.
 */
export function callAt(
  e: { rr: number; halfWidth: Record<'90', number>; decision: string; hFast?: Record<string, number>;
    candidateEvidence?: Record<string, ThresholdEvidence> },
  thr: number, tau?: number,
  evidenceRule?: { reviewAt?: number; elevateAt?: number },
): Call {
  const evidence = e.candidateEvidence?.[String(thr)];
  if (evidenceRule?.elevateAt !== undefined && evidence && evidence.contrast > evidenceRule.elevateAt) return 'fast';
  if (e.decision === 'recount') return 'recount';
  if (e.rr - e.halfWidth['90'] >= thr) return 'fast';
  if (e.rr + e.halfWidth['90'] < thr) {
    const h = e.hFast?.[String(thr)];
    if (tau !== undefined && h !== undefined && !(h < tau)) return 'recount';
    if (evidenceRule?.reviewAt !== undefined && evidence && evidence.fast > evidenceRule.reviewAt) return 'recount';
    return 'notfast';
  }
  return 'recount';
}

function treeSum(trees: Node[][], x: ArrayLike<number>): number {
  let v = 0;
  for (const tree of trees) {
    let k = 0;
    while (!tree[k][4]) {
      const [f, thr, l, r, , , ml] = tree[k];
      const xv = x[f];
      k = Number.isNaN(xv) ? (ml ? l : r) : xv <= thr ? l : r;
    }
    v += tree[k][5];
  }
  return v;
}
export const hgbRaw = (m: HGB, x: ArrayLike<number>) => m.baseline + treeSum(m.trees, x);

function hgbProba3(m: HGBMulti, x: ArrayLike<number>): number[] {
  const raw = m.baselines.map((b, c) => b + treeSum(m.trees[c], x));
  const mx = Math.max(...raw);
  const e = raw.map((r) => Math.exp(r - mx));
  const s = e.reduce((u, v) => u + v, 0);
  const p = [0, 0, 0];
  m.classes.forEach((c, i) => { p[c] = e[i] / s; });
  return p;
}

export function interpPeak(fb: Float64Array, y: ArrayLike<number>, k: number): number {
  if (k > 0 && k < y.length - 1) {
    const a = y[k - 1], b = y[k], c = y[k + 1];
    const den = a - 2 * b + c;
    const d = den !== 0 ? (0.5 * (a - c)) / den : 0;
    return fb[k] + d * (fb[1] - fb[0]);
  }
  return fb[k];
}

export interface RateCandidate {
  source: 'half' | 'one' | 'dbl';
  spectralRate: number;
  eventRate: number;
  strength: number;
  support: number;
  modelScore?: number;
  selected: boolean;
  wave: Float64Array;
}

export interface Estimate {
  rr: number;                 // breaths / min reported
  rrPeak: number;             // spectral consensus
  rrCount: number;            // breath-by-breath count at the consensus rate (NaN if < 3 breaths)
  octave: 'half' | 'one' | 'dbl';
  halfWidth: Record<'80' | '90' | '95', number>;
  scale: number;
  decision: 'ok' | 'recount';
  q: Record<string, number>;
  weights: Float64Array;      // per-signal reliability
  order: number[];            // selected signals
  wave: Float64Array;         // fused respiratory waveform (10 Hz) at the reported rate
  peaks: number[];            // detected breaths (sample indices)
  consensus: Float64Array;    // consensus spectrum on a.fb
  rhythms: { rate: number; strength: number }[];
  candidates: RateCandidate[];
  hFast: Record<string, number>; // max consensus at f >= T/60 over its overall max (inner band), T in SAFETY_CUTOFFS
  candidateEvidence?: Record<string, ThresholdEvidence>;
}

export function argsortDesc(a: ArrayLike<number>): number[] {
  return Array.from({ length: a.length }, (_, i) => i).sort((i, j) => a[j] - a[i] || i - j);
}

/** Selected signals, each scaled to unit SD (population SD, as numpy). */
export function columns(a: Analysis, order: number[]): Float64Array[] {
  return order.map((s) => {
    const c = a.X.subarray(s * a.T, (s + 1) * a.T);
    const sd = std(c) + 1e-9;
    return Float64Array.from(c, (v) => v / sd);
  });
}

/** Sign-aligned weighted mean of columns (alignment to the first column). */
export function fuse(cols: Float64Array[], ww: number[], wsum: number, T: number): Float64Array {
  const out = new Float64Array(T);
  cols.forEach((c, j) => {
    let dot = 0;
    for (let t = 0; t < T; t++) dot += c[t] * cols[0][t];
    const sg = dot < 0 ? -1 : 1;
    for (let t = 0; t < T; t++) out[t] += (c[t] * sg * ww[j]) / wsum;
  });
  return out;
}

/** Columns band-passed around f (as pipeline.fused_wave); unfiltered when the band is degenerate. */
export function bandCols(cols: Float64Array[], f: number, fs: number): Float64Array[] {
  const lo = Math.max(0.08, 0.65 * f), hi = Math.min(4.0, 1.5 * f);
  const sos = hi > lo + 0.02 ? butterBandpass(2, lo, hi, fs) : null;
  return sos ? cols.map((c) => sosfiltfilt(sos, c)) : cols;
}

export function fusedWave(cols: Float64Array[], ww: number[], wsum: number, T: number, f: number, fs: number): Float64Array {
  return fuse(bandCols(cols, f, fs), ww, wsum, T);
}

export function countRate(wave: Float64Array, rrHint: number, fs: number): { rr: number; peaks: number[] } {
  const sw = std(wave) + 1e-9;
  const xn = Array.from(wave, (v) => v / sw);
  const dist = Math.max(2, Math.floor(((fs * 60) / Math.max(rrHint, 1)) * 0.55));
  const peaks = findPeaks(xn, 0.4, dist);
  if (peaks.length < 3) return { rr: NaN, peaks };
  const t = peaks.map((k) => {
    if (k > 0 && k < xn.length - 1) {
      const a0 = xn[k - 1], b0 = xn[k], c0 = xn[k + 1];
      const den = a0 - 2 * b0 + c0;
      if (den !== 0) return (k + (0.5 * (a0 - c0)) / den) / fs;
    }
    return k / fs;
  });
  return { rr: (60 * (t.length - 1)) / (t[t.length - 1] - t[0]), peaks };
}

export function autocorr(x: Float64Array, lag: number): number {
  const n = x.length;
  if (lag < 1 || lag >= n - 2) return 0;
  const m = mean(x);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n - lag; i++) {
    const u = x[i] - m, v = x[i + lag] - m;
    ab += u * v;
  }
  for (let i = 0; i < n - lag; i++) { const u = x[i] - m; aa += u * u; }
  for (let i = lag; i < n; i++) { const v = x[i] - m; bb += v * v; }
  return ab / (Math.sqrt(aa * bb) + 1e-12);
}

const TAGS = [['half', 0.5], ['one', 1.0], ['dbl', 2.0]] as const;

export function blockWeights(a: Analysis, block: HGB): Float64Array {
  const bf = block.features.map((n) => a.feats[n]);
  const x = new Float64Array(bf.length);
  const w = new Float64Array(a.S);
  for (let s = 0; s < a.S; s++) {
    for (let j = 0; j < bf.length; j++) x[j] = bf[j][s];
    w[s] = 1 / (1 + Math.exp(-hgbRaw(block, x)));
  }
  return w;
}

export function scoreCandidates(pool: Pick<Pool, 'hyps' | 'rates'>, ranker: HGB, authenticity?: HGB) {
  const scores = rankHypotheses(pool.hyps, ranker);
  const probabilities = authenticity && pool.hyps.map((h) => 1 / (1 + Math.exp(-hgbRaw(authenticity,
    authenticity.features.map((name) => Math.fround(h[name] ?? NaN))))));
  const combined = probabilities?.map((p, i) => .65 * scores[i] + .35 * p);
  return { scores, probabilities, combined,
    evidence: probabilities && credibleFastEvidence(pool.rates, probabilities, SAFETY_CUTOFFS) };
}

export function estimate(a: Analysis, models: Models, inspect?: (pool: Pool, scores: number[]) => void): Estimate {
  const p = models.params;
  const { F, T, fb, inner, Qp } = a;
  const w = blockWeights(a, models.block);
  // ---- consensus
  const ord = argsortDesc(w);
  const order = ord.slice(0, p.topk);
  const ww = order.map((s) => Math.max(w[s], 0) + 1e-12);
  const wsum = ww.reduce((u, v) => u + v, 0);
  const cons = new Float64Array(F);
  order.forEach((s, j) => { for (let k = 0; k < F; k++) cons[k] += Qp[s * F + k] * ww[j]; });
  for (let k = 0; k < F; k++) cons[k] /= wsum;
  const ci = Float64Array.from(cons, (v, k) => (inner[k] ? v : 0));
  let kmax = 0;
  for (let k = 1; k < F; k++) if (ci[k] > ci[kmax]) kmax = k;
  const fTop = interpPeak(fb, ci, kmax);
  const rrPeak = fTop * 60;
  // ---- fused waveform + breath count around the consensus rate
  const cols = columns(a, order);
  const wave = fusedWave(cols, ww, wsum, T, fTop, p.fs);
  const { rr: rrCount, peaks } = countRate(wave, rrPeak, p.fs);
  // ---- quality descriptors (same as Python candidates()/quality_features())
  const top = Math.max(...ci) + 1e-12;
  const hFast: Record<string, number> = {};
  for (const T of SAFETY_CUTOFFS) {
    let h = 0;
    for (let k = 0; k < F; k++) if (fb[k] >= T / 60 && ci[k] > h) h = ci[k];
    hFast[String(T)] = h / top;
  }
  const innerVals: number[] = [];
  for (let k = 0; k < F; k++) if (inner[k]) innerVals.push(ci[k]);
  const meanIn = mean(innerVals) + 1e-12;
  const lm: number[] = [];
  for (let k = 1; k < F - 1; k++) if (ci[k] > ci[k - 1] && ci[k] >= ci[k + 1]) lm.push(k);
  lm.sort((i, j) => ci[j] - ci[i] || i - j);
  const val = (f: number) => interp(f, fb, cons, 0, 0);
  const o64 = ord.slice(0, 64);
  let bwSum = 0;
  for (const s of o64) bwSum += Math.max(w[s], 0) + 1e-12;
  const supportAt = (f: number, tol: number) => {
    let num = 0;
    for (const s of o64) if (Math.abs(a.feats.peak_hz[s] - f) < tol) num += Math.max(w[s], 0) + 1e-12;
    return num / bwSum;
  };
  let support = 0, h2 = 0, h05 = 0, sharp = 0;
  if (lm.length) {
    const f = interpPeak(fb, ci, lm[0]);
    support = supportAt(f, 0.03);
    const h = val(f);
    h2 = val(2 * f) / (h + 1e-12);
    h05 = val(0.5 * f) / (h + 1e-12);
    sharp = top / meanIn;
  }
  const ibi = peaks.slice(1).map((v, i) => (v - peaks[i]) / p.fs);
  const q: Record<string, number> = {
    q_sharp: sharp, q_wmax: Math.max(...ww), q_wmean: mean(ww),
    q_nstrong: Array.from(w).filter((v) => v > 0.5).length, q_npk: peaks.length,
    q_ibicv: ibi.length > 2 ? std(ibi) / mean(ibi) : 1.0,
    q_agree: Number.isFinite(rrCount) ? Math.abs(rrCount - rrPeak) / rrPeak : 1.0,
    q_support: support, q_h2: h2, q_h05: h05, q_jumps: a.nJumps,
  };
  let rr = Number.isFinite(rrCount) ? rrCount : rrPeak;
  let outWave = wave, outPeaks = peaks;
  let octave: Estimate['octave'] = 'one';
  let candidates: RateCandidate[] = [];
  let candidateEvidence: Estimate['candidateEvidence'];
  // ---- v7 hypothesis pool + pairwise ranker
  if (models.ranker) {
    const pool = hypotheses(a, w, p.fs, models.candidateSources);
    if (models.authenticity || models.ranker.features.some((name) => name.includes('motion_'))) addMotionEvidence(a, pool, p.fs);
    const { scores: sc, evidence } = scoreCandidates(pool, models.ranker, models.authenticity);
    candidateEvidence = evidence;
    inspect?.(pool, sc);
    let jb = 0;
    for (let j = 1; j < sc.length; j++) if (sc[j] > sc[jb]) jb = j;
    const srt = [...sc].sort((u, v) => v - u);
    const h = pool.hyps[jb];
    rr = pool.rates[jb];
    Object.assign(q, {
      sel_p: sc[jb], sel_margin: sc.length > 1 ? sc[jb] - srt[1] : sc[jb], n_hyp: sc.length, cam: a.cam,
      act_med: h.act_med, act_p90: h.act_p90, agree32: h.agree32, cv32: h.cv32, ac32: h.ac32, h32: h.h32,
      share_w: h.share_w, n_src: h.n_src,
    });
    octave = Math.abs(h.ratio0 - 0.5) < 0.04 ? 'half' : Math.abs(h.ratio0 - 2) < 0.08 ? 'dbl' : 'one';
    outWave = pool.waves[jb]; outPeaks = pool.peaks[jb];
  } else if (models.arbiter) {
    const bb = fuse(cols, ww, wsum, T);
    const feat: Record<string, number> = {};
    const cand: Record<string, { rc: number; wave: Float64Array; peaks: number[]; f: number }> = {};
    for (const [tag, c] of TAGS) {
      const f = c * fTop;
      const valid = fb[0] <= f && f <= fb[F - 1] ? 1 : 0;
      const lf = p.fs / f, l0 = Math.floor(lf);
      const ac = valid ? (1 - (lf - l0)) * autocorr(bb, l0) + (lf - l0) * autocorr(bb, l0 + 1) : 0;
      const wv = tag === 'one' ? wave : fusedWave(cols, ww, wsum, T, f, p.fs);
      const cr = tag === 'one' ? { rr: rrCount, peaks } : countRate(wv, f * 60, p.fs);
      const ib = cr.peaks.slice(1).map((v, i) => (v - cr.peaks[i]) / p.fs);
      feat[`${tag}_ac`] = ac;
      feat[`${tag}_h`] = val(f) / top;
      feat[`${tag}_sup`] = supportAt(f, 0.03 * Math.max(c, 1));
      feat[`${tag}_cv`] = ib.length > 2 ? std(ib) / mean(ib) : 1.0;
      feat[`${tag}_agree`] = Number.isFinite(cr.rr) ? Math.abs(cr.rr - f * 60) / (f * 60) : 1.0;
      feat[`${tag}_valid`] = valid;
      cand[tag] = { rc: cr.rr, wave: wv, peaks: cr.peaks, f };
    }
    for (const [tag] of TAGS) feat[`${tag}_dac`] = feat[`${tag}_ac`] - feat.one_ac;
    feat.q_agree = q.q_agree;
    feat.q_sharp = q.q_sharp;
    const pr = hgbProba3(models.arbiter, models.arbiter.features.map((n) => feat[n]));
    TAGS.forEach(([tag], j) => { if (!feat[`${tag}_valid`]) pr[j] = 0; });
    let jb = 0;
    for (let j = 1; j < 3; j++) if (pr[j] > pr[jb]) jb = j;
    const tag = TAGS[jb][0];
    const ch = cand[tag];
    candidates = TAGS.flatMap(([source], i) => feat[`${source}_valid`] ? [{
      source, spectralRate: cand[source].f * 60, eventRate: cand[source].rc, wave: cand[source].wave,
      strength: feat[`${source}_h`], support: feat[`${source}_sup`], modelScore: pr[i], selected: i === jb,
    }] : []);
    rr = Number.isFinite(ch.rc) ? ch.rc : ch.f * 60;
    q.arb_p = Math.max(...pr);
    q.arb_switch = jb !== 1 ? 1 : 0;
    octave = tag;
    if (jb !== 1) { outWave = ch.wave; outPeaks = ch.peaks; }
  }
  const qx = models.difficulty.features.map((n) => q[n]);
  const scale = Math.exp(hgbRaw(models.difficulty, qx));
  let qs: Record<'80' | '90' | '95', number> = models.conformal;
  if (models.mondrian) {
    const bin = models.mondrian.edges.filter((e) => rr >= e).length;
    const mq = models.mondrian.q;
    qs = { '80': mq['80'][bin], '90': mq['90'][bin], '95': mq['95'][bin] };
  }
  const halfWidth = { '80': qs['80'] * scale, '90': qs['90'] * scale, '95': qs['95'] * scale };
  const ok = models.gate !== undefined ? halfWidth['90'] <= models.gate * rr : halfWidth['90'] <= models.abstain_hw90;
  return {
    rr, rrPeak, rrCount, octave, halfWidth, scale, q,
    decision: ok ? 'ok' : 'recount',
    weights: w, order, wave: outWave, peaks: outPeaks, consensus: cons, hFast, candidates,
    rhythms: lm.slice(0, 4).map((k) => ({ rate: 60 * interpPeak(fb, ci, k), strength: ci[k] / top })),
    ...(candidateEvidence ? { candidateEvidence } : {}),
  };
}
