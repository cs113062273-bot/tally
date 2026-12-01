// Run the shipped TypeScript engine on cached benchmark frames.
// usage: npx tsx scripts/run_engine.ts <models.json | models_fold{k}.json pattern> <keys.txt> <out.csv> [cacheDir] [scale]
// If the models path contains "{k}", the clip's fold model is used (keys file: "key,fold" lines).
import { readFileSync, writeFileSync } from 'fs';
import { analyze } from '../src/engine/analysis';
import { estimate, type Models } from '../src/engine/estimator';
import { framesFromNpy, timeScale } from './npy';

const [modelsPath, keysPath, outPath, cacheArg, scaleArg] = process.argv.slice(2);
const cache = cacheArg && cacheArg !== '-' ? cacheArg : `${process.env.TALLY_CACHE ?? '../../data/cache'}/g320`;
const scale = Number(scaleArg ?? 1);
const lines = readFileSync(keysPath, 'utf8').trim().split(/\r?\n/);
const modelCache = new Map<string, Models>();
const getModels = (fold: string) => {
  const p = modelsPath.replace('{k}', fold);
  if (!modelCache.has(p)) modelCache.set(p, JSON.parse(readFileSync(p, 'utf8')));
  return modelCache.get(p)!;
};
const rows = ['key,tscale,rr,rr_peak,rr_count,octave,arb_p,hw80,hw90,hw95,scale,decision,' +
  'q_sharp,q_wmax,q_wmean,q_nstrong,q_npk,q_ibicv,q_agree,q_support,q_h2,q_h05,q_jumps,ms,h40,h50,h60,sel_p,sel_margin,cam'];
for (const line of lines) {
  const [key, fold] = line.split(',');
  const m = getModels(fold ?? '');
  const raw = framesFromNpy(`${cache}/${key}.npy`);
  const { H, W } = raw;
  const frames = timeScale(raw.frames, scale);
  const t0 = performance.now();
  const a = analyze(frames, H, W, m.params);
  const e = estimate(a, m);
  const ms = performance.now() - t0;
  const q = e.q;
  rows.push([key, scale, e.rr, e.rrPeak, e.rrCount, e.octave, q.arb_p ?? '', e.halfWidth['80'], e.halfWidth['90'], e.halfWidth['95'], e.scale,
    e.decision, q.q_sharp, q.q_wmax, q.q_wmean, q.q_nstrong, q.q_npk, q.q_ibicv, q.q_agree, q.q_support, q.q_h2,
    q.q_h05, q.q_jumps, ms.toFixed(0), e.hFast['40'], e.hFast['50'], e.hFast['60'], q.sel_p ?? '', q.sel_margin ?? '', a.cam].join(','));
  process.stdout.write(`${key} rr=${e.rr.toFixed(2)} hw90=${e.halfWidth['90'].toFixed(2)} ${ms.toFixed(0)}ms\n`);
}
writeFileSync(outPath, rows.join('\n') + '\n');
