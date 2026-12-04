import type { ReviewSignals, ReviewTrack } from '../engine/reviewSignals';
import type { ReviewWindow } from '../engine/reviewEvidence';
import { medianGap, rankRescue, type Discrepancy, type RescuePlan, type ReviewWindow as PlaybackWindow } from './rescue';

type Gap = { start: number; end: number; period: number; irregular: boolean };

/** Work within the operator's chronology when unmatched AI peaks break the merged interval. */
export function localLongGaps(marks: number[]): Gap[] {
  const fallback = medianGap(marks);
  if (marks.length < 5 || fallback < .45 || fallback > 5) return [];
  const gaps = marks.slice(1).map((time, i) => time - marks[i]);
  return gaps.flatMap((gap, index) => {
    const nearby = gaps.slice(Math.max(0, index - 5), index + 6).filter(d => d >= .55 * fallback && d <= 1.45 * fallback)
      .sort((a, b) => a - b);
    const local = nearby[Math.floor(nearby.length / 2)] ?? fallback;
    if (gap < 1.47 * local || gap > 3.25 * local) return [];
    const irregular = nearby.length < 3 || (nearby[nearby.length - 1] - nearby[0]) > .48 * local;
    return [{ start: marks[index], end: marks[index + 1], period: local, irregular }];
  });
}

function localPeaks(track: ReviewTrack, gap: Gap, marks: number[]) {
  const { start, end, period } = gap;
  const adjacent = marks.filter(time => (time <= start && time >= start - 2.1 * period) || (time >= end && time <= end + 2.1 * period));
  // Keep the phase offset below half a local cycle, including on slower clips.
  const tolerance = Math.min(1.05, .45 * period);
  const align = (peaks: number[]) => {
    const pairs = adjacent.flatMap(mark => {
      const peak = peaks.reduce<number | null>((nearest, value) => Math.abs(value - mark) <= tolerance
        && (nearest === null || Math.abs(nearest - mark) > Math.abs(value - mark)) ? value : nearest, null);
      return peak === null ? [] : [{ mark, offset: mark - peak }];
    });
    const shifts = pairs.map(p => p.offset).sort((a, b) => a - b);
    const offset = shifts[Math.floor(shifts.length / 2)] ?? 0;
    const coherent = pairs.filter(pair => Math.abs(pair.offset - offset) <= period * .23);
    const brackets = coherent.some(pair => pair.mark <= start) && coherent.some(pair => pair.mark >= end);
    const error = coherent.reduce((sum, pair) => sum + Math.abs(pair.offset - offset), 0);
    return { peaks, offset, count: brackets ? coherent.length : 0, error };
  };
  const phases = [align(track.positive), align(track.negative)].sort((a, b) => b.count - a.count || a.error - b.error);
  const best = phases[0];
  if (best.count < 3) return [];
  return best.peaks.map(time => time + best.offset).filter(time => time > start + .40 * period && time < end - .40 * period)
    .map(time => ({ time, source: track.name }));
}

export function localGapCandidates(plan: RescuePlan, signals: ReviewSignals, quality: ReviewWindow[], prior: Discrepancy[]) {
  const suggestions: Discrepancy[] = [];
  for (const gap of localLongGaps(plan.manualEvents)) {
    const span = gap.end - gap.start;
    const slots = Math.max(1, Math.round(span / gap.period) - 1);
    const peaks = signals.tracks.flatMap(track => localPeaks(track, gap, plan.manualEvents));
    for (let slot = 1; slot <= slots; slot++) {
      const center = gap.start + span * slot / (slots + 1);
      const neighbors = peaks.filter(peak => Math.abs(peak.time - center) <= .37 * gap.period);
      const options = neighbors.map(candidate => {
        const names = new Set(neighbors.filter(peak => Math.abs(candidate.time - peak.time) <= Math.min(.32, .23 * gap.period))
          .map(peak => peak.source));
        const regions = [...names].filter(name => name.startsWith('Region')).length;
        return { time: candidate.time, regions, fused: names.size > regions };
      }).sort((a, b) => b.regions - a.regions || Number(b.fused) - Number(a.fused) || Math.abs(a.time - center) - Math.abs(b.time - center));
      const candidate = options[0];
      if (!candidate || candidate.regions < 1) continue;
      const localRhythm = signals.spectra.some(s => Math.abs(s.time - candidate.time) <= 2 && s.concentration >= .55
        && s.rival < .42 && Math.abs(s.rate * gap.period / 60 - 1) <= .23);
      const supported = candidate.regions >= 2 && (candidate.fused || localRhythm || !gap.irregular)
        || candidate.fused && localRhythm && !gap.irregular;
      const window = quality.find(w => w.start <= candidate.time && w.end > candidate.time);
      const visible = window && window.luminance >= 28 && (window.contrast ?? 2) >= 1 && window.jumps < 3
        && Math.max(0, ...window.margins) < .35;
      if (!supported || !visible || [...prior, ...suggestions].some(event =>
        event.signal !== 'rhythm' && event.signal !== 'unreadable' && Math.abs(event.time - candidate.time) < .36 * gap.period)) continue;
      suggestions.push({ id: `local-gap-${Math.round(candidate.time * 1000)}`, time: candidate.time, source: 'shared',
        closePair: false, signal: 'observed', evidence: ['Motion aligned to nearby breaths',
          `${candidate.regions} ${candidate.regions === 1 ? 'image region' : 'image regions'}`, ...(localRhythm ? ['Local rhythm continues'] : [])] });
    }
  }
  return suggestions;
}

