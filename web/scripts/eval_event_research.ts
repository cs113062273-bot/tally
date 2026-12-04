import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze } from '../src/engine/analysis';
import { reviewEvidence } from '../src/engine/reviewEvidence';
import { independentReviewSignals } from '../src/engine/reviewSignals';
import { eventResearch } from '../src/engine/eventSequence';
import { inspectableMotion } from '../src/engine/inspection';
import { countRate, type Models } from '../src/engine/estimator';
import { previewField, warpPreview } from '../src/engine/motionPreview';
import { evaluateReading } from '../src/engine/reading';
import { frameVisibility } from '../src/engine/visibility';
import { alternatePhase, matchEvents, medianGap, planRescue, rankRescue, sharedMissCandidates, type RescuePlan } from '../src/lib/rescue';
import { framesFromNpy } from './npy';

const models = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;
const fs = models.params.fs;
const [mode, output, jobsFile, cache, first = '0', stride = '1'] = process.argv.slice(2);
if (!output || !['synthetic', 'clinical', 'air', 'air-signals', 'air-inspection'].includes(mode)) throw new Error('Usage: eval_event_research.ts mode output [jobs cache first stride]');

function analyzeFrames(frames: Float32Array[], H: number, W: number) {
  const a = analyze(frames, H, W, models.params);
  const visibility = frames.map(frame => frameVisibility(frame, W));
  return { a, ...evaluateReading(a, models, visibility) };
}

function eventMetrics(wave: Float64Array, rate: number, ticks: number[], truth: number[]) {
  const options = [ticks, countRate(wave.map(v => -v), rate, fs).peaks];
  const tolerance = Math.min(.35, .35 * medianGap(truth));
  const scores = options.map(events => {
    const matched = matchEvents(truth, events.map(tick => tick / fs), tolerance);
    return {
      count: events.length, extra: events.length - matched.pairs.length, missed: truth.length - matched.pairs.length,
      precision: matched.pairs.length / (events.length || 1), recall: matched.pairs.length / truth.length,
      f1: 2 * matched.pairs.length / (truth.length + events.length), timing_mae_s: matched.pairs.length ? matched.error / matched.pairs.length : null,
    };
  });
  return { emitted: scores[0], opposite: scores[1], phase_diagnostic_f1: Math.max(...scores.map(score => score.f1)) };
}

function previewScores(analysis: ReturnType<typeof analyze>, base: ReturnType<typeof eventRow>['base'], frames: Float32Array[], W: number) {
  const visibility = frames.map(frame => frameVisibility(frame, W));
  const { windows } = reviewEvidence(analysis, base, models.params, true, visibility.map(v => v.brightness));
  return { edge_rms_px: Math.sqrt(windows.reduce((sum, window) => sum + window.margins.reduce((a, b) => a + b * b, 0), 0) / windows.length),
    local_rms_px: Math.sqrt(windows.reduce((sum, window) => sum + window.local ** 2, 0) / windows.length) };
}

function eventRow(frames: Float32Array[], H: number, W: number, truth: number[], id: string) {
  const { a, estimation: base, gate } = analyzeFrames(frames, H, W);
  const r = eventResearch(a, base, models);
  return {
    row: {
      id, gate, truth_events: truth.length,
      rate: { v6: base.rr, roi: r.local.rate, residual: r.corrected.rr, sequence: r.sequence.rate, consensus: r.consensus, routed: r.routed },
      events: {
        v6: eventMetrics(base.wave, base.rr, base.peaks, truth),
        roi: eventMetrics(r.local.wave, r.local.rate, r.local.peaks, truth),
        residual: eventMetrics(r.corrected.wave, r.corrected.rr, r.corrected.peaks, truth),
        sequence: eventMetrics(r.sequence.wave, r.sequence.rate, r.sequence.peaks, truth),
      },
    },
    analysis: a, base,
  };
}

