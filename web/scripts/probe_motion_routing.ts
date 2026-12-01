// Research prototype: compute a camera track once and run the second expert only to check a below-cut-off call.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze, STAB_MIN_SPREAD } from '../src/engine/analysis';
import { callAt, estimate, type Call, type Models } from '../src/engine/estimator';
import { cameraSpread, trackCamera } from '../src/engine/stab';
import { framesFromNpy } from './npy';

interface Fixture {
  key: string; fold: number; clinic: boolean; reference: number; threshold: number;
  camera_spread: number; route: 6 | 7; rr6: number; rr7: number; hw906: number; hw907: number; call: Call;
}

const results = resolve('../results');
const cache = resolve(process.env.TALLY_CACHE ?? '../../data/cache');
const origin = JSON.parse(readFileSync(resolve(results, 'v7/hybrid_eval.json'), 'utf8'));
const validation: { v6_edges: number[]; v6_q_by_fold: NonNullable<Models['mondrian']>['q'][]; cases: Fixture[] } = origin.runtime_probe;
const loadModel = (file: string): Models => JSON.parse(readFileSync(resolve(results, file), 'utf8'));
const close = (actual: number, expected: number, name: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${name}: expected ${expected}, got ${actual}`);
const output = [];

for (const fixture of validation.cases) {
  const { key, fold, clinic } = fixture;
  const models6 = loadModel(clinic ? 'models_v6_shipped.json' : `fold_models_v5n/models_fold${fold}.json`);
  models6.mondrian = { edges: validation.v6_edges, q: validation.v6_q_by_fold[fold] };
  models6.gate = 0.35;
  models6.safety = { tau: 0.6 };
  const models7 = loadModel(`fold_models_v7/models_fold${fold}.json`);
  const { frames, H, W } = framesFromNpy(resolve(cache, clinic ? 'vep320' : 'g320', `${key}.npy`));
  assert.equal(models7.params.stab, 2);
  const begin = performance.now();
  const track = trackCamera(frames, H, W, true);
  const spread = cameraSpread(track);
  const routed = spread >= STAB_MIN_SPREAD ? 7 : 6;
  const trackMs = performance.now() - begin;
  assert.equal(routed, fixture.route);
  close(spread, fixture.camera_spread, `${key} motion`);

  const run = (version: 6 | 7) => {
    const model = version === 6 ? models6 : models7;
    const t0 = performance.now();
    const result = estimate(analyze(frames, H, W, model.params, track), model);
    const elapsed = performance.now() - t0;
    const call = callAt(result, fixture.threshold, model.safety?.tau);
    close(result.rr, version === 6 ? fixture.rr6 : fixture.rr7, `${key} v${version} rate`);
    close(result.halfWidth['90'], version === 6 ? fixture.hw906 : fixture.hw907, `${key} v${version} interval`);
    return { version, rate: result.rr, half_width: result.halfWidth['90'], call, engine_ms: Math.round(elapsed) };
  };

  const primary = run(routed);
  let finalCall = primary.call;
  let secondary;
  if (primary.call === 'notfast') {
    secondary = run(routed === 7 ? 6 : 7);
    const v6 = routed === 6 ? primary : secondary;
    if (v6.call !== 'notfast' || secondary.call === 'fast' ||
        Math.abs(primary.rate - secondary.rate) > origin.thresholds.disagreement_breaths_per_minute) {
      finalCall = 'recount';
    }
  }
  assert.equal(finalCall, fixture.call);
  output.push({ key, reference: fixture.reference, threshold: fixture.threshold, spread, track_ms: Math.round(trackMs),
    elapsed_ms: Math.round(performance.now() - begin), primary, secondary, final_call: finalCall });
  process.stdout.write(`${key} v${routed} ${primary.rate.toFixed(2)} ${finalCall} ${Math.round(performance.now() - begin)} ms\n`);
}
writeFileSync(resolve(results, 'v7/hybrid_runtime_probe.json'), JSON.stringify({
  scope: 'Targeted batch proof of concept on cached frames. Calls precede the clinical display policy.',
  cases: output,
}, null, 2) + '\n', 'utf8');
