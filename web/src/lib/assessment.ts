import type { Snapshot } from '../engine/worker';
import { AGE_BANDS, insufficientMotionVerdict, motionVerdict, readCount, verifyReading, type AgeBand, type Verdict } from './clinical';
import { rescueOutcome, type RescuePlan, type ReviewEdit } from './rescue';

export interface PreviousObservation {
  band: AgeBand | null;
  seconds: number;
  decision: string;
  detail?: string;
  manual: number | null;
  quality: { light: number; edge: number } | null;
}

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

export function assessmentState({ result, band, seconds, manual, plan, edits, reviewing, liveHalfRate = false, followUp = false, sameRecordingRepeat }: {
  result: Snapshot | null; band: AgeBand | null; seconds: number; manual?: number | null;
  plan: RescuePlan | null; edits: ReviewEdit[]; reviewing: boolean; liveHalfRate?: boolean; followUp?: boolean;
  sameRecordingRepeat?: string | null;
}) {
  const outcome = plan ? rescueOutcome(plan, edits) : null;
  const active = plan !== null && (reviewing || edits.length > 0);
  const pending = active ? outcome?.pending ?? 0 : 0;
  const uncertain = active ? outcome?.uncertain ?? 0 : 0;
  const reviewed = active && !pending && !uncertain && edits.length ? outcome?.count ?? null : null;
  const cutOff = AGE_BANDS.find(age => age.id === band)?.threshold;
  const crossed = reviewed !== null && manual != null && cutOff !== undefined && (reviewed >= cutOff) !== (manual >= cutOff);
  const fastInfant = seconds === 60 && band === 'u2m' && (manual ?? 0) >= 60;
  // A saved full-minute tally can reveal a factor-of-two conflict before Rescue is opened.
  const longPattern = seconds === 60 && (!!plan?.halfRate || liveHalfRate);
  const usedCount = pending || uncertain ? null : reviewed ?? manual ?? null;
  let verdict = result ? assessmentVerdict(result, band, seconds, usedCount) : null;
  let source: 'original hand tally' | 'reviewed hand tally' | 'AI only' | 'pending' | 'withheld' = usedCount === null ? 'AI only' : reviewed !== null ? 'reviewed hand tally' : 'original hand tally';
  if (result && result.gate !== 'available') source = 'withheld';
  else if (uncertain || crossed || fastInfant || longPattern || sameRecordingRepeat) {
    verdict = { kind: 'repeat', title: 'Repeat with a new minute', detail: uncertain ? 'A disputed event is unclear.'
      : crossed ? 'The reviewed tally crosses the age cut-off.' : fastInfant ? 'The original tally in an infant under two months reached 60/min.'
        : longPattern ? 'The event pattern may be half the actual rate.' : sameRecordingRepeat! };
    if (uncertain || pending) source = 'pending';
  } else if (pending) {
    verdict = { kind: 'recount', title: 'Review in progress', detail: 'Resolve the disputed events or start a fresh observation.' };
    source = 'pending';
  } else if (followUp && result && band && seconds === 60 && !usedCount && verdict?.kind !== 'repeat') {
    verdict = { kind: 'recount', title: 'Confirm the new minute by hand', detail: 'Save a full-minute hand tally from this observation.' };
    source = 'pending';
  } else if (reviewed !== null && result && band && seconds === 60 && verdict?.kind === 'fast'
    && Math.abs(reviewed - result.rr) > result.halfWidth['90']) {
    verdict = { kind: 'repeat', title: 'Repeat with a new minute', detail: 'The reviewed tally falls outside the AI interval.' };
  }
  const requiresNewObservation = verdict?.kind === 'repeat' || (result !== null && result.gate !== 'available'
    && (result.gate === 'insufficient' || !manual));
  return { outcome, active, pending, uncertain, reviewed, usedCount: source === 'withheld' || source === 'pending' ? null : usedCount,
    source, verdict, requiresNewObservation };
}
