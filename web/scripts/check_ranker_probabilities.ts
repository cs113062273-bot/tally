import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankHypotheses } from '../src/engine/hypotheses';

const cases = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const maxByMode: Record<string, number> = {};
for (const { mode, key, hypotheses, model, scores } of cases) {
  const received = rankHypotheses(hypotheses, model);
  const maxError = Math.max(...received.map((v, i) => Math.abs(v - scores[i])));
  assert.ok(maxError < 1e-10, `${mode} on ${key}: score difference ${maxError}`);
  maxByMode[mode] = Math.max(maxByMode[mode] ?? 0, maxError);
}
console.log(JSON.stringify({ cases: cases.length, max_probability_error_by_mode: maxByMode }, null, 2));
