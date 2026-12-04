import type { Analysis, Params } from './analysis';
import { columns, fuse, fusedWave, type Estimate } from './estimator';
import { hanning, RFFT } from './dsp';
import { peripheralMotion } from './motionEvidence';
import { motionMatches } from './motionGuard';

export const MOTION_STEP = .5;
export const MOTION_SCALE = 1;
export const QUALITY_STEP = 5;
export const MOTION_AXES = ['Horizontal', 'Vertical', 'Expansion', 'Rotation'];

type Region = { label: string; wave: Float64Array };
export type RegionPoint = { x: number; y: number };
export type RegionName = 'Chest' | 'Belly';
type RegionSignal = { point: RegionPoint; weight: number; wave: Float64Array };

/** Region markers select model-supported signals in frame coordinates. */
export function markedRegion(signals: RegionSignal[], point: RegionPoint, fs: number) {
  const selected = signals.filter(({ point: p }) => Math.abs(p.x - point.x) <= .14 && Math.abs(p.y - point.y) <= .17);
  if (selected.length < 2) return null;
  const weights = selected.map(({ weight }) => weight);
  const waves = selected.map(({ wave }) => wave);
  const wave = fuse(waves, weights, weights.reduce((a, b) => a + b), waves[0].length);
  const window = hanning(wave.length);
  const power = new RFFT(1024).power(wave.map((v, i) => v * window[i]), new Float64Array(513));
  const lo = Math.ceil(.12 * 1024 / fs), hi = Math.floor(1.5 * 1024 / fs);
  let bin = lo;
  for (let k = lo + 1; k <= hi; k++) {
    if (power[k] > power[bin]) bin = k;
  }
  const total = power.subarray(lo, hi + 1).reduce((sum, value) => sum + value, 0);
  return total > 1e-6 ? { wave, peak: bin * fs * 60 / 1024, blocks: selected.length,
    concentration: power.subarray(Math.max(lo, bin - 2), Math.min(hi + 1, bin + 3)).reduce((sum, value) => sum + value, 0) / total } : null;
}
export interface ReviewWindow {
  start: number;
  end: number;
  local: number;
  margins: number[];
  jumps: number;
  luminance: number;
  contrast?: number;
  events: number[];
  intervals: (number | null)[];
}

