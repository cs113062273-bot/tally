import type { Analysis } from './analysis';

type Complex = [number, number];

function coefficients(signal: ArrayLike<number>, f: number, fs: number): Complex[] {
  // Overlap lets a short clip contribute several phase observations, without treating FFT bins as replicates.
  const window = Math.min(signal.length, Math.round(10 * fs));
  const step = Math.max(1, Math.floor(window / 2));
  const kernel = Array.from({ length: window }, (_, i) => {
    const phase = 2 * Math.PI * f * i / fs;
    const taper = .5 - .5 * Math.cos(2 * Math.PI * i / Math.max(1, window - 1));
    return [Math.cos(phase) * taper, Math.sin(phase) * taper];
  });
  const values: Complex[] = [];
  for (let start = 0; start + window <= signal.length; start += step) {
    let re = 0, im = 0;
    for (let i = 0; i < window; i++) {
      re += signal[start + i] * kernel[i][0];
      im += signal[start + i] * kernel[i][1];
    }
    values.push([re, im]);
  }
  return values;
}

/** Use frame margins as nuisance proxies, including the radial and tangential flow of zoom and rotation. */
export function peripheralMotion(a: Pick<Analysis, 'T' | 'gh' | 'gw' | 'nch' | 'X'>): Float64Array[] {
  const { T, gh, gw, nch, X } = a;
  if (nch < 2 || gh < 4 || gw < 4) return [];
  const blocks = gh * gw;
  const reference = Array.from({ length: 4 }, () => new Float64Array(T));
  let n = 0, radius = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    if (x !== 0 && x !== gw - 1 && y !== 0 && y !== gh - 1) continue;
    const u0 = (y * gw + x) * T, v0 = u0 + blocks * T;
    const dx = 2 * x / (gw - 1) - 1, dy = 2 * y / (gh - 1) - 1;
    n++;
    radius += dx * dx + dy * dy;
    for (let t = 0; t < T; t++) {
      const u = X[u0 + t], v = X[v0 + t];
      reference[0][t] += u;
      reference[1][t] += v;
      reference[2][t] += dx * u + dy * v;
      reference[3][t] += dx * v - dy * u;
    }
  }
  return reference.map((signal, j) => signal.map((v) => v / (j < 2 ? n : radius)));
}

const norm = ([a, b]: Complex) => a * a + b * b;

export function motionEvidence(wave: Float64Array, references: Float64Array[], f: number, fs: number) {
  const y = coefficients(wave, f, fs);
  const power = y.reduce((sum, v) => sum + norm(v), 0);
  let coherence = 0, residual = 1, prominence = 0;
  if (y.length < 3 || power < 1e-12) return { motion_coherence: NaN, motion_residual: NaN, motion_prominence: NaN };
  for (const reference of references) {
    const x = coefficients(reference, f, fs);
    const xp = x.map(norm);
    const den = xp.reduce((sum, v) => sum + v, 0);
    if (den < 1e-8) continue;
    const cross = x.map(([a, b], i) => [a * y[i][0] + b * y[i][1], a * y[i][1] - b * y[i][0]] as Complex);
    const re = cross.reduce((sum, v) => sum + v[0], 0), im = cross.reduce((sum, v) => sum + v[1], 0);
    coherence = Math.max(coherence, (re * re + im * im) / (den * power));
    // Fit a complex transfer coefficient without the window being scored. A weak or unstable reference fails to predict it.
    let error = 0;
    for (let i = 0; i < x.length; i++) {
      const weight = den - xp[i] + .05 * den;
      const u = (re - cross[i][0]) / weight, v = (im - cross[i][1]) / weight;
      error += norm([y[i][0] - u * x[i][0] + v * x[i][1], y[i][1] - u * x[i][1] - v * x[i][0]]);
    }
    residual = Math.min(residual, error / power);
    const broadPower = reference.reduce((sum, value) => sum + value * value, 0) * fs;
    prominence = Math.max(prominence, den / (broadPower + 1e-12));
  }
  return { motion_coherence: Math.min(1, coherence), motion_residual: residual, motion_prominence: prominence };
}