function airReplay(analysis: ReturnType<typeof analyze>, base: ReturnType<typeof eventRow>['base'], truth: number[], cutoff: number,
  visibility: ReturnType<typeof frameVisibility>[]) {
  const seconds = analysis.T / fs;
  const boundedTruth = truth.filter(time => time >= 0 && time < seconds);
  if (boundedTruth.length < 8) return [];
  const period = medianGap(boundedTruth);
  const model = base.peaks.map(tick => tick / fs);
  const opposite = alternatePhase(base.wave, base.rr, fs);
  const evidence = reviewEvidence(analysis, base, models.params, true, visibility.map(frame => frame.brightness), true,
    visibility.map(frame => frame.contrast));
  const tracks = independentReviewSignals(analysis, base, models.params);
  const budgets = [5, 10, 12, 20, 30, 60];
  return [2, 5, 8].flatMap(offset => ['manual', 'shared'].map(kind => {
    const omitted = boundedTruth.filter((_, index) => index > 1 && index < boundedTruth.length - 2 && index % 11 === offset);
    const hand = boundedTruth.filter(time => !omitted.includes(time));
    const keep = (time: number) => kind === 'manual' || !omitted.some(ref => Math.abs(ref - time) < .48 * period);
    const plan = planRescue(hand, model.filter(keep), seconds, cutoff, opposite.filter(keep));
    const candidates = sharedMissCandidates(plan, tracks, evidence.windows).filter(event => event.signal === 'observed');
    const ordered = (route: RescuePlan) => [...new Set(route.windows.flatMap(window => Array.from(
      { length: Math.max(0, Math.ceil(window.end * fs) - Math.ceil(window.start * fs)) },
      (_, index) => Math.ceil(window.start * fs) + index)))];
    const timeline = Array.from({ length: analysis.T }, (_, tick) => tick);
    const paths = { baseline: ordered(plan), full: ordered(rankRescue(plan, candidates, seconds, cutoff)),
      sequential: timeline, complete: timeline, raw: [] };
    return { kind, offset, errors: omitted.length, results: Object.fromEntries(Object.entries(paths).flatMap(([name, path]) => budgets.map(budget => {
      const inspected = new Set(path.slice(0, budget * fs));
      const found = omitted.filter(time => inspected.has(Math.floor(time * fs))).length;
      return [`${name}:${budget}`, { found, seconds: inspected.size / fs, error: omitted.length - found }];
    }))) };
  }));
}

