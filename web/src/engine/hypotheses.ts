// v7 hypothesis pool + pairwise ranker. Mirrors research/v7/cands.py (clip_cands, add_relative) and the ranker of
// research/v7/build_v7.py exactly: every feature is scale-free; the selected hypothesis is the one that wins the
// most pairwise comparisons (mean win probability against every other hypothesis of the clip).
import type { Analysis } from './analysis';
import { RFFT, hanning, interp, mean, median, std } from './dsp';
import { motionEvidence, peripheralMotion } from './motionEvidence';
import { argsortDesc, autocorr, bandCols, columns, countRate, fuse, fusedWave, hgbRaw, interpPeak, type HGB } from './estimator';

const NWIN = 4;
export const RELC = ['h32', 'h128', 'hp', 'share_w', 'share_pp', 'ac_h', 'ac_bb', 'coh', 'w_med', 'win_mean_32', 'win_min_h', 'ac32'];
const SRCS = ['c32', 'c128', 'cp', 'half', 'dbl', 'cnt', 'hist'] as const;

export type Hyp = Record<string, number>;

function wcons(a: Analysis, idx: number[], wt: number[]): Float64Array {
  const { F, Qp } = a;
  const out = new Float64Array(F);
  let ws = 0;
  idx.forEach((s, j) => {
    const w = Math.max(wt[j], 0) + 1e-12;
    ws += w;
    for (let k = 0; k < F; k++) out[k] += Qp[s * F + k] * w;
  });
  for (let k = 0; k < F; k++) out[k] /= ws;
  return out;
}

function localPeaks(a: Pick<Analysis, 'F' | 'fb' | 'inner'>, cons: Float64Array, n: number): { f: number[]; ci: Float64Array } {
  const { F, fb, inner } = a;
  const ci = Float64Array.from(cons, (v, k) => (inner[k] ? v : 0));
  const lm: number[] = [];
  for (let k = 1; k < F - 1; k++) if (ci[k] > ci[k - 1] && ci[k] >= ci[k + 1]) lm.push(k);
  lm.sort((i, j) => ci[j] - ci[i] || i - j);
  return { f: lm.slice(0, n).map((k) => interpPeak(fb, ci, k)), ci };
}

function maxOf(a: ArrayLike<number>): number {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
}

/** numpy.percentile (linear). */
function percentile(v: ArrayLike<number>, q: number): number {
  const s = Array.from(v).sort((x, y) => x - y);
  const pos = (q / 100) * (s.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function acAt(x: Float64Array, f: number, fs: number): number {
  const lf = fs / f, l0 = Math.floor(lf);
  return (1 - (lf - l0)) * autocorr(x, l0) + (lf - l0) * autocorr(x, l0 + 1);
}

const FFTS = new Map<number, RFFT>();
function winSpectra(x: Float64Array, fb: Float64Array, fs: number): Float64Array[] {
  const T = x.length, L = Math.floor((2 * T) / (NWIN + 1));
  const out: Float64Array[] = [];
  for (let i = 0; i < NWIN; i++) {
    const s0 = Math.floor((i * L) / 2);
    const seg = x.subarray(s0, s0 + L);
    const m = mean(seg), hw = hanning(seg.length);
    const xs = Float64Array.from(seg, (v, t) => (v - m) * hw[t]);
    const n = 1 << Math.ceil(Math.log2(seg.length * 8));
    if (!FFTS.has(n)) FFTS.set(n, new RFFT(n));
    const P = FFTS.get(n)!.power(xs);
    const fr = Float64Array.from({ length: n / 2 + 1 }, (_, k) => (k * fs) / n);
    const Pi = Float64Array.from(fb, (f) => interp(f, fr, P));
    const mx = maxOf(Pi) + 1e-12;
    for (let k = 0; k < Pi.length; k++) Pi[k] /= mx;
    out.push(Pi);
  }
  return out;
}

function winFeats(a: Analysis, Pw: Float64Array[], f: number, sfx: string): Hyp {
  const { fb, inner, F } = a;
  let m = Array.from(fb, (v) => Math.abs(v - f) < 0.04 * f);
  if (!m.some(Boolean)) {
    let best = Infinity;
    for (let k = 0; k < F; k++) best = Math.min(best, Math.abs(fb[k] - f));
    m = Array.from(fb, (v) => Math.abs(v - f) === best);
  }
  const rel = Pw.map((P) => { let r = -Infinity; for (let k = 0; k < F; k++) if (m[k] && P[k] > r) r = P[k]; return r; });
  const pk = Pw.map((P) => {
    let kb = 0, vb = -Infinity;
    for (let k = 0; k < F; k++) { const v = inner[k] ? P[k] : 0; if (v > vb) { vb = v; kb = k; } }
    return Math.abs(fb[kb] - f) < 0.06 * f ? 1 : 0;
  });
  return { [`win_min_${sfx}`]: Math.min(...rel), [`win_mean_${sfx}`]: mean(rel), [`win_pk_${sfx}`]: mean(pk) };
}

function contiguity(a: Analysis, idx: number[]): number {
  const G = a.gh * a.gw, set = new Set(idx);
  let n = 0;
  for (const i of idx) {
    const c = Math.floor(i / G), b = i % G, y = Math.floor(b / a.gw), x = b % a.gw;
    for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < a.gh && xx >= 0 && xx < a.gw && set.has(c * G + yy * a.gw + xx)) { n++; break; }
    }
  }
  return n / Math.max(idx.length, 1);
}

