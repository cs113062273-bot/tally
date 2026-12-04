import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/engine/analysis';
import { estimate, type Models } from '../src/engine/estimator';
import { corroboratedFasterMotion, fastReviewWindows, fasterMotionReview } from '../src/engine/fastReview';
import { cachedAnalysis } from './cached_analysis';
import { framesFromNpy } from './npy';

interface Job { key: string; ref: number; threshold: number; id?: string }
interface Release { row: number; ref: number; threshold: number; rr: number; gate: string; duration: number }

const [scratch, cache, target, rawCache, workers = '5', worker] = process.argv.slice(2);
if (!rawCache) throw new Error('Usage: eval_fast_review_windows.ts release-scratch npz-cache output.json raw-frame-cache [workers]');
const jobs: Job[] = JSON.parse(readFileSync(join(scratch, 'jobs.json'), 'utf8'));
const sites: Release[] = readdirSync(scratch).filter(name => /^clin-\d+\.jsonl$/.test(name)).flatMap(name =>
  readFileSync(join(scratch, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
sites.sort((a, b) => a.row - b.row);
assert.equal(jobs.length, sites.length);
const models = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;

function replay({ key, ref, threshold, id: alias }: Job, i: number) {
  const site = sites[i];
  assert.equal(ref, site.ref);
  assert.equal(threshold, site.threshold);
  const eligible = site.duration === 60 && site.rr < threshold && (site.gate === 'quality' || site.gate === 'available');
  const id = alias ?? `External-${String(site.row).padStart(3, '0')}`;
  if (!eligible) return { id, ref, threshold, gate: site.gate, rr: site.rr, eligible, cachedDelta: null, existing: false, hint: null, corroborated: false };
  const file = join(cache, `${key}.npz`);
  const raw = () => {
    const { frames, H, W } = framesFromNpy(join(rawCache, `${key}.npy`));
    return analyze(frames.slice(0, 60 * models.params.fs), H, W, models.params);
  };
  let a = existsSync(file) ? cachedAnalysis(file) : raw();
  let reading = estimate(a, models);
  if (Math.abs(site.rr - reading.rr) > .03 && existsSync(file)) {
    a = raw();
    reading = estimate(a, models);
  }
  const cachedDelta = Math.abs(site.rr - reading.rr);
  const existing = models.safety !== undefined && reading.hFast[String(threshold)] >= models.safety.tau;
  const hint = fasterMotionReview(fastReviewWindows(a, reading, models.params), threshold, site.rr);
  if (site.row % 20 === 0) console.log('Evaluated through', site.row);
  return { id, ref, threshold, gate: site.gate, rr: site.rr, eligible, cachedDelta, existing, hint,
    corroborated: corroboratedFasterMotion(hint, threshold, site.rr) !== null };
}

if (worker !== undefined) {
  const records = jobs.flatMap((job, i) => i % Number(workers) === Number(worker) ? [replay(job, i)] : []);
  writeFileSync(target, JSON.stringify(records));
  process.exit(0);
}
const outputs = Array.from({ length: Number(workers) }, (_, i) => join(scratch, `fast-browser-${i}.json`));
await Promise.all(outputs.map((output, i) => new Promise<void>((resolve, reject) => {
  const command = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), scratch, cache, output, rawCache, workers, String(i)],
    { stdio: 'inherit' });
  command.on('error', reject);
  command.on('exit', code => code === 0 ? resolve() : reject(new Error(`Worker ${i} failed (${code})`)));
})));
const rows: ReturnType<typeof replay>[] = outputs.flatMap(output => JSON.parse(readFileSync(output, 'utf8')));
rows.sort((a, b) => a.id.localeCompare(b.id));
assert.equal(rows.length, jobs.length);

const selected = rows.filter(row => row.hint);
const positives = rows.filter(row => row.ref >= row.threshold);
const negatives = rows.filter(row => row.ref < row.threshold);
const missed = positives.filter(row => row.eligible);
const roster = jobs[0]?.id ? 'Dhaka clips outside the 41 ranker-fit children' : 'Previously evaluated two-site VEP roster';
const report = { scope: `${roster}. Browser-oriented regional window screen on raw frames or rate-checked frontend caches with archived visibility and motion gates. References are for the full clip.`,
  recordings: rows.length, eligible: rows.filter(row => row.eligible).length, positive: positives.length, negative: negatives.length,
  missed: missed.length, flagged_missed: missed.filter(row => row.hint).length,
  correct_rate_proxy: selected.filter(row => row.ref >= row.threshold && Math.abs(row.hint!.rate - row.ref) <= 5).length,
  below_cutoff_prompt: negatives.filter(row => row.hint).length,
  flagged_missed_not_already_hidden_fast: missed.filter(row => row.hint && !row.existing).length,
  corroborated: { flagged_missed: missed.filter(row => row.corroborated).length,
    below_cutoff_prompt: negatives.filter(row => row.corroborated).length,
    within5: missed.filter(row => row.corroborated && Math.abs(row.hint!.rate - row.ref) <= 5).length },
  max_cached_rate_difference: Math.max(...rows.map(row => row.cachedDelta ?? 0)), rows };
writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, rows: undefined }, null, 2));
