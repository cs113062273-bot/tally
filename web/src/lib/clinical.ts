// WHO IMCI age cut-offs for children under five.
export type AgeBand = 'u2m' | 'm2_12' | 'y1_5';

export const AGE_BANDS: { id: AgeBand; short: string; threshold: number }[] = [
  { id: 'u2m', short: '<2 mo', threshold: 60 },
  { id: 'm2_12', short: '2–11 mo', threshold: 50 },
  { id: 'y1_5', short: '12–59 mo', threshold: 40 },
];

export type Verdict = {
  kind: 'recount' | 'fast' | 'normal' | 'borderline' | 'repeat' | 'motion';
  title: string;
  detail: string;
};

/** Hidden-fast safety evidence from the engine (v6): per cut-off score and its threshold. */
export interface Safety { hFast?: Record<string, number>; tau?: number; motionObscured?: boolean }

export const motionVerdict: Verdict = {
  kind: 'motion', title: 'Movement obscured the count',
  detail: 'Frame-edge motion matched the estimate. Steady the camera or count by hand.',
};

export const insufficientMotionVerdict: Verdict = {
  kind: 'recount', title: 'Estimate withheld',
  detail: 'Too little footage to check for movement. Use a longer recording or count by hand.',
};

export function readCount(band: AgeBand, rr: number, hw90: number, ok: boolean, safety: Safety = {}): Verdict {
  if (safety.motionObscured) return motionVerdict;
  if (!ok) {
    return {
      kind: 'recount', title: 'Count again',
      detail: 'The breathing signal is unclear. Steady the camera and frame the chest and belly.',
    };
  }
  const lo = rr - hw90, hi = rr + hw90;
  const b = AGE_BANDS.find((x) => x.id === band)!;
  const thr = b.threshold;
  if (lo >= thr) return { kind: 'fast', title: 'Estimated fast breathing', detail: `The estimated range is at or above ${thr} breaths/min.` };
  const h = safety.hFast?.[String(thr)];
  if (hi < thr && safety.tau !== undefined && h !== undefined && h >= safety.tau) {
    return { kind: 'borderline', title: 'Count again', detail: 'A faster rhythm may be above the cut-off. Recount by hand.' };
  }
  if (hi < thr) return { kind: 'normal', title: 'Below the cut-off', detail: `The estimated range is below ${thr} breaths/min.` };
  return { kind: 'borderline', title: 'Close to the threshold', detail: `The 90% range crosses ${thr} breaths/min. Check the count by hand.` };
}

/** A below-cut-off reading requires an independent full-minute tally. */
export function verifyReading(
  automated: Verdict, band: AgeBand, manual: number | null | undefined,
  range: { low: number; high: number },
): Verdict {
  const threshold = AGE_BANDS.find((b) => b.id === band)!.threshold;
  const hasManual = manual != null && manual > 0;
  if (band === 'u2m' && (automated.kind === 'fast' || (hasManual && manual >= threshold))) {
    return {
      kind: 'repeat', title: 'Repeat with a new minute',
      detail: 'For infants under 2 months, count by hand for a new full minute after a reading of 60 breaths/min or more.',
    };
  }
  if (automated.kind === 'motion') return automated;
  if (automated.kind !== 'normal' && automated.kind !== 'fast') {
    return hasManual
      ? { kind: 'recount', title: 'Manual tally available', detail: 'The automated estimate is still uncertain.' }
      : automated;
  }
  if (hasManual) {
    if ((manual >= threshold) !== (automated.kind === 'fast')) {
      return { kind: 'recount', title: 'Counts disagree at the cut-off', detail: `The counts fall on opposite sides of ${threshold}/min. Recount by hand.` };
    }
    if (automated.kind === 'normal') {
      if (manual < range.low || manual > range.high) {
        return { kind: 'recount', title: 'Counts disagree', detail: 'The manual tally falls outside the estimated range.' };
      }
      return {
        kind: 'repeat', title: 'Counts agree · observe again',
        detail: 'Both counts used the same observation. Check a fresh minute before relying on a low result.',
      };
    }
  }
  if (automated.kind === 'normal') {
    return { kind: 'recount', title: 'Manual check needed', detail: 'Verify the reading with a full minute of counting by hand.' };
  }
  return automated;
}
