import type { Snapshot } from '../src/engine/worker';
import { assessmentState } from '../src/lib/assessment';
import { rescueOutcome, type RescuePlan, type ReviewEdit } from '../src/lib/rescue';

type Decision = ReturnType<typeof assessmentState>;

function classify(state: Decision, point: number, truthCount: number, threshold: number, result: Snapshot) {
  const rightSide = (point >= threshold) === (truthCount >= threshold);
  switch (state.verdict?.kind) {
    case 'fast':
    case 'normal': {
      const saidFast = state.verdict.kind === 'fast';
      return saidFast === (truthCount >= threshold) ? 'correct-completion' : 'wrong-completion';
    }
    default: {
      if (!state.requiresNewObservation) return 'pending-or-recount';
      // Score a repeat against the true count, residual disagreement and the existing
      // same-observation low-result policy. A correct side alone does not make a half-count safe.
      const expectedRepeat = !rightSide || Math.abs(point - truthCount) > 2
        || (result.rr >= threshold) !== (point >= threshold) || result.rr + result.halfWidth['90'] < threshold;
      return expectedRepeat ? 'appropriate-repeat' : 'potentially-unnecessary-repeat';
    }
  }
}

/** A reference-guided operator may act only on timestamps that have been reviewed. */
export function replayPolicy(result: Snapshot, plan: RescuePlan, inspected: Set<number>, omitted: number[], spurious: number[],
  truthCount: number, cutoff: number, fs: number) {
  const saw = (time: number) => inspected.has(Math.floor(time * fs));
  const edits: ReviewEdit[] = [];
  for (const event of plan.events.filter(event => event.signal !== 'unreadable' && saw(event.time))) {
    edits.push({ event, decision: event.source === 'manual' && !spurious.includes(event.time) ? 'breath' : 'not-breath' });
  }
  for (const time of spurious.filter(saw)) {
    const index = plan.manualEvents.indexOf(time);
    if (index !== -1 && !edits.some(edit => edit.event.id === `manual-${index}`)) {
      edits.push({ event: { id: `manual-${index}`, time, source: 'manual', closePair: false }, decision: 'not-breath' });
    }
  }
  for (const time of omitted.filter(saw)) edits.push({
    event: { id: `oracle-${time}`, time, source: 'operator', closePair: false }, decision: 'breath',
  });
  const common = { result, band: 'm2_12' as const, seconds: 60, manual: plan.manualCount };
  const previous = assessmentState({ ...common, plan: null, reviewing: false, edits: [] });
  const immediate = assessmentState({ ...common, plan, reviewing: false, edits: [] });
  const after = assessmentState({ ...common, plan, reviewing: true, edits });
  const finalCount = rescueOutcome(plan, edits).count;
  return { previous: classify(previous, plan.manualCount, truthCount, cutoff, result),
    immediate: classify(immediate, plan.manualCount, truthCount, cutoff, result),
    after: classify(after, finalCount, truthCount, cutoff, result), finalCount,
    finalPointWrong: (finalCount >= cutoff) !== (truthCount >= cutoff), halfRate: plan.halfRate, pending: after.pending };
}