/** Mean pairwise Pearson correlation (upper triangle); NaN if a column is constant (as numpy.corrcoef). */
function meanCorr(cols: Float64Array[]): number {
  const n = cols.length, T = cols[0].length;
  const z = cols.map((c) => { const m = mean(c); return Float64Array.from(c, (v) => v - m); });
  const ss = z.map((c) => { let s = 0; for (let t = 0; t < T; t++) s += c[t] * c[t]; return s; });
  let tot = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let s = 0;
      for (let t = 0; t < T; t++) s += z[i][t] * z[j][t];
      tot += s / Math.sqrt(ss[i] * ss[j]); cnt++;
    }
  }
  return tot / cnt;
}

export type CandidateSources = 'local' | 'deformation';
export interface Pool { hyps: Hyp[]; waves: Float64Array[]; peaks: number[][]; rates: number[] }

export function addMotionEvidence(a: Analysis, pool: Pool, fs: number) {
  const references = peripheralMotion(a);
  pool.hyps.forEach((h, i) => Object.assign(h, motionEvidence(pool.waves[i], references, h.f, fs)));
}

export function hypotheses(a: Analysis, w: Float64Array, fs: number, sources?: CandidateSources): Pool {
  const { S, T, fb, F, inner, feats } = a;
  for (const n of ['peak_hz', 'prom_pool', 'logamp', 'prom', 'imp', 'ych', 'xch']) {
    if (!feats[n]) throw new Error(`hypotheses: analysis feature '${n}' missing`);
  }
  const PK = feats.peak_hz, PP = feats.prom_pool, LA = feats.logamp, PROM = feats.prom, IMP = feats.imp, Y = feats.ych, X = feats.xch;
  const ordW = argsortDesc(w);
  const o32 = ordW.slice(0, 32), o128 = ordW.slice(0, 128), op = argsortDesc(PP).slice(0, 64);
  const w32 = o32.map((s) => w[s]);
  const c32 = wcons(a, o32, w32), c128 = wcons(a, o128, o128.map((s) => w[s])), cp = wcons(a, op, op.map((s) => PP[s]));
  const L32 = localPeaks(a, c32, 4), L128 = localPeaks(a, c128, 3), Lp = localPeaks(a, cp, 3);
  const f0 = L32.f[0];
  const ww32 = w32.map((v) => Math.max(v, 0) + 1e-12), ws32 = ww32.reduce((u, v) => u + v, 0);
  const cols32 = columns(a, o32);
  const bb = fuse(cols32, ww32, ws32, T);
  const rc0 = countRate(fusedWave(cols32, ww32, ws32, T, f0, fs), f0 * 60, fs).rr;
  const src: [string, number][] = [
    ...L32.f.map((f) => ['c32', f] as [string, number]), ...L128.f.map((f) => ['c128', f] as [string, number]),
    ...Lp.f.map((f) => ['cp', f] as [string, number]), ['half', 0.5 * f0], ['dbl', 2 * f0],
    ...(Number.isFinite(rc0) ? [['cnt', rc0 / 60] as [string, number]] : []),
  ];
  const groups: { f: number; src: Set<string> }[] = [];
  for (const [s, f] of src) {
    if (!(fb[0] <= f && f <= fb[F - 1])) continue;
    const g = groups.find((h) => Math.abs(f - h.f) < 0.04 * h.f);
    if (g) g.src.add(s); else groups.push({ f, src: new Set([s]) });
  }
  const top32 = maxOf(L32.ci) + 1e-12, top128 = maxOf(L128.ci) + 1e-12, topp = maxOf(Lp.ci) + 1e-12;
  const inVals: number[] = [];
  for (let k = 0; k < F; k++) if (inner[k]) inVals.push(L32.ci[k]);
  let wsum = 0, ppSum = 0, nStrong = 0;
  for (let s = 0; s < S; s++) { wsum += w[s]; ppSum += PP[s]; if (w[s] > 0.5) nStrong++; }
  const laMed = median(LA);
  const ctx: Hyp = {
    act_med: laMed, act_p90: percentile(LA, 90), imp_med: median(IMP), cam: a.cam, jumps: a.nJumps,
    wmax: maxOf(w), n_strong: nStrong, cons_sharp: top32 / (mean(inVals) + 1e-12),
  };
  const set32 = new Set(o32);
  const hyps: Hyp[] = [], waves: Float64Array[] = [], peaks: number[][] = [], rates: number[] = [];
  const add = (h: Hyp, wave: Float64Array, marks: number[], rate: number) => {
    hyps.push(h);
    waves.push(wave);
    peaks.push(marks);
    rates.push(rate);
  };
  for (const g of groups) {
    const f = g.f;
    const near: number[] = [];
    for (let s = 0; s < S; s++) if (Math.abs(PK[s] - f) < 0.04 * f) near.push(s);
    const h: Hyp = { f, n_src: g.src.size, ...ctx };
    for (const s of SRCS) h[`src_${s}`] = g.src.has(s) ? 1 : 0;
    let wn = 0, ppn = 0;
    for (const s of near) { wn += w[s]; ppn += PP[s]; }
    Object.assign(h, {
      h32: interp(f, fb, c32) / top32, h128: interp(f, fb, c128) / top128, hp: interp(f, fb, cp) / topp, ratio0: f / f0,
      h32_2: interp(2 * f, fb, c32, undefined, 0) / top32, h32_05: interp(0.5 * f, fb, c32, 0) / top32,
      share_n: near.length / S, share_w: wn / (wsum + 1e-12), share_pp: ppn / (ppSum + 1e-12),
      sup32: near.filter((s) => set32.has(s)).length / o32.length, ac_bb: acAt(bb, f, fs),
    });
    const wv32 = fusedWave(cols32, ww32, ws32, T, f, fs);
    const cr32 = countRate(wv32, f * 60, fs);
    const ib32 = cr32.peaks.slice(1).map((v, i) => (v - cr32.peaks[i]) / fs);
    Object.assign(h, winFeats(a, winSpectra(wv32, fb, fs), f, '32'), {
      rc32: cr32.rr, ac32: acAt(wv32, f, fs), cv32: ib32.length > 2 ? std(ib32) / mean(ib32) : 1.0,
      agree32: Number.isFinite(cr32.rr) ? Math.abs(cr32.rr - f * 60) / (f * 60) : 1.0,
    });
    let local: { wave: Float64Array; peaks: number[]; rr: number } | undefined;
    if (near.length >= 3) {
      const idx = near.map((s) => [s, w[s] * PP[s]] as [number, number]).sort((u, v) => v[1] - u[1] || u[0] - v[0]).slice(0, 32).map((u) => u[0]);
      const cols = columns(a, idx);
      const wwh = idx.map((s) => Math.max(w[s], 0) + 1e-12), wsh = wwh.reduce((u, v) => u + v, 0);
      const { wave: wv, aligned } = fusedWaveAligned(cols, wwh, wsh, T, f, fs);
      const cr = countRate(wv, f * 60, fs);
      if (Number.isFinite(cr.rr)) local = { wave: wv, ...cr };
      const ib = cr.peaks.slice(1).map((v, i) => (v - cr.peaks[i]) / fs);
      Object.assign(h, {
        w_med: median(idx.map((s) => w[s])), w_max: Math.max(...idx.map((s) => w[s])),
        la_rel: median(idx.map((s) => LA[s])) - laMed, prom_med: median(idx.map((s) => PROM[s])),
        imp_h: median(idx.map((s) => IMP[s])), sp_y: std(idx.map((s) => Y[s])), sp_x: std(idx.map((s) => X[s])),
        coh: idx.length > 1 ? meanCorr(aligned) : 0, ac_h: acAt(wv, f, fs), ac_h2: f / 2 > 0.05 ? acAt(wv, f / 2, fs) : 0,
        cv: ib.length > 2 ? std(ib) / mean(ib) : 1.0, agree: Number.isFinite(cr.rr) ? Math.abs(cr.rr - f * 60) / (f * 60) : 1.0,
        rc: cr.rr, contig: contiguity(a, near), ...winFeats(a, winSpectra(wv, fb, fs), f, 'h'),
      });
    } else {
      Object.assign(h, { w_med: 0, w_max: 0, la_rel: 0, prom_med: 0, imp_h: 0, sp_y: 0, sp_x: 0, coh: 0, ac_h: 0, ac_h2: 0,
        cv: 1, agree: 1, rc: NaN, contig: 0, win_min_h: 0, win_mean_h: 0, win_pk_h: 0 });
    }
    add({ ...h, source_local: 0, source_deformation: 0, wave_ac: h.ac32, wave_cv: h.cv32,
      wave_agree: h.agree32, deform_power: 0 }, wv32, cr32.peaks, Number.isFinite(cr32.rr) ? cr32.rr : f * 60);
    if (sources && local) {
      add({ ...h, source_local: 1, source_deformation: 0, wave_ac: h.ac_h, wave_cv: h.cv,
        wave_agree: h.agree, deform_power: 0 }, local.wave, local.peaks, local.rr);
    }
  }
  if (sources === 'deformation') {
    for (const { f, wave, marks, rate, power } of deformationWaves(a, fs)) {
      const ibi = marks.slice(1).map((v, i) => v - marks[i]);
      add({ f, ratio0: f / f0, ...ctx, source_local: 0, source_deformation: 1, wave_ac: acAt(wave, f, fs),
        wave_cv: ibi.length > 2 ? std(ibi) / mean(ibi) : 1,
        wave_agree: marks.length >= 3 ? Math.abs(rate - 60 * f) / (60 * f) : 1, deform_power: power },
      wave, marks, rate);
    }
  }
  for (const c of RELC) {
    let mx = -Infinity;
    for (const h of hyps) if (!Number.isNaN(h[c]) && h[c] > mx) mx = h[c];
    for (const h of hyps) h[`${c}_d`] = h[c] - mx;
  }
  return { hyps, waves, peaks, rates };
}

