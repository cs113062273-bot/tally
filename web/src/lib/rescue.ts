import { countRate } from '../engine/estimator';

export type EventSource = 'manual' | 'model';
export type ReviewDecision = 'breath' | 'not-breath' | 'uncertain';

export interface Discrepancy {
  id: string;
  time: number;
  source: EventSource;
  closePair: boolean;
}

export interface ReviewWindow {
  start: number;
  end: number;
  events: Discrepancy[];
  thresholdRelevant: boolean;
}

export interface ReviewEdit {
  event: Discrepancy;
  decision: ReviewDecision;
}

export function medianGap(events: number[]) {
  const gaps = events.slice(1).map((time, i) => time - events[i]).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity;
}

const MATCH = 1, SKIP_MANUAL = 2, SKIP_MODEL = 3;

/** Monotone one-to-one alignment. Maximize matched events, then minimize total timing error. */
export function matchEvents(manual: number[], model: number[], tolerance: number, offset = 0) {
  const columns = model.length + 1;
  const size = (manual.length + 1) * columns;
  const counts = new Uint16Array(size);
  const costs = new Float64Array(size);
  const steps = new Uint8Array(size);
  for (let i = 1; i <= manual.length; i++) {
    for (let j = 1; j <= model.length; j++) {
      const cell = i * columns + j;
      const up = cell - columns, left = cell - 1, diagonal = up - 1;
      const keepUp = counts[up] > counts[left] || (counts[up] === counts[left] && costs[up] <= costs[left]);
      const skipped = keepUp ? up : left;
      const distance = Math.abs(manual[i - 1] - model[j - 1] - offset);
      const aligned = distance <= tolerance && (counts[diagonal] + 1 > counts[skipped]
        || (counts[diagonal] + 1 === counts[skipped] && costs[diagonal] + distance < costs[skipped]));
      counts[cell] = aligned ? counts[diagonal] + 1 : counts[skipped];
      costs[cell] = aligned ? costs[diagonal] + distance : costs[skipped];
      steps[cell] = aligned ? MATCH : keepUp ? SKIP_MANUAL : SKIP_MODEL;
    }
  }
  const pairs: [number, number][] = [];
  let i = manual.length, j = model.length;
  while (i && j) {
    const step = steps[i * columns + j];
    if (step === MATCH) { pairs.push([--i, --j]); }
    else if (step === SKIP_MANUAL) i--;
    else j--;
  }
  return { pairs: pairs.reverse(), error: costs[size - 1] };
}

function reviewAlignment(manual: number[], model: number[], cadence: number) {
  const tolerance = Math.min(.32, Math.max(.14, cadence * .30));
  const unshifted = matchEvents(manual, model, tolerance);
  let best = unshifted, offset = 0;
  // Limit correction to less than half a cycle so a neighboring breath cannot explain a systematic delay.
  const limit = Math.floor(Math.min(.45, cadence * .43) * 20);
  for (let tick = -limit; tick <= limit; tick++) {
    if (!tick) continue;
    const shift = tick / 20;
    const attempt = matchEvents(manual, model, tolerance, shift);
    if (attempt.pairs.length > best.pairs.length || (attempt.pairs.length === best.pairs.length && attempt.error < best.error)) {
      best = attempt;
      offset = shift;
    }
  }
  const enough = best.pairs.length >= Math.max(4, Math.ceil(.65 * Math.min(manual.length, model.length)));
  const improvement = best.pairs.length >= unshifted.pairs.length + 2
    || (best.pairs.length === unshifted.pairs.length && unshifted.error - best.error > .06 * best.pairs.length);
  return enough && improvement ? { ...best, offset, tolerance } : { ...unshifted, offset: 0, tolerance };
}

export function alternatePhase(wave: Float64Array, rate: number, fs: number) {
  return countRate(wave.map(value => -value), rate, fs).peaks.map(tick => tick / fs);
}

