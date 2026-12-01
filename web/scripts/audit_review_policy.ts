import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
let fastReference = 0;
let belowHeldForReview = 0;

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
  const automated = readCount(band, Number(row.rr), Number(row.hw90), row.decision === 'ok', {
    tau, hFast: { '40': Number(row.h40), '50': Number(row.h50), '60': Number(row.h60) },
  });
  const archived = call(automated);
  assert.equal(archived, row.call);
  const displayed = call(verifyReading(automated, threshold, undefined));
  v6[archived]++;
  noManual[displayed]++;
  if (actualFast && archived === 'notfast') v6.missed_fast++;
  if (actualFast && displayed === 'notfast') noManual.missed_fast++;
  if (archived === 'notfast' && displayed === 'recount') belowHeldForReview++;
}

assert.equal(keys.size, lines.length);
for (const band of AGE_BANDS) {
  const t = band.threshold;
  if (t === undefined) continue;
  const below = readCount(band.id, t - 5, 2, true);
  const above = readCount(band.id, t + 5, 2, true);
  assert.equal(verifyReading(below, t, null).title, 'Manual check needed');
  assert.equal(verifyReading(below, t, t - 1).title, 'Both counts below the cut-off');
  assert.equal(verifyReading(below, t, t).title, 'Counts disagree at the cut-off');
  assert.equal(verifyReading(above, t, t - 1).title, 'Counts disagree at the cut-off');
  assert.equal(verifyReading(below, t, 2, { low: t - 7, high: t - 3 }).title, 'Counts disagree');
  assert.equal(verifyReading(readCount(band.id, t, 2, true), t, t).title, 'Manual tally available');
}

console.log(JSON.stringify({
  cohort: 'Archived VEP stage-2 decisions, two retained sites',
  children: keys.size,
  fast_reference: fastReference,
  archived_v6: v6,
  display_without_manual: noManual,
  below_held_for_review: belowHeldForReview,
  interpretation: 'Policy replay without human tallies. Counts describe automated output and review workload.',
}, null, 2));
