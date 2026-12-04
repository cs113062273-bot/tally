import assert from 'node:assert/strict';
import type { Snapshot } from '../src/engine/worker';
import { assessmentState } from '../src/lib/assessment';
import { AGE_BANDS } from '../src/lib/clinical';
import { incorporateLocalGaps, localGapCandidates, prioritizeRhythmGaps } from '../src/lib/localRescue';
import { halfRatePattern, planRescue, rankRescue, rescueOutcome, type Discrepancy, type ReviewEdit } from '../src/lib/rescue';

const marks = (count: number) => Array.from({ length: count }, (_, i) => i + .45);
const snapshot = (rr: number, width: number, gate = 'available') => ({ rr, halfWidth: { '90': width }, gate }) as Snapshot;
const original = marks(30);
const plan = planRescue(original, original, 60, 50);
const addition: Discrepancy = { id: 'extra', time: 37, source: 'shared', closePair: false, signal: 'observed' };
const second: Discrepancy = { ...addition, id: 'duplicate', time: 37.07 };
const ranked = rankRescue(plan, [addition, second], 60, 50);
const check = (edits: ReviewEdit[], override: Partial<Parameters<typeof assessmentState>[0]> = {}) => assessmentState({
  result: snapshot(34, 3), band: 'm2_12', seconds: 60, manual: original.length, plan: ranked, edits, reviewing: true, ...override,
});
assert.equal(check([]).source, 'pending');
assert.equal(check([{ event: addition, decision: 'uncertain' }]).requiresNewObservation, true);
const same = [{ event: addition, decision: 'breath' }, { event: second, decision: 'breath' }] satisfies ReviewEdit[];
assert.equal(check(same).usedCount, 31);
assert.equal(check(same).source, 'reviewed hand tally');
assert.equal(check(same).verdict?.title, 'Counts agree · observe again');
assert.equal(check(same, { result: snapshot(35, 3) }).verdict?.title, 'Counts disagree');
assert.equal(check(same, { result: snapshot(34, 3, 'motion') }).source, 'withheld');
assert.equal(check(same, { band: 'u2m', manual: 60 }).requiresNewObservation, true);

const halfMarks = marks(54).filter((_, i) => i % 2 === 0);
const halfPlan = planRescue(halfMarks, marks(54), 60, 50);
assert.equal(halfPlan.halfRate, 'manual');
const beforeOpening = check([], { plan: halfPlan, manual: halfMarks.length, result: snapshot(54, 3), reviewing: false });
assert.equal(beforeOpening.requiresNewObservation, true);
assert.match(beforeOpening.verdict?.detail ?? '', /half the actual rate/);
assert.equal(halfRatePattern(halfMarks.map(time => time + 12), marks(54)), 'manual', 'Live video time origin does not affect cadence');
assert.equal(halfRatePattern(marks(54), marks(54)), null);
assert.equal(check([], { plan: null, reviewing: false, manual: halfMarks.length, liveHalfRate: true }).requiresNewObservation, true);
const repeat = { plan: null, reviewing: false, followUp: true, result: snapshot(72, 4) };
assert.equal(check([], { ...repeat, manual: null }).verdict?.title, 'Confirm the new minute by hand');
assert.equal(check([], { ...repeat, manual: 72 }).verdict?.kind, 'fast');
assert.equal(check([], { ...repeat, manual: 34 }).verdict?.kind, 'recount');
assert.equal(check([], { ...repeat, manual: 72, band: 'u2m' }).requiresNewObservation, true);
assert.equal(check([], { ...repeat, manual: 72, result: snapshot(72, 4, 'quality') }).source, 'withheld');
assert.equal(check([], { ...repeat, followUp: false, manual: 72, sameRecordingRepeat: 'Suspected half-rate' }).requiresNewObservation, true);
assert.equal(check([], { plan: halfPlan, manual: halfMarks.length, result: snapshot(54, 3, 'motion'),
  reviewing: false }).source, 'withheld');