export function reviewEvidence(a: Analysis, e: Estimate, p: Params, usable: boolean, luminance: number[], showDiagnostics = usable, contrast: number[] = []) {
  const { X, T, gh, gw } = a;
  const blocks = gh * gw;
  const margins = peripheralMotion(a);
  const windows: ReviewWindow[] = [];
  const motionBetween = (start: number, end: number) => {
    const motion = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      const u = b * T, v = (b + blocks) * T;
      let su = 0, sv = 0, square = 0;
      for (let t = start; t < end; t++) {
        const x = X[u + t], y = X[v + t];
        su += x;
        sv += y;
        square += x * x + y * y;
      }
      const n = end - start;
      motion[b] = Math.sqrt(Math.max(0, square / n - (su * su + sv * sv) / (n * n)));
    }
    return motion;
  };
  const maps = Array.from({ length: Math.ceil(T / (MOTION_STEP * p.fs)) }, (_, i) => {
    const center = Math.round(i * MOTION_STEP * p.fs);
    const start = Math.max(0, center - p.fs), end = Math.min(T, center + p.fs);
    return { start: start / p.fs, end: end / p.fs, motion: motionBetween(start, end) };
  });
  const step = QUALITY_STEP * p.fs;
  const events = usable && e.decision === 'ok' ? e.peaks.map((tick, i) => ({ tick,
    interval: i === 0 ? null : (tick - e.peaks[i - 1]) / p.fs,
  })) : [];
  for (let start = 0; start < T; start += step) {
    const end = Math.min(T, start + step);
    const motion = motionBetween(start, end);
    const interior = motion.filter((_, b) => b % gw > 0 && b % gw < gw - 1 && Math.floor(b / gw) > 0 && Math.floor(b / gw) < gh - 1);
    const peaks = events.filter(({ tick }) => start <= tick && tick < end);
    const brightness = luminance.slice(start, end);
    const detail = contrast.slice(start, end);
    windows.push({
      start: start / p.fs, end: end / p.fs,
      local: Math.sqrt(interior.reduce((sum, value) => sum + value ** 2, 0) / Math.max(1, interior.length)),
      margins: margins.map((axis) => {
        const segment = axis.subarray(start, end);
        const mean = segment.reduce((sum, v) => sum + v, 0) / segment.length;
        return Math.sqrt(segment.reduce((sum, v) => sum + (v - mean) ** 2, 0) / segment.length);
      }),
      jumps: a.jumpFrames.filter((t) => start <= t && t < end).length,
      luminance: brightness.reduce((sum, value) => sum + value, 0) / brightness.length,
      contrast: detail.length ? detail.reduce((sum, value) => sum + value, 0) / detail.length : undefined,
      events: peaks.map(({ tick }) => tick / p.fs),
      intervals: peaks.map(({ interval }) => interval),
    });
  }

  const regions: Region[] = [];
  const regionSignals: RegionSignal[] = [];
  if (usable && Number.isFinite(e.rr) && e.rr > 0) {
    const tiles = new Map<number, number>();
    for (let s = 0; s < a.S; s++) {
      if (e.weights[s] < .5) continue;
      const b = s % blocks, x = b % gw, y = Math.floor(b / gw);
      if (!x || x === gw - 1 || !y || y === gh - 1) continue;
      const tile = Math.floor(x * 10 / gw) + 10 * Math.floor(y * 7 / gh);
      const current = tiles.get(tile);
      if (current === undefined || e.weights[s] > e.weights[current]) tiles.set(tile, s);
    }
    const order = [...tiles.values()].sort((a, b) => e.weights[b] - e.weights[a]);
    columns(a, order).forEach((wave, i) => {
      const s = order[i], b = s % blocks;
      regionSignals.push({ wave, weight: e.weights[s], point: { x: (b % gw + .5) / gw, y: (Math.floor(b / gw) + .5) / gh } });
    });
    const interior = e.order.filter((s) => {
      const b = s % blocks, x = b % gw, y = Math.floor(b / gw);
      return x > 0 && x < gw - 1 && y > 0 && y < gh - 1;
    });
    for (const [label, upper] of [['Upper frame', true], ['Lower frame', false]] as const) {
      const order = interior.filter((s) => (Math.floor((s % blocks) / gw) < gh / 2) === upper);
      if (order.length < 3) continue;
      const weights = order.map((s) => Math.max(e.weights[s], 0) + 1e-12);
      if (weights.every((weight) => weight < 0.5)) continue;
      const wave = fusedWave(columns(a, order), weights, weights.reduce((sum, w) => sum + w, 0), T, e.rr / 60, p.fs);
      if (wave.some((value) => Math.abs(value) > 1e-6)) regions.push({ label, wave });
    }
    const edge = margins.map((wave) => ({ wave, power: wave.reduce((sum, sample) => sum + sample ** 2, 0) }))
      .sort((a, b) => b.power - a.power)[0];
    if (edge && edge.power > 1e-8) regions.push({ label: 'Frame edge', wave: edge.wave });
  }

  return {
    windows, maps, margins, regions, regionSignals, fs: p.fs, cell: p.cell, blockCells: p.bcells,
    spectrum: showDiagnostics ? Array.from(a.fb, (f, i) => ({ rate: f * 60, strength: e.consensus[i] })) : [],
    rhythms: showDiagnostics ? e.rhythms : [],
    octave: showDiagnostics ? e.octave : undefined,
    candidates: showDiagnostics ? e.candidates.map(({ wave, ...candidate }) => ({ ...candidate,
      matches: motionMatches(a, wave, Number.isFinite(candidate.eventRate) ? candidate.eventRate : candidate.spectralRate, p, margins),
    })) : [],
  };
}
