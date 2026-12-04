import type { Analysis, Params } from './analysis';
import { hanning, RFFT } from './dsp';
import { motionEvidence, peripheralMotion } from './motionEvidence';
import type { Visibility } from './visibility';

export interface MotionMatch {
  axis: number;
  rate: number;
  rms: number;
  concentration: number;
  coherence: number;
  residual: number;
}

export type MotionCheck = 'passed' | 'failed' | 'insufficient';
export type ReadingGate = 'available' | 'motion' | 'insufficient' | 'quality' | 'dark' | 'flat';

export function readingGate(motion: MotionCheck, frames: number, fs: number, estimateOK: boolean, visibility: Visibility): ReadingGate {
  if (visibility !== 'visible') return visibility;
  if (motion === 'failed') return 'motion';
  if (motion === 'insufficient') return 'insufficient';
  if (frames < 20 * fs) return 'insufficient';
  if (!estimateOK) return 'quality';
  return 'available';
}

export function assessMotion(a: Analysis, wave: Float64Array, rate: number, p: Params) {
  if (a.T < 20 * p.fs || a.gh < 4 || a.gw < 4 || a.nch < 2 || !Number.isFinite(rate) || rate <= 0) {
    return { state: 'insufficient' as const, matches: [] as MotionMatch[] };
  }
  const matches = motionMatches(a, wave, rate, p);
  const state: MotionCheck = motionObscuresEstimate(matches) ? 'failed' : 'passed';
  return { state, matches };
}

/** Match the emitted waveform to frame-margin translation, expansion and rotation. */
export function motionMatches(a: Analysis, wave: Float64Array, rate: number, p: Params, references = peripheralMotion(a)): MotionMatch[] {
  if (a.T < 20 * p.fs || !Number.isFinite(rate) || rate <= 0) return [];
  const win = hanning(a.T);
  const fft = new RFFT(p.nfft), power = new Float64Array(p.nfft / 2 + 1);
  const step = p.fs / p.nfft;
  const lo = Math.ceil(p.band[0] / step), hi = Math.floor(p.band[1] / step);
  const normalization = 2 / (p.nfft * win.reduce((s, v) => s + v * v, 0));
  const center = rate / 60;
  return references.flatMap((reference, axis) => {
    fft.power(reference.map((v, t) => v * win[t]), power);
    let sum = 0, narrow = 0, best = -1;
    for (let k = lo; k <= hi; k++) {
      sum += power[k];
      if (Math.abs(k * step - center) > .065) continue;
      narrow += power[k];
      if (best < 0 || power[k] > power[best]) best = k;
    }
    if (sum <= 1e-10 || best < 0) return [];
    const f = best * step;
    const e = motionEvidence(wave, [reference], f, p.fs);
    return [{ axis, rate: f * 60, rms: Math.sqrt(narrow * normalization), concentration: narrow / sum,
      coherence: e.motion_coherence, residual: e.motion_residual }];
  });
}

export function motionObscuresEstimate(matches: MotionMatch[]): boolean {
  if (matches.some(({ rms, concentration, coherence, residual }) =>
    (rms >= .12 && concentration >= .60 && coherence >= .80 && residual <= .30)
    || (rms >= .50 && concentration >= .30 && coherence >= .92 && residual <= .15))) return true;
  // Several very stable peripheral axes can corroborate a weak trace from a local disturbance.
  return matches.filter(({ rms, concentration, coherence, residual }) => rms >= .025 && concentration >= .80
    && coherence >= .97 && residual <= .09).length >= 2;
}
