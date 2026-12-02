import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze } from '../src/engine/analysis';
import { estimate, type Models } from '../src/engine/estimator';
import { motionMatches, motionObscuresEstimate, type MotionMatch } from '../src/engine/motionGuard';
import { readCount, type AgeBand } from '../src/lib/clinical';
import { framesFromNpy } from './npy';

const [mode, jobsFile, cache, modelsPath, out] = process.argv.slice(2);
if (mode === 'replay') {
  const matches = JSON.parse(readFileSync(0, 'utf8')) as MotionMatch[][];
  process.stdout.write(JSON.stringify(matches.map((group) => motionObscuresEstimate(group.filter((m) => m.residual != null)))));
  process.exit(0);
}
if (mode !== 'guard' || !out) throw Error('Usage: eval_motion_guard.ts guard <jobs.json> <cache> <model.json> <out.jsonl>');
const model = JSON.parse(readFileSync(modelsPath, 'utf8')) as Models;
const jobs: { id: string; key: string; frames?: string }[] = JSON.parse(readFileSync(jobsFile, 'utf8'));
writeFileSync(out, '');
for (const job of jobs) {
  const input = job.frames ?? join(cache, job.key.startsWith('VEP') ? 'vep320' : 'g320', `${job.key}.npy`);
  const { frames, H, W } = framesFromNpy(input);
  const t0 = performance.now();
  const a = analyze(frames, H, W, model.params);
  const result = estimate(a, model);
  const motionStart = performance.now();
  const matches = motionMatches(a, result.wave, result.rr, model.params);
  const motionMs = performance.now() - motionStart;
  const obscured = motionObscuresEstimate(matches);
  const safety = { hFast: result.hFast, tau: model.safety?.tau };
  const bands: AgeBand[] = ['y1_5', 'm2_12', 'u2m'];
  const calls = bands.map((band) => readCount(band, result.rr, result.halfWidth['90'], result.decision === 'ok', safety).kind);
  appendFileSync(out, JSON.stringify({ id: job.id, rate: result.rr, width: result.halfWidth['90'], motionMs,
    ms: performance.now() - t0, matches, obscured, calls }) + '\n');
}
