import type { Analysis, Params } from './analysis';
import { hanning, RFFT } from './dsp';
import type { Estimate } from './estimator';
import { peripheralMotion } from './motionEvidence';

export interface FastReviewWindow { start: number; end: number; rate: number; regions: number; strength: number }
export interface FastReview { rate: number; windows: FastReviewWindow[] }

/** An independent, unphased regional screen. It supplies footage to inspect, never a replacement RR. */
export function fastReviewWindows(a: Analysis, estimation: Estimate, params: Params) {
  const fs = params.fs;
  if (a.T !== 60 * fs || !Number.isFinite(estimation.rr) || estimation.rr >= 60) return [];
  const blocks = a.gh * a.gw;
  const regions = Array.from({ length: 6 }, () => [] as number[]);
  const order = Array.from({ length: Math.min(2 * blocks, estimation.weights.length) }, (_, i) => i)
    .sort((a, b) => estimation.weights[b] - estimation.weights[a]);
  for (const signal of order) {
    const block = signal % blocks, y = Math.floor(block / a.gw), x = block % a.gw;
    if (x === 0 || x === a.gw - 1 || y === 0 || y === a.gh - 1 || estimation.weights[signal] < .48) continue;
    const region = regions[Math.floor(3 * x / a.gw) + 3 * Math.floor(2 * y / a.gh)];
    if (region.length < 5 && !region.some(prior => prior % blocks === block)) region.push(signal);
  }
  const usable = regions.filter(region => region.length >= 3);
  const edges = peripheralMotion(a);
  if (usable.length < 3 || !edges.length) return [];
  const length = 10 * fs, nfft = 512, fft = new RFFT(nfft), taper = hanning(length);
  const binRate = fs * 60 / nfft;
  const first = Math.ceil(14 / binRate), last = Math.floor(95 / binRate);
  const power = (trace: Float64Array) => {
    const mean = trace.reduce((sum, value) => sum + value, 0) / trace.length;
    const fftPower = fft.power(trace.map((value, i) => (value - mean) * taper[i]), new Float64Array(nfft / 2 + 1));
    const band = fftPower.subarray(first, last + 1);
    const total = band.reduce((sum, value) => sum + value, 0);
    const top = Math.max(...band);
    const rms = Math.sqrt(trace.reduce((sum, value) => sum + (value - mean) ** 2, 0) / trace.length);
    return { band, top, total, rms };
  };
  const windows: FastReviewWindow[] = [];
  for (let start = 0; start + length <= a.T; start += length) {
    const regional = usable.map(region => region.map(signal => power(a.X.subarray(signal * a.T + start, signal * a.T + start + length))));
    const nuisance = edges.map(edge => power(edge.subarray(start, start + length)));
    const strongest: FastReviewWindow[] = [];
    for (let k = Math.ceil(Math.max(38, estimation.rr + 10) / binRate) - first; k <= last - first; k++) {
      if (k < 3 || k + 3 >= last - first) continue;
      const matches = (row: ReturnType<typeof power>) => {
        const peak = Math.max(...row.band.subarray(k - 2, k + 3));
        const concentration = row.band.subarray(k - 3, k + 4).reduce((sum, value) => sum + value, 0) / Math.max(1e-9, row.total);
        return peak >= .77 * row.top && concentration >= .30;
      };
      const supporting = regional.filter(region => region.filter(row => row.rms >= .025 && matches(row)).length >= 2).length;
      if (supporting < 2 || nuisance.some(row => row.rms >= .075 && matches(row))) continue;
      const score = regional.reduce((sum, region) => sum + region.reduce((weight, row) => weight +
        row.band[k] / Math.max(1e-9, row.total), 0) / region.length, 0);
      strongest.push({ start: start / fs, end: (start + length) / fs, rate: (k + first) * binRate, regions: supporting, strength: score });
    }
    strongest.sort((a, b) => b.regions - a.regions || b.strength - a.strength);
    if (strongest.length) windows.push(strongest[0]);
  }
  return windows;
}

export function fasterMotionReview(windows: FastReviewWindow[], threshold: number, estimate: number): FastReview | null {
  if (estimate >= threshold) return null;
  const supported = windows.filter(window => window.rate >= threshold && window.rate - estimate >= 10);
  const groups = supported.map(anchor => supported.filter(window => Math.abs(window.rate - anchor.rate) <= 6));
  groups.sort((a, b) => b.length - a.length || b.reduce((sum, window) => sum + window.strength, 0)
    - a.reduce((sum, window) => sum + window.strength, 0));
  const best = groups[0];
  return best?.length >= 2 ? { rate: best.reduce((sum, window) => sum + window.rate, 0) / best.length, windows: best } : null;
}

export function corroboratedFasterMotion(hint: FastReview | null, threshold: number, estimate: number): FastReview | null {
  return hint && hint.windows.length >= 3 && hint.rate >= threshold + 5 && hint.rate >= estimate + 16 ? hint : null;
}
