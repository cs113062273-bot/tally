import assert from 'node:assert/strict';
import type { Snapshot } from '../src/engine/worker';
import { assessmentState } from '../src/lib/assessment';
import { AGE_BANDS } from '../src/lib/clinical';
import { planRescue, rankRescue, rescueOutcome, type Discrepancy, type ReviewEdit } from '../src/lib/rescue';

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
console.log('PASS review state, threshold safety, source counts, collision, moves, removal, undo, nonoverlapping windows');
