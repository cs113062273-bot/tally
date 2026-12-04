import type { Analysis, Params } from './analysis';
import { hanning, RFFT } from './dsp';
import type { Estimate } from './estimator';
import { peripheralMotion } from './motionEvidence';
import type { ReadingGate } from './motionGuard';
import type { ReviewWindow } from './reviewEvidence';

export interface InspectionWindow { start: number; end: number; regions: number; rate: number; strength: number }

/** Localized motion for a visual check. The returned windows do not change a clip's gate or tally. */
export function inspectableMotion(a: Analysis, estimate: Estimate, p: Params, gate: ReadingGate, quality: ReviewWindow[]) {
  if (!(gate === 'quality' || gate === 'available' && a.T < 60 * p.fs) || a.T < 20 * p.fs) return [];
  const { T, gh, gw, X } = a;
  const blocks = gh * gw, edges = peripheralMotion(a);
  if (!edges.length) return [];
  const tiles = Array.from({ length: 6 }, () => [] as number[]);
  const order = Array.from({ length: 2 * blocks }, (_, index) => index)
    .sort((left, right) => estimate.weights[right] - estimate.weights[left]);
  for (const signal of order) {
    const b = signal % blocks, x = b % gw, y = Math.floor(b / gw);
    if (!x || !y || x === gw - 1 || y === gh - 1) continue;
    const tile = tiles[Math.floor(3 * x / gw) + 3 * Math.floor(2 * y / gh)];
    if (tile.length < 7 && !tile.some(other => other % blocks === b)) tile.push(signal);
  }
  const length = 12 * p.fs, hop = 6 * p.fs, fftSize = 512;
  const taper = hanning(length), fft = new RFFT(fftSize), binRate = 60 * p.fs / fftSize;
  const low = Math.ceil(12 / binRate), high = Math.floor(95 / binRate);
  function examine(trace: Float64Array) {
    const mean = trace.reduce((sum, value) => sum + value, 0) / trace.length;
    const rms = Math.sqrt(trace.reduce((sum, value) => sum + (value - mean) ** 2, 0) / trace.length);
    const bins = fft.power(trace.map((value, i) => (value - mean) * taper[i]), new Float64Array(fftSize / 2 + 1));
    const band = bins.subarray(low, high + 1);
    const total = band.reduce((sum, value) => sum + value, 0);
    return { rms, band, total, peak: Math.max(...band) };
  }
  const windows: InspectionWindow[] = [];
  for (let t = 0; t + length <= T; t += hop) {
    const start = t / p.fs, end = (t + length) / p.fs;
    const exposure = quality.filter(window => window.start < end && start < window.end);
    if (exposure.some(window => window.luminance < 28 || (window.contrast ?? 0) < 1 || window.jumps > 1
      || Math.max(0, ...window.margins) > .25)) continue;
    const nuisance = edges.map(edge => examine(edge.subarray(t, t + length)));
    const regional = tiles.map(tile => tile.map(signal => {
      const b = signal % blocks, x = 2 * (b % gw) / (gw - 1) - 1, y = 2 * Math.floor(b / gw) / (gh - 1) - 1;
      return examine(Float64Array.from({ length }, (_, index) => {
        const time = t + index;
        const affine = signal < blocks ? edges[0][time] + x * edges[2][time] - y * edges[3][time]
          : edges[1][time] + y * edges[2][time] + x * edges[3][time];
        return X[signal * T + time] - affine;
      }));
    }));
    const candidates: InspectionWindow[] = [];
    for (let k = Math.ceil(16 / binRate) - low; k <= Math.floor(90 / binRate) - low; k++) {
      const supports = (row: ReturnType<typeof examine>) => {
        const bins = row.band.subarray(Math.max(0, k - 3), k + 4);
        return Math.max(...bins) >= .78 * row.peak && bins.reduce((sum, value) => sum + value, 0) >= .44 * row.total;
      };
      if (nuisance.some(axis => axis.rms >= .065 && supports(axis))) continue;
      const active = regional.map(tile => tile.filter(row => row.rms >= .035 && supports(row))).filter(tile => tile.length >= 3);
      if (active.length < 2) continue;
      const strength = active.flat().reduce((sum, row) => sum + row.band[k] / row.total, 0);
      candidates.push({ start, end, regions: active.length, rate: (k + low) * binRate, strength });
    }
    candidates.sort((a, b) => b.regions - a.regions || b.strength - a.strength);
    if (candidates.length) windows.push(candidates[0]);
  }
  const selected: InspectionWindow[] = [];
  for (const window of windows.sort((a, b) => b.regions - a.regions || b.strength - a.strength)) {
    if (selected.some(prior => prior.start < window.end && window.start < prior.end)) continue;
    selected.push(window);
    if (selected.length === 2) break;
  }
  return selected;
}
