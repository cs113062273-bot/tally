// Web Worker: runs the streaming analyzer + estimator off the main thread.
import type { Estimate, Models } from './estimator';
import { StreamAnalyzer } from './stream';
import type { MotionCheck, MotionMatch, ReadingGate } from './motionGuard';
import { reviewEvidence } from './reviewEvidence';
import { frameVisibility } from './visibility';
import { evaluateReading } from './reading';
import { previewField, type MotionField } from './motionPreview';
import { independentReviewSignals, type ReviewSignals } from './reviewSignals';
import { inspectableMotion, type InspectionWindow } from './inspection';
import modelsJson from './models.json';

const shipped = modelsJson as unknown as Models;
let models = shipped;
let sa: StreamAnalyzer | null = null;
let visibility: ReturnType<typeof frameVisibility>[] = [];

export type ToWorker =
  | { type: 'start'; H: number; W: number; T: number; models?: Models }
  | { type: 'frame'; gray: Float32Array }
  | { type: 'cancel' };

export interface Snapshot {
  rr: number; rrPeak: number; rrCount: number; halfWidth: Estimate['halfWidth']; decision: Estimate['decision'];
  hFast: Estimate['hFast']; tau?: number;
  wave: Float64Array; peaks: number[]; heat: Float32Array; gh: number; gw: number; covered: number; T: number;
  nJumps: number; ms: number; motionObscured: boolean; gate: ReadingGate;
  motion: { state: MotionCheck; matches: MotionMatch[] };
  evidence: ReturnType<typeof reviewEvidence>;
  preview: MotionField | null;
  reviewSignals?: ReviewSignals;
  inspection?: InspectionWindow[];
}
export type FromWorker =
  | { type: 'progress'; t: number }
  | { type: 'final'; snap: Snapshot }
  | { type: 'error'; message: string };

function snapshot(): Snapshot | null {
  if (!sa) return null;
  const t0 = performance.now();
  const a = sa.analysis();
  if (!a) return null;
  const { estimation: e, motion, gate } = evaluateReading(a, models, visibility);
  const evidence = reviewEvidence(a, e, models.params, gate === 'available', visibility.map(({ brightness }) => brightness),
    gate === 'available' || gate === 'motion' || gate === 'quality', visibility.map(({ contrast }) => contrast));
  // per-block reliability, max over the three channels (u, v, intensity)
  const nb = a.gh * a.gw;
  const heat = new Float32Array(nb);
  for (let s = 0; s < a.S; s++) heat[s % nb] = Math.max(heat[s % nb], e.weights[s]);
  const preview = gate === 'available' || gate === 'motion' ? previewField(a, heat, models.params, gate === 'available') : null;
  const inspection = inspectableMotion(a, e, models.params, gate, evidence.windows);
  return {
    rr: e.rr, rrPeak: e.rrPeak, rrCount: e.rrCount, halfWidth: e.halfWidth, decision: e.decision,
    hFast: e.hFast, tau: models.safety?.tau,
    wave: e.wave, peaks: e.peaks, heat, gh: a.gh, gw: a.gw, covered: a.T, T: sa.T, nJumps: a.nJumps,
    ms: performance.now() - t0, motionObscured: gate === 'motion', gate, motion, evidence, preview,
    reviewSignals: gate === 'available' ? independentReviewSignals(a, e, models.params) : undefined,
    inspection,
  };
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === 'start') {
      models = m.models ?? shipped;
      sa = new StreamAnalyzer(m.H, m.W, m.T, models.params);
      visibility = [];
    } else if (m.type === 'cancel') {
      sa = null;
    } else if (m.type === 'frame' && sa) {
      visibility.push(frameVisibility(m.gray, sa.W));
      sa.push(m.gray);
      (self as unknown as Worker).postMessage({ type: 'progress', t: sa.t } satisfies FromWorker);
      if (sa.done) {
        const snap = snapshot();
        sa = null;
        if (!snap) throw new Error('No analysed frames');
        (self as unknown as Worker).postMessage({ type: 'final', snap } satisfies FromWorker);
      }
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', message: String(err) } satisfies FromWorker);
  }
};
