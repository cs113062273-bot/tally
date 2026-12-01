// Targeted candidate availability and waveform checks with the existing TypeScript front end.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from '../src/engine/analysis';
import { countRate, estimate, type Models } from '../src/engine/estimator';
import { deformationWaves, hypotheses, rankHypotheses } from '../src/engine/hypotheses';
import { framesFromNpy } from './npy';

const fs = 10, T = 600, gh = 6, gw = 6, F = 277;
const fb = Float64Array.from({ length: F }, (_, k) => .12 + .005 * k);
const inner = Uint8Array.from(fb, (f) => +(f > .18 && f < 1.44));
const X = new Float64Array(2 * gh * gw * T);
for (let s = 0; s < 2 * gh * gw; s++) {
  for (let t = 0; t < T; t++) X[s * T + t] = Math.sin(2 * Math.PI * .72 * t / fs);
}
const analytic = { T, gh, gw, nch: 2, F, fb, inner, X };
assert.equal(deformationWaves(analytic, fs).length, 0, 'Translation cancels exactly');
for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let t = 0; t < T; t++) {
  const expansion = .05 * Math.sin(2 * Math.PI * 1.22 * t / fs);
  X[(y * gw + x) * T + t] += x * expansion;
  X[(gh * gw + y * gw + x) * T + t] += y * expansion;
}
const analyticRates = deformationWaves(analytic, fs).map((c) => c.rate);
assert.ok(analyticRates.some((r) => Math.abs(r - 73.2) < 1));
console.log('PASS rigid translation cancellation and deformation recovery at 73.2/min');

// A two-candidate tree isolates the feature wiring without training or relying on cohort labels.
const split = { baseline: 0, trees: [[[0, .5, 1, 2, 0, 0, 1], [0, 0, 0, 0, 1, -2, 0], [0, 0, 0, 0, 1, 2, 0]]] };
const h = [{ strength: .9, cam: .8 }, { strength: .1, cam: .8 }];
assert.equal(rankHypotheses(h, { ...split, features: ['cam'] })[0], rankHypotheses(h, { ...split, features: ['cam'] })[1]);
assert.ok(rankHypotheses(h, { ...split, features: ['c:cam'] }).every((v) => v > .5));
const fullScores = rankHypotheses(h, { ...split, features: ['l:strength'] });
assert.ok(fullScores[0] > .5 && fullScores[1] < .5);
assert.deepEqual(rankHypotheses(h, { ...split, features: ['r:strength'] }), [...fullScores].reverse());

const results = resolve('../results');
const cache = resolve(process.env.TALLY_CACHE ?? '../../data/cache', 'vep320');
const archive = JSON.parse(readFileSync(resolve(results, 'v7/hybrid_hypothesis_probe.json'), 'utf8'));
const folds = new Map(readFileSync(resolve(results, 'engine_eval_v7/vepdev_keys.txt'), 'utf8').trim().split(/\r?\n/)
  .map((line) => line.split(',') as [string, string]));
const cases: { key: string; reference: number; selected: number }[] = archive.cases
  .filter((c: { within_5: number; control: boolean }) => !c.within_5 || c.control);
assert.equal(cases.length, 8);
const output = [];
for (const c of cases) {
  const fold = folds.get(c.key);
  assert.notEqual(fold, undefined);
  const model: Models = JSON.parse(readFileSync(resolve(results, `fold_models_v7/models_fold${fold}.json`), 'utf8'));
  const raw = framesFromNpy(resolve(cache, `${c.key}.npy`));
  const a = analyze(raw.frames, raw.H, raw.W, model.params);
  const old = estimate(a, model);
  assert.ok(Math.abs(old.rr - c.selected) < 1e-7);
  const expanded = hypotheses(a, old.weights, model.params.fs, 'deformation');
  const nearest: Record<string, number | null> = {};
  for (const source of ['global', 'local', 'deformation']) {
    let best: number | null = null;
    expanded.hyps.forEach((hyp, j) => {
      const current = hyp.source_local ? 'local' : hyp.source_deformation ? 'deformation' : 'global';
      if (current !== source) return;
      const rate = expanded.rates[j];
      const replay = countRate(expanded.waves[j], hyp.f * 60, model.params.fs);
      assert.deepEqual(replay.peaks, expanded.peaks[j]);
      if (Number.isFinite(replay.rr)) assert.ok(Math.abs(replay.rr - rate) < 1e-7);
      if (best === null || Math.abs(rate - c.reference) < Math.abs(best - c.reference)) best = rate;
    });
    nearest[source] = best;
  }
  output.push({ ...c, nearest, available_within5: Object.fromEntries(Object.entries(nearest)
    .map(([source, rate]) => [source, rate !== null && Math.abs(rate - c.reference) <= 5])) });
  console.log(c.key, JSON.stringify(nearest));
}
writeFileSync(resolve(results, 'v7/candidate_source_probe.json'), JSON.stringify({
  scope: 'Seven prior missing candidates and one positive control. Actual v7 TypeScript analysis with frozen block weights.',
  analytic_translation_candidates: 0, analytic_deformation_rates: analyticRates, cases: output,
}, null, 2) + '\n', 'utf8');
