import { analyzeSignals, type Analysis, type Params } from './analysis';
import { butterBandpass, hanning, RFFT, sosfiltfilt, std } from './dsp';
import { peripheralMotion } from './motionEvidence';

function periodicReference(reference: Float64Array, params: Params): number | null {
  if (std(reference) < .035 || reference.length < 20 * params.fs) return null;
  const { fs, band, nfft } = params;
  const fft = new RFFT(nfft), power = new Float64Array(nfft / 2 + 1);
  const first = Math.ceil((band[0] + params.edge) * nfft / fs);
  const last = Math.floor((band[1] - params.edge / 2) * nfft / fs);
  const select = (values: Float64Array) => {
    const taper = hanning(values.length);
    fft.power(values.map((value, i) => value * taper[i]), power);
    let peak = first, total = 0;
    for (let k = first; k <= last; k++) {
      if (power[k] > power[peak]) peak = k;
      total += power[k];
    }
    const radius = Math.ceil(.05 * nfft / fs);
    let narrow = 0;
    for (let k = Math.max(first, peak - radius); k <= Math.min(last, peak + radius); k++) narrow += power[k];
    return { frequency: peak * fs / nfft, concentration: narrow / (total + 1e-12) };
  };
  const all = select(reference), halfway = Math.floor(reference.length / 2);
  const a = select(reference.subarray(0, halfway)), b = select(reference.subarray(halfway));
  return all.concentration >= .72 && a.concentration >= .60 && b.concentration >= .60
    && Math.abs(a.frequency - b.frequency) < .055 ? all.frequency : null;
}

/** Research-only nuisance regression. Rebuild the spectra from the residual signals. */
export function removePeripheralPeriod(a: Analysis, params: Params) {
  const references = peripheralMotion(a);
  const groups = new Map<number, Float64Array>();
  for (const reference of references) {
    const f = periodicReference(reference, params);
    if (f === null) continue;
    const prior = [...groups.keys()].find((g) => Math.abs(g - f) < .06);
    if (prior === undefined) groups.set(f, reference);
    else if (std(reference) > std(groups.get(prior)!)) groups.set(prior, reference);
  }
  if (!groups.size) return { analysis: a, referenceRates: [] };
  const copy = a.X.slice();
  for (const [f, reference] of groups) {
    const x = sosfiltfilt(butterBandpass(2, f - .055, f + .055, params.fs), reference);
    const y = Float64Array.from(x, (_, i) => (x[Math.min(i + 1, a.T - 1)] - x[Math.max(i - 1, 0)]) / 2);
    const inner = (left: ArrayLike<number>, right: ArrayLike<number>) => {
      let sum = 0;
      for (let i = 0; i < a.T; i++) sum += left[i] * right[i];
      return sum;
    };
    const xx = inner(x, x), yy = inner(y, y), xy = inner(x, y);
    const determinant = xx * yy - xy * xy;
    if (determinant < 1e-9) continue;
    for (let s = 0; s < a.S; s++) {
      const col = copy.subarray(s * a.T, (s + 1) * a.T);
      const sx = inner(col, x), sy = inner(col, y);
      const bx = (sx * yy - sy * xy) / determinant, by = (sy * xx - sx * xy) / determinant;
      for (let t = 0; t < a.T; t++) col[t] -= bx * x[t] + by * y[t];
    }
  }
  const analysis = analyzeSignals(copy, a.T, a.gh, a.gw, a.jumpFrames, params, a.feats.imp);
  analysis.cam = a.cam;
  return { analysis, referenceRates: [...groups.keys()].map((f) => f * 60) };
}