export function incorporateLocalGaps(plan: RescuePlan, prior: Discrepancy[], supplemental: Discrepancy[]) {
  const additions = [...prior];
  const modelEvents = [...plan.events];
  const radius = Math.min(.8, .35 * medianGap(plan.manualEvents));
  for (const proposal of supplemental) {
    const index = modelEvents.findIndex(event => event.source === 'model' && Math.abs(event.time - proposal.time) <= radius);
    if (index === -1) {
      additions.push(proposal);
      continue;
    }
    const original = modelEvents[index];
    modelEvents[index] = { ...original, independentSupport: true, evidence: proposal.evidence };
  }
  return { plan: { ...plan, events: modelEvents }, additions };
}

function stableRhythmPrompts(plan: RescuePlan, quality: ReviewWindow[]) {
  return localLongGaps(plan.manualEvents).flatMap((gap, index): Discrepancy[] => {
    const ratio = (gap.end - gap.start) / gap.period;
    if (gap.irregular || ratio < 1.70 || ratio > 2.30) return [];
    const time = (gap.start + gap.end) / 2;
    const window = quality.find(w => w.start <= time && time < w.end);
    if (!window || window.luminance < 28 || (window.contrast ?? 2) < 1 || window.jumps >= 3 || Math.max(0, ...window.margins) >= .35) return [];
    return [{ id: `rhythm-gap-${index}`, time, source: 'shared', closePair: false, signal: 'rhythm', evidence: ['Long gap in a steady hand-count rhythm'] }];
  });
}

/** Expose up to four seconds of clear-view rhythm gaps before the remaining event queue. */
export function prioritizeRhythmGaps(plan: RescuePlan, quality: ReviewWindow[], seconds: number, fs: number): RescuePlan {
  if (plan.windows.some(window => window.thresholdRelevant)) return plan;
  const rhythm = stableRhythmPrompts(plan, quality);
  if (!rhythm.length) return plan;
  const gapWindows = rankRescue({ ...plan, events: [] }, rhythm, seconds).windows;
  const front: PlaybackWindow[] = [];
  const shown: Discrepancy[] = [];
  let remaining = 4 * fs;
  for (const window of gapWindows) {
    const firstTick = Math.ceil(window.start * fs);
    const start = firstTick / fs;
    const length = Math.min(remaining, Math.ceil(window.end * fs) - firstTick);
    if (length <= 0) break;
    const end = (firstTick + length) / fs;
    const known = plan.events.filter(event => start <= event.time && event.time < end);
    const prompts = window.events.filter(event => start <= event.time && event.time < end
      && !known.some(prior => Math.abs(prior.time - event.time) < .35));
    shown.push(...prompts);
    front.push({ start, end, events: [...known, ...prompts].sort((a, b) => a.time - b.time),
      thresholdRelevant: false, rhythmReview: true });
    remaining -= length;
  }
  if (!front.length) return plan;
  const tail = front.reduce((windows, consumed) => windows.flatMap(window => {
    if (window.end <= consumed.start || consumed.end <= window.start) return [window];
    return [[window.start, Math.min(window.end, consumed.start)], [Math.max(window.start, consumed.end), window.end]]
      .filter(([start, end]) => end > start)
      .map(([start, end]) => ({ ...window, start, end, events: window.events.filter(event => start <= event.time && event.time < end) }));
  }), plan.windows);
  return { ...plan, events: [...plan.events, ...shown], windows: [...front, ...tail] };
}
