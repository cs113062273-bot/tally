import type { Analysis } from './analysis';
import { estimate, type Models } from './estimator';
import { assessMotion, readingGate } from './motionGuard';
import { clipVisibility, type frameVisibility } from './visibility';

export function evaluateReading(a: Analysis, models: Models, visibility: ReturnType<typeof frameVisibility>[]) {
  const estimation = estimate(a, models);
  const motion = assessMotion(a, estimation.wave, estimation.rr, models.params);
  const gate = readingGate(motion.state, a.T, models.params.fs, estimation.decision === 'ok', clipVisibility(visibility));
  return { estimation, motion, gate };
}