const move: ReviewEdit = { event: { id: 'manual-0', time: original[0], source: 'manual', closePair: false }, decision: 'breath', newTime: .74 };
const afterMove = rescueOutcome(ranked, [...same, move]);
assert.equal(afterMove.revisedEvents[0].time, .74);
assert.equal(afterMove.revisedEvents.length, afterMove.count);
assert.equal(rescueOutcome(ranked, [...same, move, { event: move.event, decision: 'not-breath' }]).count, 30);
assert.equal(rescueOutcome(ranked, [...same, move, { event: move.event, decision: 'undo' }]).revisedEvents[0].time, original[0]);
assert.deepEqual(plan.manualEvents, original);
for (const band of AGE_BANDS) {
  const manual = marks(band.threshold - 1);
  const model = [...manual, 59.9];
  const before = planRescue(manual, model, 60, band.threshold);
  const outcome = check(before.events.map(event => ({ event, decision: 'breath' })), {
    manual: manual.length, band: band.id, plan: before, result: snapshot(band.threshold + 1, 4),
  });
  assert.equal(outcome.usedCount, band.threshold);
  assert.equal(outcome.requiresNewObservation, true);
  assert.match(outcome.verdict?.detail ?? '', /crosses the age cut-off/);
}
const separated = rankRescue(plan, Array.from({ length: 14 }, (_, i) => ({
  ...addition, id: `close-${i}`, time: 35 + .57 * i,
})), 60, 50).windows.sort((a, b) => a.start - b.start);
assert.ok(separated.every((window, i) => i === 0 || separated[i - 1].end <= window.start));
assert.equal(separated.flatMap(window => window.events).length, 14);
const gapPlan = planRescue([2, 4, 6, 10, 12, 14], [2, 4, 6, 8.2, 10, 12, 14], 60, 50);
const shiftedTrace = [1.2, 3.2, 5.2, 7.2, 9.2, 11.2, 13.2];
const phaseSignals = { tracks: ['Region 1', 'Region 2'].map(name => ({ name, positive: shiftedTrace, negative: [] })), spectra: [] };
const visibility = [{ start: 0, end: 20, local: .12, margins: [.03], jumps: 0, luminance: 100, contrast: 7, events: [], intervals: [] }];
const backed = localGapCandidates(gapPlan, phaseSignals, visibility, []);
assert.equal(backed.length, 1);
assert.ok(Math.abs(backed[0].time - 8) < .01);
const combined = incorporateLocalGaps(gapPlan, [], backed);
assert.equal(combined.additions.length, 0);
assert.equal(combined.plan.events.length, gapPlan.events.length);
assert.ok(combined.plan.events.some(event => event.source === 'model' && event.independentSupport));
assert.equal(localGapCandidates(gapPlan, phaseSignals, [{ ...visibility[0], margins: [.4] }], []).length, 0);
const orderedGap = rankRescue(combined.plan, [], 60, 50);
const firstGap = prioritizeRhythmGaps(orderedGap, visibility, 60, 10);
assert.ok(firstGap.windows[0].rhythmReview && firstGap.windows[0].start <= 8 && firstGap.windows[0].end > 8);
const orderedOnce = [...firstGap.windows].sort((a, b) => a.start - b.start);
assert.ok(orderedOnce.every((window, i) => i === 0 || orderedOnce[i - 1].end <= window.start));
assert.ok(firstGap.windows.filter(window => window.rhythmReview).reduce((sum, window) => sum + window.end - window.start, 0) <= 4);
assert.equal(rescueOutcome(firstGap, []).count, gapPlan.manualCount, 'Playback priority must never add a breath');
const thresholdQueue = { ...orderedGap, windows: orderedGap.windows.map(window => ({ ...window, thresholdRelevant: true })) };
assert.equal(prioritizeRhythmGaps(thresholdQueue, visibility, 60, 10), thresholdQueue);
console.log('PASS review state, threshold safety, source counts, collision, moves, removal, undo, nonoverlapping windows');