export function planRescue(manualTimes: readonly number[], modelTimes: readonly number[], seconds: number, threshold?: number,
  oppositePhase: readonly number[] = [],
) {
  const sorted = (values: readonly number[]) => values.filter(t => Number.isFinite(t) && t >= 0 && t < seconds).sort((a, b) => a - b);
  const manual = sorted(manualTimes), primary = sorted(modelTimes), opposite = sorted(oppositePhase);
  const manualGap = medianGap(manual), modelGap = medianGap(primary);
  const cadence = Math.min(manualGap, modelGap, 2);
  const home = reviewAlignment(manual, primary, cadence);
  const alternative = opposite.length >= 4 && Math.abs(opposite.length - primary.length) <= 1
    ? reviewAlignment(manual, opposite, cadence) : null;
  const phaseAdjusted = alternative !== null && alternative.pairs.length >= Math.max(4, Math.ceil(.65 * Math.min(manual.length, opposite.length)))
    && alternative.pairs.length - home.pairs.length >= Math.max(2, Math.ceil(.15 * Math.min(manual.length, primary.length)));
  const model = phaseAdjusted ? opposite : primary;
  const { pairs, offset, tolerance } = phaseAdjusted ? alternative! : home;
  const manualMatches = new Set(pairs.map(([index]) => index));
  const modelMatches = new Set(pairs.map(([, index]) => index));
  const unmatched = (list: number[], matches: Set<number>, source: EventSource) => list.flatMap((time, i) => matches.has(i) ? [] : [{
    id: `${source}-${i}`, time, source,
    closePair: Math.min(time - (list[i - 1] ?? -Infinity), (list[i + 1] ?? Infinity) - time) < cadence * .6,
  }]);
  const events = [...unmatched(manual, manualMatches, 'manual'), ...unmatched(model, modelMatches, 'model')].sort((a, b) => a.time - b.time);
  const padding = Math.min(1.15, Math.max(.65, cadence * .75));
  const windows: ReviewWindow[] = [];
  for (const event of events) {
    const start = Math.max(0, event.time - padding), end = Math.min(seconds, event.time + padding);
    const last = windows[windows.length - 1];
    if (last && last.end >= start && end - last.start <= 5) {
      last.end = end;
      last.events.push(event);
    } else windows.push({ start, end, events: [event], thresholdRelevant: false });
  }
  if (threshold !== undefined) {
    const increasing = manual.length < threshold;
    const relevantSource = increasing ? 'model' : 'manual';
    const maximumChange = events.filter(event => event.source === relevantSource).length;
    const canCross = increasing ? manual.length + maximumChange >= threshold : manual.length - maximumChange < threshold;
    for (const window of windows) window.thresholdRelevant = canCross && window.events.some(event => event.source === relevantSource);
  }
  windows.sort((a, b) => Number(b.thresholdRelevant) - Number(a.thresholdRelevant)
    || b.events.length - a.events.length || a.start - b.start);
  const ratio = manualGap / modelGap;
  const countRatio = manual.length / model.length;
  const halfRate = Math.min(manual.length, model.length) >= 8 && Math.abs(countRatio - 0.5) < .15 && Math.abs(ratio - 2) < .35 ? 'manual'
    : Math.min(manual.length, model.length) >= 8 && Math.abs(countRatio - 2) < .35 && Math.abs(ratio - 0.5) < .15 ? 'model' : null;
  return { manualCount: manual.length, modelCount: model.length, matched: pairs.length, phaseAdjusted, offset, tolerance, halfRate, events, windows };
}

export type RescuePlan = ReturnType<typeof planRescue>;

export function rescueOutcome(plan: RescuePlan, edits: ReviewEdit[]) {
  const current = new Map(edits.map(edit => [edit.event.id, edit.decision]));
  let count = plan.manualCount, uncertain = 0, pending = 0;
  for (const event of plan.events) {
    const decision = current.get(event.id);
    if (decision === undefined) pending++;
    else if (decision === 'uncertain') uncertain++;
    else count += Number(decision === 'breath') - Number(event.source === 'manual');
  }
  return { current, count, uncertain, pending };
}