/** Centered flow derivatives cancel rigid image translation before regional spectra are computed. */
export function deformationWaves(a: Pick<Analysis, 'T' | 'gh' | 'gw' | 'nch' | 'F' | 'fb' | 'inner' | 'X'>, fs: number) {
  const { T, gh, gw, F, X, fb, inner } = a;
  if (a.nch < 2 || gh < 3 || gw < 3) return [];
  const nb = gh * gw, nfft = 2 ** Math.ceil(Math.log2(T * 4));
  const transform = new RFFT(nfft), hann = hanning(T);
  const bins = Array.from(fb, (f) => Math.round(f * nfft / fs));
  const power = new Float64Array(nfft / 2 + 1);
  const active: { motion: Float64Array; spectrum: Float64Array; region: number }[] = [];
  for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
    const k = y * gw + x, vk = nb + k;
    const motion = Float64Array.from({ length: T }, (_, t) => (
      X[(k + 1) * T + t] - X[(k - 1) * T + t] + X[(vk + gw) * T + t] - X[(vk - gw) * T + t]
    ) / 2);
    const scale = std(motion);
    if (scale <= 1e-8) continue;
    const center = mean(motion);
    for (let t = 0; t < T; t++) motion[t] = (motion[t] - center) / (scale + 1e-9);
    transform.power(Float64Array.from(motion, (v, t) => v * hann[t]), power);
    const spectrum = Float64Array.from(bins, (bin, k) => inner[k] ? power[bin] : 0);
    const total = spectrum.reduce((sum, value) => sum + value, 0) + 1e-12;
    for (let k = 0; k < F; k++) spectrum[k] /= total;
    const region = 2 * +(y - 1 >= (gh - 2) / 2) + +(x - 1 >= (gw - 2) / 2);
    active.push({ motion, spectrum, region });
  }
  const regions = [active, ...Array.from({ length: 4 }, (_, i) => active.filter((x) => x.region === i))];
  const results: { f: number; wave: Float64Array; marks: number[]; rate: number; power: number }[] = [];
  regions.forEach((region, i) => {
    if (!region.length) return;
    const spec = new Float64Array(F);
    for (const { spectrum } of region) for (let k = 0; k < F; k++) spec[k] += spectrum[k] / region.length;
    for (const f of localPeaks(a, spec, i === 0 ? 2 : 1).f) {
      if (results.some((prior) => Math.abs(f - prior.f) < 0.04 * prior.f)) continue;
      const k = bins.reduce((best, _, j) => Math.abs(fb[j] - f) < Math.abs(fb[best] - f) ? j : best, 0);
      const best = [...region].sort((l, r) => r.spectrum[k] - l.spectrum[k]).slice(0, 12);
      const weights = best.map(({ spectrum }) => spectrum[k]);
      const total = weights.reduce((s, w) => s + w, 0);
      if (weights[0] <= 1e-12) continue;
      const { wave } = fusedWaveAligned(best.map(({ motion }) => motion), weights, total, T, f, fs);
      const count = countRate(wave, f * 60, fs);
      results.push({ f, wave, marks: count.peaks, rate: Number.isFinite(count.rr) ? count.rr : f * 60, power: mean(weights) });
    }
  });
  return results;
}

