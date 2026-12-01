export interface ThresholdEvidence {
  fast: number;
  slow: number;
  contrast: number;
}

/** A duplicated candidate cannot gain votes by appearing in several signal sources. */
export function credibleFastEvidence(rates: number[], authenticity: number[], thresholds: readonly number[]) {
  const evidence: Record<string, ThresholdEvidence> = {};
  for (const threshold of thresholds) {
    let fast = 0, slow = 0;
    rates.forEach((rate, i) => {
      const probability = authenticity[i];
      if (rate >= threshold) fast = Math.max(fast, probability);
      else slow = Math.max(slow, probability);
    });
    evidence[String(threshold)] = { fast, slow, contrast: fast * (1 - slow) };
  }
  return evidence;
}
