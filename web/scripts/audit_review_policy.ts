import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { AGE_BANDS, readCount, verifyReading, type AgeBand, type Verdict } from '../src/lib/clinical';

const data = new URL('../../results/vep/v6test/engine_test_scored.csv', import.meta.url);
const rule = new URL('../../results/frozen_rule6.json', import.meta.url);
const { safety_tau: tau } = JSON.parse(readFileSync(rule, 'utf8'));
const [header, ...lines] = readFileSync(data, 'utf8').trim().split(/\r?\n/);
const fields = header.split(',');
const keys = new Set<string>();
const call = (verdict: Verdict) => verdict.kind === 'fast' ? 'fast' : verdict.kind === 'normal' ? 'notfast' : 'recount';
const summarize = () => ({ fast: 0, notfast: 0, recount: 0, missed_fast: 0 });
const v6 = summarize();
const noManual = summarize();
const byReference = { fast: { fast: 0, notfast: 0, recount: 0 }, below: { fast: 0, notfast: 0, recount: 0 } };
let fastReference = 0;
let belowHeldForReview = 0;
let elevatedYoungInfants = 0;
const sharedErrorScenarios: { threshold: number; expert_count: number; lowest_agreeing_mark: number; highest_agreeing_mark: number }[] = [];

for (const line of lines) {
  const values = line.split(',');
  assert.equal(values.length, fields.length, 'Unexpected field layout in archived VEP table');
  const row = Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  keys.add(row.key);
  const age = Number(row.age_m);
  const band: AgeBand = age < 2 ? 'u2m' : age < 12 ? 'm2_12' : 'y1_5';
  const threshold = AGE_BANDS.find((option) => option.id === band)!.threshold!;
  assert.equal(threshold, Number(row.imci_thr));
  const actualFast = Number(row.ref) >= threshold;
  fastReference += Number(actualFast);
  const rr = Number(row.rr), hw90 = Number(row.hw90), ref = Number(row.ref);
  const range = { low: Math.max(0, rr - hw90), high: rr + hw90 };
  assert.ok(Number.isFinite(age) && age >= 0 && age < 60, `Invalid age for ${row.key}`);
  assert.ok([rr, hw90, ref].every(Number.isFinite), `Invalid rate or interval for ${row.key}`);
  const automated = readCount(band, rr, hw90, row.decision === 'ok', {
    tau, hFast: { '40': Number(row.h40), '50': Number(row.h50), '60': Number(row.h60) },
  });
  const archived = call(automated);
  assert.equal(archived, row.call);
  const displayed = call(verifyReading(automated, band, undefined, range));
  v6[archived]++;
  noManual[displayed]++;
  byReference[actualFast ? 'fast' : 'below'][displayed]++;
  if (actualFast && archived === 'notfast') {
    v6.missed_fast++;
    const low = Math.max(1, Math.ceil(range.low)), high = Math.min(threshold - 1, Math.floor(range.high));
    if (low <= high) {
      for (let marks = low; marks <= high; marks++) {
        assert.equal(verifyReading(automated, band, marks, range).kind, 'normal');
      }
      sharedErrorScenarios.push({ threshold, expert_count: ref, lowest_agreeing_mark: low, highest_agreeing_mark: high });
    }
  }
  if (actualFast && displayed === 'notfast') noManual.missed_fast++;
  if (archived === 'notfast' && displayed === 'recount') belowHeldForReview++;
  if (band === 'u2m' && archived === 'fast' && displayed === 'recount') elevatedYoungInfants++;
}

assert.equal(keys.size, 195);
assert.equal(keys.size, lines.length, 'Each child must appear once');
for (const band of AGE_BANDS) {
  const t = band.threshold;
  const below = readCount(band.id, t - 5, 2, true);
  const above = readCount(band.id, t + 5, 2, true);
  const lowRange = { low: t - 7, high: t - 3 };
  const highRange = { low: t + 3, high: t + 7 };
  const uncertainRange = { low: t - 2, high: t + 2 };
  assert.equal(verifyReading(below, band.id, null, lowRange).title, 'Manual check needed');
  assert.equal(verifyReading(below, band.id, t - 3, lowRange).title, 'Both counts below the cut-off');
  assert.equal(verifyReading(below, band.id, t - 3, { ...lowRange, high: t - 3.1 }).title, 'Counts disagree');
  assert.equal(verifyReading(below, band.id, t, lowRange).title, band.id === 'u2m' ? 'Repeat with a new minute' : 'Counts disagree at the cut-off');
  assert.equal(verifyReading(above, band.id, t - 1, highRange).title, band.id === 'u2m' ? 'Repeat with a new minute' : 'Counts disagree at the cut-off');
  assert.equal(verifyReading(above, band.id, undefined, highRange).kind, band.id === 'u2m' ? 'repeat' : 'fast');
  assert.equal(verifyReading(below, band.id, 2, lowRange).title, 'Counts disagree');
  assert.equal(verifyReading(readCount(band.id, t, 2, true), band.id, t, uncertainRange).title,
    band.id === 'u2m' ? 'Repeat with a new minute' : 'Manual tally available');
}

const result = JSON.stringify({
  cohort: 'Archived VEP stage-2 decisions, two retained sites',
  children: keys.size,
  fast_reference: fastReference,
  archived_v6: v6,
  display_without_manual: noManual,
  display_by_reference: byReference,
  below_held_for_review: belowHeldForReview,
  elevated_young_infants_held_for_repeat: elevatedYoungInfants,
  shared_error_scenarios: sharedErrorScenarios,
  interpretation: 'Offline policy replay. An unresolved result is not a correct fast-breathing detection. Shared-error scenarios use hypothetical tallies.',
}, null, 2) + '\n';
if (process.argv.includes('--write')) writeFileSync(new URL('../../results/vep/review_policy.json', import.meta.url), result);
console.log(result);
