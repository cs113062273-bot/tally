// Replay the frozen production decision on cached 10 Hz frames. Reference labels are scored after inference.
import { readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { StreamAnalyzer } from '../src/engine/stream';
import type { Models } from '../src/engine/estimator';
import { evaluateReading } from '../src/engine/reading';
import { frameVisibility } from '../src/engine/visibility';
import { AGE_BANDS, readCount, verifyReading } from '../src/lib/clinical';
import { framesFromNpy } from './npy';

const [jobsPath, cache, output, start, stride] = process.argv.slice(2);
if (!stride) throw new Error('Usage: eval_release.ts jobs.json frame-cache output.jsonl start-index stride');
const jobs: { key: string; ref: number; threshold: number }[] = JSON.parse(readFileSync(jobsPath, 'utf8'));
const models = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;
for (let i = Number(start); i < jobs.length; i += Number(stride)) {
  const { key, ref, threshold } = jobs[i];
  const { frames, H, W } = framesFromNpy(join(cache, `${key}.npy`));
  const period = frames.slice(0, 60 * models.params.fs);
  const stream = new StreamAnalyzer(H, W, period.length, models.params);
  const visibility = period.map(frame => {
    stream.push(frame);
    return frameVisibility(frame, W);
  });
  const analysis = stream.analysis();
  if (!analysis) throw new Error(`No analysis for row ${i + 1}`);
  const { estimation, motion, gate } = evaluateReading(analysis, models, visibility);
  const { rr, halfWidth, hFast } = estimation;
  const hw = halfWidth['90'];
  const age = AGE_BANDS.find(band => band.threshold === threshold)!;
  const band = { low: rr - hw, high: rr + hw };
  const resolved = period.length === 60 * models.params.fs && gate === 'available';
  const automatic = resolved ? readCount(age.id, rr, hw, true, { hFast, tau: models.safety?.tau }) : null;
  const state = automatic ? verifyReading(automatic, age.id, null, band).kind : gate === 'available' ? 'short' : gate;
  appendFileSync(output, JSON.stringify({ row: i + 1, ref, threshold, rr, hw, gate, state, duration: period.length / models.params.fs,
    rawPolicy: automatic?.kind ?? null, matches: motion.matches.map(match => match.axis), peak: estimation.rrPeak }) + '\n');
}
