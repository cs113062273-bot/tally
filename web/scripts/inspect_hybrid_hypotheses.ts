// Inspect the v7 candidate pool on the VEP development cases selected by eval_hybrid.py.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from '../src/engine/analysis';
import { estimate, type Models } from '../src/engine/estimator';
import { hypotheses, rankHypotheses } from '../src/engine/hypotheses';
import { framesFromNpy } from './npy';

const cache = resolve(process.env.TALLY_CACHE ?? '../../data/cache', 'vep320');
const results = resolve('../results');
const input = JSON.parse(readFileSync(resolve(results, 'v7/hybrid_eval.json'), 'utf8'));
const folds = new Map(readFileSync(resolve(results, 'engine_eval_v7/vepdev_keys.txt'), 'utf8').trim().split(/\r?\n/)
  .map((line) => line.split(',') as [string, string]));
const cases: { key: string; ref: number; rr7: number }[] = input.shared_underestimates_gt10_vep.cases;
const controlKey = 'VEP_100-4957';
const archived = readFileSync(resolve(results, 'engine_eval_v7/vepdev.csv'), 'utf8')
  .split(/\r?\n/).find((row) => row.startsWith(`${controlKey},`));
assert.ok(archived);
const diagnostics = [];

for (const row of [...cases, { key: controlKey, ref: 80, rr7: Number(archived.split(',')[2]) }]) {
  const fold = folds.get(row.key);
  assert.ok(fold !== undefined, `Missing development fold for ${row.key}`);
  const models: Models = JSON.parse(readFileSync(resolve(results, `fold_models_v7/models_fold${fold}.json`), 'utf8'));
  assert.ok(models.ranker);
  const { frames, H, W } = framesFromNpy(resolve(cache, `${row.key}.npy`));
  const analysis = analyze(frames, H, W, models.params);
  const selected = estimate(analysis, models);
  assert.ok(Math.abs(selected.rr - row.rr7) < 1e-7, `Archive parity failed for ${row.key}`);
  const pool = hypotheses(analysis, selected.weights, models.params.fs);
  const scores = rankHypotheses(pool.hyps, models.ranker);
  const ranked = pool.hyps.map((hypothesis, i) => ({
    rate: Number.isFinite(hypothesis.rc32) ? hypothesis.rc32 : hypothesis.f * 60,
    center_rate: hypothesis.f * 60,
    score: scores[i],
  })).sort((a, b) => b.score - a.score);
  assert.ok(Math.abs(ranked[0].rate - selected.rr) < 1e-7);
  const nearest = ranked.reduce((best, candidate) =>
    Math.abs(candidate.rate - row.ref) < Math.abs(best.rate - row.ref) ? candidate : best);
  const hitCount = ranked.filter((candidate) => Math.abs(candidate.rate - row.ref) <= 5).length;
  diagnostics.push({ key: row.key, control: row.key === controlKey, reference: row.ref, selected: selected.rr,
    candidates: ranked.length, within_5: hitCount, nearest: { ...nearest, rank: ranked.indexOf(nearest) + 1 }, ranked });
  process.stdout.write(`${row.key} selected ${selected.rr.toFixed(2)} nearest ${nearest.rate.toFixed(2)} within_5 ${hitCount}\n`);
}
writeFileSync(resolve(results, 'v7/hybrid_hypothesis_probe.json'), JSON.stringify({
  scope: 'Development failure diagnosis and one positive control. Engine outputs verified against the archive.',
  cases: diagnostics,
}, null, 2) + '\n', 'utf8');