if (mode === 'synthetic') {
  const records = [];
  const H = 180, W = 320;
  for (const id of ['calm', 'fast', 'mannequin', 'shallow', 'shake', 'dim-shallow']) {
    const name = `public/samples/training-${id === 'dim-shallow' ? 'shallow' : id}`;
    const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', `${name}.mp4`, '-t', '60',
      '-vf', `fps=${fs},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 40 * 1024 * 1024 });
    const frames = Array.from({ length: bytes.length / (W * H) }, (_, i) => Float32Array.from(bytes.subarray(i * W * H, (i + 1) * W * H),
      pixel => id === 'dim-shallow' ? .12 * pixel : pixel));
    const meta = JSON.parse(readFileSync(`${name}.json`, 'utf8')) as { breath_times: number[] };
    const truth = meta.breath_times.slice(0, -1).map((onset, i) => onset + .4 * (meta.breath_times[i + 1] - onset)).filter(t => t < 60);
    const { analysis: a, base, row } = eventRow(frames, H, W, truth, id);
    const blocks = a.gh * a.gw;
    const heat = Float32Array.from({ length: blocks }, (_, i) => Math.max(base.weights[i], base.weights[i + blocks], base.weights[i + blocks * 2]));
    const field = previewField(a, heat, models.params, row.gate === 'available')!;
    const enhanced = [];
    const variations = [{ gain: 1, spatial: 'none' }, ...(row.gate === 'available' ? [
      { gain: 2, spatial: 'local' }, { gain: 3, spatial: 'local' }, { gain: 2, spatial: 'global' },
    ] : [])];
    for (const { gain, spatial } of variations) {
      const applied = spatial === 'global' ? { ...field, x: new Float32Array(field.x.length), y: new Float32Array(field.y.length) } : field;
      if (spatial === 'global') for (let t = 0; t < field.frames; t++) {
        const cells = field.rows * field.columns;
        for (let j = 0; j < cells; j++) {
          const bx = Math.min(a.gw - 1, 2 * (j % field.columns) + 1);
          const by = Math.min(a.gh - 1, 2 * Math.floor(j / field.columns) + 1);
          const block = by * a.gw + bx;
          const dx = 2 * bx / (a.gw - 1) - 1, dy = 2 * by / (a.gh - 1) - 1;
          const [u, v, expansion, rotation] = field.margins.map(axis => axis[t]);
          applied.x[t * cells + j] = a.X[block * a.T + t] - u - dx * expansion + dy * rotation;
          applied.y[t * cells + j] = a.X[(blocks + block) * a.T + t] - v - dy * expansion - dx * rotation;
        }
      }
      const rendered = frames.map((frame, i) => {
        const out = new Float32Array(frame.length);
        warpPreview(frame, out, W, H, 1, applied, i / fs, gain, true);
        return out;
      });
      const estimate = analyzeFrames(rendered, H, W);
      enhanced.push({ gain, spatial, gate: estimate.gate, rate: estimate.estimation.rr,
        ...previewScores(estimate.a, estimate.estimation, rendered, W),
        events: eventMetrics(estimate.estimation.wave, estimate.estimation.rr, estimate.estimation.peaks, truth) });
    }
    records.push({ ...row, raw: previewScores(a, base, frames, W), enhanced });
    console.log(id, row.gate, row.rate, enhanced.map(result => ({ gain: result.gain, gate: result.gate, rate: result.rate,
      extras: Math.min(result.events.emitted.extra, result.events.opposite.extra) })));
  }
  writeFileSync(output, JSON.stringify(records, null, 2) + '\n');
} else {
  const jobs = JSON.parse(readFileSync(jobsFile, 'utf8')) as { key: string; id: string; ref: number; cutoff: number; times: number[] }[];
  writeFileSync(output, '');
  for (let i = Number(first); i < jobs.length; i += Number(stride)) {
    const { key, id, ref, cutoff, times } = jobs[i];
    const { frames, H, W } = framesFromNpy(join(cache, `${key}.npy`));
    const period = frames.slice(0, 60 * fs);
    if (mode === 'air-inspection') {
      const { a, estimation: base, gate } = analyzeFrames(period, H, W);
      const visibility = period.map(frame => frameVisibility(frame, W));
      const windows = reviewEvidence(a, base, models.params, false, visibility.map(frame => frame.brightness), false,
        visibility.map(frame => frame.contrast)).windows;
      const inspection = inspectableMotion(a, base, models.params, gate, windows).map(window => {
        const marks = times.filter(time => window.start <= time && time < window.end);
        const pause = medianGap(marks);
        const reference = marks.length >= 3 ? 60 / pause : null;
        return { ...window, marks: marks.length, reference, within6: reference !== null && Math.abs(reference - window.rate) <= 6 };
      });
      appendFileSync(output, JSON.stringify({ id, gate, seconds: a.T / fs, inspection }) + '\n');
      continue;
    }
    if (mode === 'air-signals') {
      const { a, estimation: base, gate } = analyzeFrames(period, H, W);
      const visibility = period.map(frame => frameVisibility(frame, W));
      const windows = reviewEvidence(a, base, models.params, false, visibility.map(frame => frame.brightness), false,
        visibility.map(frame => frame.contrast)).windows;
      appendFileSync(output, JSON.stringify({ id, gate, seconds: a.T / fs, truth: times,
        model: base.peaks.map(tick => tick / fs), opposite: alternatePhase(base.wave, base.rr, fs),
        tracks: gate === 'available' ? independentReviewSignals(a, base, models.params) : null, windows }) + '\n');
      continue;
    }
    if (mode === 'air') {
      const { row, analysis, base } = eventRow(period, H, W, times, id);
      appendFileSync(output, JSON.stringify({ ...row, ref, rescue: row.gate === 'available'
        ? airReplay(analysis, base, times, cutoff ?? 50, period.map(frame => frameVisibility(frame, W))) : [] }) + '\n');
      continue;
    }
    const { a, estimation: base, gate } = analyzeFrames(period, H, W);
    const r = eventResearch(a, base, models);
    const candidate = [...base.candidates.flatMap(candidate => [candidate.spectralRate, candidate.eventRate]), ...base.rhythms.map(peak => peak.rate)]
      .some(rate => Math.abs(rate - ref) <= 5);
    appendFileSync(output, JSON.stringify({ id, cutoff, ref, gate, candidate, hw90: base.halfWidth['90'], octave: base.octave,
      v6: base.rr, peak: base.rrPeak, roi: r.local.rate, residual: r.corrected.rr, sequence: r.sequence.rate,
      consensus: r.consensus, routed: r.routed, recovered: r.recovered, motion: r.motion }) + '\n');
  }
}
