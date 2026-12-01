import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze, type Analysis } from '../src/engine/analysis';
import { callAt, estimate, type Models } from '../src/engine/estimator';
import { stabilizeByMargins } from '../src/engine/peripheralStabilization';
import { removePeripheralPeriod } from '../src/engine/periodicResidual';
import { cachedAnalysis } from './cached_analysis';
import { framesFromNpy, timeScale } from './npy';

interface Job { id: string; key: string; fold: number; tag: string; scale: number; frames?: string }
const [mode, jobsFile, cache, modelsDir, out] = process.argv.slice(2);
if (!out || !['cached', 'raw', 'wide', 'score', 'peripheral', 'residual'].includes(mode)) {
  throw new Error('Usage: threshold_study.ts <cached|raw|wide|score|peripheral|residual> <jobs.json> <cache> <modelsDir> <out.jsonl>');
}
const jobs: Job[] = JSON.parse(readFileSync(jobsFile, 'utf8'));
const configs = new Map<number, Models>();
function load(fold: number) {
  if (!configs.has(fold)) configs.set(fold, JSON.parse(readFileSync(join(modelsDir, `models_fold${fold}.json`), 'utf8')));
  return configs.get(fold)!;
}
const evidenceMarker = { baseline: 0, trees: [], features: ['motion_residual'] };
function extract(a: Analysis, model: Models) {
  let candidates: object[] = [];
  const expanded = { ...model, candidateSources: 'deformation' as const,
    ranker: { ...model.ranker!, features: [...model.ranker!.features, ...evidenceMarker.features] } };
  const pick = estimate(a, expanded, (pool, scores) => {
    candidates = pool.hyps.map((hyp, j) => ({ ...hyp, rate: pool.rates[j], frozen_score: scores[j] }));
  });
  return { candidates, hFast: pick.hFast, cam: a.cam };
}

writeFileSync(out, '');
for (const job of jobs) {
  const model = load(job.fold);
  const start = performance.now();
  let a: Analysis, frozen: object | undefined;
  let registration: { applied: boolean; coverage: number } | undefined;
  let referenceRates: number[] | undefined;
  if (mode === 'cached' || (mode === 'score' && !job.frames)) {
    a = cachedAnalysis(join(cache, `ana_${job.tag}`, `${job.key}.npz`));
  } else {
    const input = job.frames ?? join(cache, job.key.startsWith('VEP') ? 'vep320' : 'g320', `${job.key}.npy`);
    const { frames, H, W } = framesFromNpy(input);
    let params = mode === 'wide' ? { ...model.params, band: [model.params.band[0], 1.85] as [number, number] } : model.params;
    let inputFrames = timeScale(frames, job.scale);
    if (mode === 'peripheral') {
      const { frames: corrected, applied, coverage } = stabilizeByMargins(inputFrames, H, W);
      registration = { applied, coverage };
      inputFrames = corrected;
      if (applied) params = { ...params, stab: 0, gmc: 0 };
    }
    a = analyze(inputFrames, H, W, params);
    if (mode === 'residual') ({ analysis: a, referenceRates } = removePeripheralPeriod(a, params));
    if (mode === 'raw' || mode === 'peripheral' || mode === 'residual') {
      const e = estimate(a, model);
      frozen = { rr: e.rr, hw90: e.halfWidth['90'], hFast: e.hFast, decision: e.decision,
        calls: Object.fromEntries([40, 50, 60].map((t) => [t, callAt(e, t, .6)])) };
    }
  }
  const result = mode === 'score' ? (() => {
    const e = estimate(a, model);
    return { rate: e.rr, evidence: e.candidateEvidence, hFast: e.hFast, width: e.halfWidth['90'],
      markerCount: e.peaks.length, waveLength: e.wave.length };
  })() : extract(a, model);
  appendFileSync(out, JSON.stringify({ id: job.id, frozen, registration, referenceRates, ms: Math.round(performance.now() - start), ...result }) + '\n');
}
