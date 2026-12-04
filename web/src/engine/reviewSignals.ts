import type { Analysis, Params } from './analysis';
import { columns, countRate, fuse, type Estimate } from './estimator';
import { decodeEventSequence } from './eventSequence';
import { hanning, RFFT } from './dsp';

export interface ReviewTrack {
  name: string;
  positive: number[];
  negative: number[];
}

export interface ReviewSignals {
  tracks: ReviewTrack[];
  spectra: { time: number; rate: number; concentration: number; rival: number }[];
}

export function independentReviewSignals(a: Analysis, e: Estimate, p: Params): ReviewSignals {
  if (a.T < 20 * p.fs || !Number.isFinite(e.rr)) return { tracks: [], spectra: [] };
  const tracks: ReviewTrack[] = [];
  const blocks = a.gh * a.gw;
  const tiles = Array.from({ length: 6 }, () => [] as number[]);
  const order = Array.from(e.weights.keys()).sort((i, j) => e.weights[j] - e.weights[i]);
  for (const signal of order) {
    const block = signal % blocks, y = Math.floor(block / a.gw), x = block % a.gw;
    if (e.weights[signal] < .53 || y === 0 || x === 0 || y === a.gh - 1 || x === a.gw - 1) continue;
    const tile = tiles[Math.floor(3 * x / a.gw) + 3 * Math.floor(2 * y / a.gh)];
    if (tile.length < 5 && !tile.some(other => other % blocks === block)) tile.push(signal);
  }
  const fromWave = (name: string, wave: Float64Array, decode: boolean): ReviewTrack => {
    const detect = (trace: Float64Array) => (decode ? decodeEventSequence(trace, p.fs, e.rr) : countRate(trace, e.rr, p.fs))
      .peaks.map(tick => tick / p.fs);
    return { name, positive: detect(wave), negative: detect(wave.map(v => -v)) };
  };
  const signals = tiles.flatMap((tile, i) => {
    if (tile.length < 3) return [];
    const weights = tile.map(signal => e.weights[signal]);
    const wave = fuse(columns(a, tile), weights, weights.reduce((x, y) => x + y, 0), a.T);
    const signal = fromWave(`Region ${i + 1}`, wave, false);
    return signal.positive.length >= 4 ? [signal] : [];
  });
  tracks.push(...signals, fromWave('Sequence', e.wave, true), fromWave('Waveform', e.wave, false));

  const nfft = 256, fft = new RFFT(nfft), power = new Float64Array(nfft / 2 + 1);
  const length = Math.round(8 * p.fs), hop = Math.round(2 * p.fs);
  const win = hanning(length);
  const lo = Math.ceil(.15 * nfft / p.fs), hi = Math.floor(1.5 * nfft / p.fs);
  const spectra = [];
  for (let start = 0; start + length <= e.wave.length; start += hop) {
    fft.power(e.wave.subarray(start, start + length).map((v, i) => v * win[i]), power);
    const band = power.subarray(lo, hi + 1);
    const strongest = band.indexOf(Math.max(...band)) + lo;
    const sum = band.reduce((x, y) => x + y, 0);
    const near = band.reduce((s, v, i) => Math.abs(i + lo - strongest) <= 2 ? s + v : s, 0);
    const rival = band.reduce((s, v, i) => Math.abs(i + lo - strongest) >= 5 ? Math.max(s, v) : s, 0);
    spectra.push({ time: (start + length / 2) / p.fs, rate: strongest * 60 * p.fs / nfft,
      concentration: sum > 1e-8 ? near / sum : 0, rival: rival / Math.max(1e-8, power[strongest]) });
  }
  return { tracks, spectra };
}
