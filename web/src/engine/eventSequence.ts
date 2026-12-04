import type { Analysis } from './analysis';
import { findPeaks, hanning, RFFT, std } from './dsp';
import { columns, countRate, fuse, estimate, type Estimate, type Models } from './estimator';
import { assessMotion } from './motionGuard';
import { removePeripheralPeriod } from './periodicResidual';

export interface EventEstimate { rate: number; peaks: number[]; wave: Float64Array }

function localCadence(wave: Float64Array, fs: number, hint: number) {
  const fftSize = 256;
  const width = Math.min(wave.length, Math.round(8 * fs));
  const spacing = Math.max(1, Math.round(2 * fs));
  const lo = Math.ceil(.15 * fftSize / fs), hi = Math.floor(1.5 * fftSize / fs);
  const bins = hi - lo + 1;
  const starts = Array.from({ length: Math.ceil((wave.length - width) / spacing) + 1 }, (_, i) => Math.min(i * spacing, wave.length - width));
  const taper = hanning(width), fft = new RFFT(fftSize), power = new Float64Array(fftSize / 2 + 1);
  const history: Uint16Array[] = [];
  let carry = new Float64Array(bins);
  for (const start of starts) {
    fft.power(wave.subarray(start, start + width).map((sample, i) => sample * taper[i]), power);
    const top = Math.max(...power.subarray(lo, hi + 1)) + 1e-10;
    const next = new Float64Array(bins), links = new Uint16Array(bins);
    for (let i = 0; i < bins; i++) {
      const f = (i + lo) * fs / fftSize;
      let best = -Infinity;
      for (let j = 0; j < bins; j++) {
        const value = carry[j] - 2 * Math.abs(Math.log((i + lo) / (j + lo)));
        if (value > best) { best = value; links[i] = j; }
      }
      next[i] = best + Math.log(.03 + power[i + lo] / top) - .18 * Math.abs(Math.log(f / Math.max(.15, hint / 60)));
    }
    carry = next;
    history.push(links);
  }
  let bin = carry.indexOf(Math.max(...carry));
  const frequencies = starts.map(() => 0);
  for (let i = history.length - 1; i >= 0; i--) {
    frequencies[i] = (bin + lo) * fs / fftSize;
    bin = history[i][bin];
  }
  return (tick: number) => frequencies[Math.max(0, Math.min(frequencies.length - 1, Math.round((tick - width / 2) / spacing)))];
}

/** Decode a path of observed positive peaks. Skips are allowed, and gaps never create additional events. */
export function decodeEventSequence(wave: Float64Array, fs: number, hint: number): EventEstimate {
  const cadence = localCadence(wave, fs, hint);
  const scale = Math.max(1e-9, std(wave));
  const normalized = wave.map(value => value / scale);
  const pool = findPeaks(normalized, .25, Math.round(.25 * fs));
  const scores = new Float64Array(pool.length), links = new Int32Array(pool.length).fill(-1);
  for (let i = 0; i < pool.length; i++) {
    const reward = .75 + .4 * Math.min(2, Math.max(0, normalized[pool[i]]));
    scores[i] = reward;
    for (let j = i - 1; j >= 0; j--) {
      const elapsed = (pool[i] - pool[j]) / fs;
      if (elapsed > 16) break;
      const cycles = elapsed * cadence((pool[i] + pool[j]) / 2);
      if (cycles < .58) continue;
      const nearest = Math.max(1, Math.round(cycles));
      const score = scores[j] + reward - 2.2 * Math.abs(cycles - nearest) - .36 * (nearest - 1);
      if (score > scores[i]) { scores[i] = score; links[i] = j; }
    }
  }
  const peaks: number[] = [];
  for (let i = scores.indexOf(Math.max(...scores)); i >= 0; i = links[i]) peaks.push(pool[i]);
  peaks.reverse();
  return { rate: peaks.length >= 3 ? 60 * (peaks.length - 1) * fs / (peaks[peaks.length - 1] - peaks[0]) : NaN, peaks, wave };
}

function regionalFusion(a: Analysis, e: Estimate) {
  const blocks = a.gh * a.gw;
  const regions = new Map<number, number[]>();
  const selected = Array.from(e.weights.keys()).sort((a, b) => e.weights[b] - e.weights[a]);
  for (const signal of selected) {
    const b = signal % blocks, x = b % a.gw, y = Math.floor(b / a.gw);
    if (!x || x === a.gw - 1 || !y || y === a.gh - 1 || e.weights[signal] < .52) continue;
    const tile = Math.floor(x * 3 / a.gw) + 3 * Math.floor(y * 3 / a.gh);
    const order = regions.get(tile) ?? [];
    if (order.length < 6) { order.push(signal); regions.set(tile, order); }
  }
  const traces = [...regions.values()].filter(order => order.length >= 3).map(order => {
    const weights = order.map(signal => e.weights[signal]);
    return fuse(columns(a, order), weights, weights.reduce((a, b) => a + b), a.T);
  }).sort((a, b) => std(b) - std(a));
  if (traces.length < 2) return e.wave;
  const kept = traces.slice(0, 3);
  return fuse(kept, kept.map(() => 1), kept.length, a.T);
}

export function eventResearch(a: Analysis, base: Estimate, models: Models) {
  const p = models.params;
  const roi = regionalFusion(a, base);
  const local = countRate(roi, base.rr, p.fs);
  const phase = removePeripheralPeriod(a, p);
  const corrected = phase.referenceRates.length ? estimate(phase.analysis, models) : base;
  const sequence = decodeEventSequence(roi, p.fs, base.rr);
  const robust = [base.rr, local.rr, corrected.rr, sequence.rate].filter(Number.isFinite).sort((a, b) => a - b);
  const center = robust[Math.floor((robust.length - 1) / 2)];
  const agree = Math.abs(sequence.rate - center) <= 6;
  const motion = assessMotion(a, base.wave, base.rr, p).state === 'failed';
  const recovered = motion && phase.referenceRates.length > 0 && corrected.decision === 'ok'
    && assessMotion(a, corrected.wave, corrected.rr, p).state === 'passed';
  const routed = recovered ? corrected.rr : agree && !motion ? sequence.rate : base.rr;
  return {
    local: { rate: local.rr, peaks: local.peaks, wave: roi }, sequence, corrected,
    consensus: center, routed, recovered, motion,
  };
}
