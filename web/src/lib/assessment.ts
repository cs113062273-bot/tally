import type { Snapshot } from '../engine/worker';
import { insufficientMotionVerdict, motionVerdict, readCount, verifyReading, type AgeBand, type Verdict } from './clinical';

export function assessmentVerdict(result: Snapshot, band: AgeBand | null, seconds: number, manual?: number | null): Verdict | null {
  switch (result.gate) {
    case 'motion': return motionVerdict;
    case 'insufficient': return insufficientMotionVerdict;
    case 'dark': return { kind: 'recount', title: 'Estimate withheld', detail: 'Add more light or count by hand.' };
    case 'flat': return { kind: 'recount', title: 'Estimate withheld', detail: 'Clear the camera view or count by hand.' };
    case 'quality': return { kind: 'recount', title: 'Estimate withheld', detail: 'The breathing signal is unclear. Count by hand or use a clearer recording.' };
  }
  if (!band || seconds < 60) return null;
  const width = result.halfWidth['90'];
  const automatic = readCount(band, result.rr, width, true, { hFast: result.hFast, tau: result.tau });
  return verifyReading(automatic, band, manual, { low: result.rr - width, high: result.rr + width });
}