/** fusedWave that also returns the band-passed, sign-aligned columns (for the coherence feature). */
function fusedWaveAligned(cols: Float64Array[], ww: number[], wsum: number, T: number, f: number, fs: number) {
  const fc = bandCols(cols, f, fs);
  const aligned = fc.map((c) => {
    let dot = 0;
    for (let t = 0; t < T; t++) dot += c[t] * fc[0][t];
    return dot < 0 ? Float64Array.from(c, (v) => -v) : c;
  });
  const wave = new Float64Array(T);
  aligned.forEach((c, j) => { for (let t = 0; t < T; t++) wave[t] += (c[t] * ww[j]) / wsum; });
  return { wave, aligned };
}

/** Pairwise ranking: score_i = mean_j P(i beats j); returns scores aligned with hyps. */
export function rankHypotheses(hyps: Hyp[], ranker: HGB): number[] {
  const feats = ranker.features;
  const fields = feats.map((name) => {
    const colon = name.indexOf(':');
    return colon < 0 ? { op: 'd', key: name, f32: false } :
      { op: name.slice(0, colon), key: name.slice(colon + 1), f32: true };
  });
  const X = hyps.map((h) => fields.map(({ key, f32 }) => f32 ? Math.fround(h[key] ?? NaN) : h[key] ?? NaN));
  const n = hyps.length;
  const sc = new Array(n).fill(0);
  if (n === 1) return [0];  // as Python: a lone hypothesis has no pairs and keeps score 0
  const d = new Float64Array(feats.length);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      for (let k = 0; k < feats.length; k++) {
        const op = fields[k].op;
        if (op === 'd') {
          const delta = X[i][k] - X[j][k];
          d[k] = fields[k].f32 ? Math.fround(delta) : delta;
        }
        else d[k] = X[op === 'r' ? j : i][k];
      }
      s += 1 / (1 + Math.exp(-hgbRaw(ranker, d)));
    }
    sc[i] = s / (n - 1);
  }
  return sc;
}
