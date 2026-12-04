import { countRate } from '../engine/estimator';
import type { ReviewSignals } from '../engine/reviewSignals';
import type { ReviewWindow as QualityWindow } from '../engine/reviewEvidence';

export type EventSource = 'manual' | 'model' | 'shared' | 'operator';
export type ReviewDecision = 'breath' | 'not-breath' | 'uncertain' | 'undo';

export interface Discrepancy {
  id: string;
  time: number;
  source: EventSource;
  closePair: boolean;
  independentSupport?: boolean;
  evidence?: string[];
  signal?: 'observed' | 'rhythm' | 'unreadable';
}

export interface ReviewWindow {
  start: number;
  end: number;
  events: Discrepancy[];
  thresholdRelevant: boolean;
  rhythmReview?: boolean;
}

export interface ReviewEdit {
  event: Discrepancy;
  decision: ReviewDecision;
  newTime?: number;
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

export function halfRatePattern(manual: number[], model: number[]) {
  if (Math.min(manual.length, model.length) < 8) return null;
  const ratio = medianGap(manual) / medianGap(model);
  const countRatio = manual.length / model.length;
  return Math.abs(countRatio - 0.5) < .15 && Math.abs(ratio - 2) < .35 ? 'manual'
    : Math.abs(countRatio - 2) < .35 && Math.abs(ratio - 0.5) < .15 ? 'model' : null;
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
  const events: Discrepancy[] = [...unmatched(manual, manualMatches, 'manual'), ...unmatched(model, modelMatches, 'model')].sort((a, b) => a.time - b.time);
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
  const halfRate = halfRatePattern(manual, primary);
  return { manualCount: manual.length, modelCount: model.length, matched: pairs.length, phaseAdjusted, offset, tolerance, halfRate, events, windows,
    manualEvents: manual, modelEvents: model, paired: pairs };
}

export type RescuePlan = ReturnType<typeof planRescue>;

export type ReviewStrategy = 'interval' | 'spectrum' | 'regions' | 'estimators' | 'full' | 'without-regions' | 'without-spectrum' | 'without-quality';

export function sharedMissCandidates(plan: RescuePlan, signals: ReviewSignals, quality: QualityWindow[], strategy: ReviewStrategy = 'full') {
  const { manualEvents, modelEvents, paired, offset } = plan;
  if (manualEvents.length < 5 || modelEvents.length < 5) return [];
  const anchors = paired.length >= 5 ? paired.map(([i]) => manualEvents[i]) : manualEvents;
  const period = Math.min(medianGap(manualEvents), medianGap(modelEvents));
  if (period < .45 || period > 6) return [];
  const timeline = [...manualEvents, ...modelEvents.map(t => t + offset)].sort((a, b) => a - b);
  const observations = timeline.filter((t, i) => i === 0 || t - timeline[i - 1] >= period * .36);
  const aligned = signals.tracks.flatMap(track => {
    const options = [track.positive, track.negative].map(events => ({ events, ...reviewAlignment(anchors, events, period) }));
    options.sort((a, b) => b.pairs.length - a.pairs.length || a.error - b.error);
    const selected = options[0];
    if (selected.pairs.length < Math.max(4, Math.ceil(.50 * anchors.length))) return [];
    return selected.events.map(time => ({ time: time + selected.offset, name: track.name }));
  });
  const result: Discrepancy[] = [];
  for (let i = 1; i < observations.length; i++) {
    const left = observations[i - 1], right = observations[i], gap = right - left;
    const neighbors = observations.slice(Math.max(0, i - 5), i + 5);
    const normal = neighbors.slice(1).map((t, j) => t - neighbors[j]).filter(dt => dt >= .55 * period && dt <= 1.45 * period).sort((a, b) => a - b);
    const local = normal[Math.floor(normal.length / 2)] ?? period;
    if (gap < 1.52 * local || gap > 5 * local) continue;
    const clusterTolerance = Math.min(.35, local * .26);
    const available = aligned.filter(p => p.time > left + .55 * local && p.time < right - .55 * local);
    const count = Math.min(3, Math.max(1, Math.round(gap / local) - 1));
    for (let index = 1; index <= count; index++) {
      const expected = left + index * gap / (count + 1);
      const spectrum = signals.spectra.reduce<ReviewSignals['spectra'][number] | undefined>((closest, s) =>
        !closest || Math.abs(s.time - expected) < Math.abs(closest.time - expected) ? s : closest, undefined);
      const spectral = !!spectrum && spectrum.concentration >= .60 && spectrum.rival < .38
        && Math.abs(spectrum.rate * local / 60 - 1) <= .23;
      const window = quality.find(w => w.start <= expected && w.end > expected);
      const unreadable = !!window && (window.luminance < 28 || (window.contrast ?? 2) < 1 || window.jumps >= 3 || Math.max(...window.margins) >= .35);
      const clusters = available.filter(p => Math.abs(p.time - expected) <= .36 * local).map(center => {
        const group = available.filter(p => Math.abs(p.time - center.time) <= clusterTolerance);
        const sources = [...new Set(group.map(p => p.name))];
        const regions = sources.filter(name => name.startsWith('Region')).length;
        return { time: center.time, sources, regions, supports: sources.length - regions };
      }).sort((a, b) => b.regions - a.regions || b.supports - a.supports || Math.abs(a.time - expected) - Math.abs(b.time - expected));
      const candidate = clusters[0];
      const region = (candidate?.regions ?? 0) >= 2;
      const estimator = (candidate?.supports ?? 0) > 0;
      const observed = strategy === 'regions' ? region : strategy === 'estimators' ? estimator
        : strategy === 'without-regions' ? spectral && estimator : strategy === 'without-spectrum' ? region && estimator
          : region && (estimator || spectral);
      if (strategy === 'regions' && !region || strategy === 'estimators' && !estimator || strategy === 'spectrum' && !spectral) continue;
      const useSignal = strategy !== 'interval' && strategy !== 'spectrum' && observed && (!unreadable || strategy === 'without-quality');
      const signal = unreadable && strategy !== 'without-quality' ? 'unreadable' : useSignal ? 'observed' : 'rhythm';
      if (strategy.includes('without') && signal !== 'observed') continue;
      const time = useSignal ? candidate.time : expected;
      const evidence = ['Longer-than-usual gap'];
      if (useSignal && region && strategy !== 'without-regions') evidence.push(`${candidate.regions} image regions`);
      if (spectral && strategy !== 'interval' && strategy !== 'without-spectrum') evidence.push('Local rhythm continues');
      if (useSignal && estimator) evidence.push('Waveform evidence');
      if (signal === 'unreadable') evidence.push('Obscured motion or poor visibility');
      if (result.some(event => Math.abs(event.time - time) < local * .45)) continue;
      result.push({ id: `shared-${Math.round(time * 1000)}`, time, source: 'shared', closePair: false, evidence, signal });
    }
  }
  return result;
}

export function rankRescue(plan: RescuePlan, additions: Discrepancy[], seconds: number, threshold?: number): RescuePlan {
  const events = [...plan.events, ...additions].sort((a, b) => a.time - b.time);
  const windows: ReviewWindow[] = [];
  const period = Math.min(medianGap(plan.manualEvents), medianGap(plan.modelEvents));
  const padding = Math.min(1.05, Math.max(.52, period * .56));
  const direction = threshold !== undefined && plan.manualCount >= threshold ? 'manual' : 'increase';
  const canChangeSide = direction === 'manual'
    ? threshold !== undefined && plan.manualCount - events.filter(event => event.source === 'manual').length < threshold
    : threshold !== undefined && plan.manualCount + events.filter(event => event.source !== 'manual' && event.signal !== 'unreadable').length >= threshold;
  for (const event of events) {
    const start = Math.max(0, event.time - padding), end = Math.min(seconds, event.time + padding);
    const last = windows[windows.length - 1];
    const relevant = canChangeSide && (direction === 'manual' ? event.source === 'manual' : event.source !== 'manual' && event.signal !== 'unreadable');
    if (last && start < last.end && end - last.start <= 5) {
      last.end = Math.max(last.end, end);
      last.events.push(event);
      last.thresholdRelevant ||= relevant;
    } else {
      const boundary = last && last.end > start ? (last.events[last.events.length - 1].time + event.time) / 2 : start;
      if (last && last.end > boundary) last.end = boundary;
      windows.push({ start: boundary, end, events: [event], thresholdRelevant: relevant });
    }
  }
  const strength = (window: ReviewWindow) => window.events.filter(event => event.signal === undefined || event.signal === 'observed').length;
  const efficiency = (window: ReviewWindow) => strength(window) / (window.end - window.start);
  windows.sort((a, b) => Number(strength(b) > 0) - Number(strength(a) > 0)
    || Number(b.thresholdRelevant) - Number(a.thresholdRelevant)
    || Number(b.events.some(event => event.independentSupport)) - Number(a.events.some(event => event.independentSupport))
    || efficiency(b) - efficiency(a) || a.start - b.start);
  return { ...plan, events, windows };
}

export function rescueOutcome(plan: RescuePlan, edits: ReviewEdit[]) {
  const histories = new Map<string, { edit: ReviewEdit; order: number }[]>();
  for (const [order, edit] of edits.entries()) {
    const history = histories.get(edit.event.id) ?? [];
    if (edit.decision === 'undo') history.pop();
    else history.push({ edit, order });
    histories.set(edit.event.id, history);
  }
  const recent = [...histories.values()].flatMap(history => history[history.length - 1] ?? []).sort((a, b) => a.order - b.order);
  const applied = new Map(recent.map(({ edit }) => [edit.event.id, edit]));
  const events = new Map(plan.manualEvents.map((time, i) => [`manual-${i}`, { id: `manual-${i}`, time }]));
  for (const { event, decision } of applied.values()) if (event.source === 'manual' && decision === 'not-breath') events.delete(event.id);
  const conflicts = new Set<string>();
  for (const { event, decision, newTime } of applied.values()) {
    if (decision !== 'breath') continue;
    const time = newTime ?? event.time;
    const duplicate = [...events.values()].some(mark => mark.id !== event.id && Math.abs(mark.time - time) < .25);
    if (duplicate && event.source === 'manual') conflicts.add(event.id);
    if (!duplicate) events.set(event.id, { id: event.id, time });
  }
  const required = plan.events.filter(event => event.signal !== 'rhythm' && event.signal !== 'unreadable');
  const pending = required.filter(event => !applied.has(event.id)).length;
  const uncertain = [...applied.values()].filter(edit => edit.decision === 'uncertain').length + conflicts.size;
  const revisedEvents = [...events.values()].sort((a, b) => a.time - b.time);
  return { current: new Map([...applied].map(([id, edit]) => [id, edit.decision])), count: revisedEvents.length,
    uncertain, pending, revisedEvents, conflicts, latestEdit: recent[recent.length - 1]?.edit };
}
