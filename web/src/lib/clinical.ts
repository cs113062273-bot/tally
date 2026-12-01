// Clinical reading of a count. Thresholds: WHO IMCI fast breathing (children), NEWS2 respiration (adults).
export type AgeBand = 'u2m' | 'm2_12' | 'y1_5' | 'adult';

export const AGE_BANDS: { id: AgeBand; label: string; short: string; threshold?: number }[] = [
  { id: 'u2m', label: 'Under 2 months', short: '<2 mo', threshold: 60 },
  { id: 'm2_12', label: '2–11 months', short: '2–11 mo', threshold: 50 },
  { id: 'y1_5', label: '12–59 months', short: '12–59 mo', threshold: 40 },
  { id: 'adult', label: 'Adult', short: 'Adult' },
];

// NEWS2 respiration rate sub-score bands: [lo, hi) and score
export const NEWS2: { lo: number; hi: number; score: number }[] = [
  { lo: 0, hi: 9, score: 3 }, { lo: 9, hi: 12, score: 1 }, { lo: 12, hi: 21, score: 0 },
  { lo: 21, hi: 25, score: 2 }, { lo: 25, hi: 200, score: 3 },
];
export const news2Score = (rr: number) => NEWS2.find((b) => rr < b.hi)!.score;

export type Verdict =
  | { kind: 'recount'; title: string; detail: string }
  | { kind: 'fast' | 'normal' | 'borderline'; title: string; detail: string }
  | { kind: 'news2'; score: number; title: string; detail: string };

/** Hidden-fast safety evidence from the engine (v6): per cut-off score and its threshold. */
export interface Safety { hFast?: Record<string, number>; tau?: number }

export function readCount(band: AgeBand, rr: number, hw90: number, ok: boolean, safety: Safety = {}): Verdict {
  if (!ok) {
    return {
      kind: 'recount', title: 'Count again',
      detail: `The motion signal was too unclear to give a reliable count (the 90% range would be ±${hw90.toFixed(1)}). Keep the camera still, frame the chest and belly, and count again.`,
    };
  }
  const lo = rr - hw90, hi = rr + hw90;
  const b = AGE_BANDS.find((x) => x.id === band)!;
  if (b.threshold) {
    const thr = b.threshold;
    if (lo >= thr) return { kind: 'fast', title: 'Fast breathing', detail: `At or above ${thr}/min for a child aged ${b.label.toLowerCase()}. Follow your IMCI chart for fast breathing.` };
    const h = safety.hFast?.[String(thr)];
    if (hi < thr && safety.tau !== undefined && h !== undefined && h >= safety.tau) {
      return { kind: 'borderline', title: 'Count again', detail: `The count is below ${thr}/min, but the camera also sees a strong rhythm at or above ${thr}/min. Fast, shallow breathing can hide behind slower movement, so count by hand before ruling out fast breathing.` };
    }
    if (hi < thr) return { kind: 'normal', title: 'Not fast breathing', detail: `Below the ${thr}/min threshold for a child aged ${b.label.toLowerCase()}.` };
    return { kind: 'borderline', title: 'Close to the threshold', detail: `The 90% range crosses ${thr}/min. Count again before classifying.` };
  }
  const sc = news2Score(rr);
  const span = [...new Set(NEWS2.filter((x) => x.hi > lo && x.lo <= hi).map((x) => x.score))].sort();
  return {
    kind: 'news2', score: sc, title: `NEWS2 respiration score ${sc}`,
    detail: span.length === 1 ? 'The whole 90% range falls in the same NEWS2 band.'
      : `The 90% range touches NEWS2 scores ${span.join(', ')}.`,
  };
}

/** A below-cut-off reading requires an independent full-minute tally. */
export function verifyReading(
  automated: Verdict, threshold: number | undefined, manual: number | null | undefined,
  range?: { low: number; high: number },
): Verdict {
  if (threshold === undefined) return automated;
  const hasManual = manual != null && manual > 0;
  if (automated.kind !== 'normal' && automated.kind !== 'fast') {
    return hasManual
      ? { kind: 'recount', title: 'Manual tally available', detail: 'The automated result is uncertain. Review the independent tally below.' }
      : automated;
  }
  if (hasManual) {
    if ((manual >= threshold) !== (automated.kind === 'fast')) {
      return { kind: 'recount', title: 'Counts disagree at the cut-off', detail: `The readings fall on different sides of ${threshold}/min. Check the breathing again.` };
    }
    if (automated.kind === 'normal') {
      if (range && (manual < range.low || manual > range.high)) {
        return { kind: 'recount', title: 'Counts disagree', detail: 'The manual tally falls outside the automated range. Review the two counts.' };
      }
      return { kind: 'normal', title: 'Both counts below the cut-off', detail: `The manual tally and the automated range are below ${threshold}/min.` };
    }
  }
  if (automated.kind === 'normal') {
    return { kind: 'recount', title: 'Manual check needed', detail: 'Verify the reading with a full minute of counting by hand.' };
  }
  return automated;
}
