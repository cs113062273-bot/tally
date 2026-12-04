// Compare fixed time budgets with known synthetic truth. The corrections are oracle actions, not reader data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { StreamAnalyzer } from '../src/engine/stream';
import { frameVisibility } from '../src/engine/visibility';
import { evaluateReading } from '../src/engine/reading';
import { reviewEvidence } from '../src/engine/reviewEvidence';
import { independentReviewSignals } from '../src/engine/reviewSignals';
import type { Models } from '../src/engine/estimator';
import type { Snapshot } from '../src/engine/worker';
import { incorporateLocalGaps, localGapCandidates, prioritizeRhythmGaps } from '../src/lib/localRescue';
import { alternatePhase, matchEvents, medianGap, planRescue, rankRescue, rescueOutcome, sharedMissCandidates, type ReviewStrategy } from '../src/lib/rescue';
import { replayPolicy } from './rescue_policy_replay';

const models = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;
const fs = models.params.fs, width = 320, height = 180, seconds = 60, cutoff = 50, budget = 12;
const fixtureNames = ['calm', 'fast', 'mannequin', 'shallow', 'shake'];
const errors = ['misses', 'burst', 'duplicates', 'half-rate', 'shared-misses', 'non-breath motion', 'near-cut-off burst'] as const;
const timeline = Array.from({ length: seconds * fs }, (_, i) => i);
const bins = Array.from({ length: 30 }, (_, i) => timeline.slice(i * 2 * fs, (i + 1) * 2 * fs));
const strategies = ['sequential', 'random', 'low-quality', 'rescue-unadjusted', 'rescue', 'complete'] as const;
type Strategy = typeof strategies[number];
const fixtures = [];
const trials = [];
const extendedOut = process.argv[3];
const extra: { id: string; path: string }[] = process.argv[4] ? JSON.parse(readFileSync(process.argv[4], 'utf8')) : [];
const extendedTrials: { fixture: string; kind: string; split: string; errors: number; alerts: number;
  stats: Record<string, { found: number; seconds: number; error: number; wrong: boolean }>;
  policy: ReturnType<typeof replayPolicy>; releasedPolicy: ReturnType<typeof replayPolicy> }[] = [];
const budgets = [5, 10, 12, 20, 30, 60];
const variants: ReviewStrategy[] = ['interval', 'spectrum', 'regions', 'estimators', 'full', 'without-regions', 'without-spectrum', 'without-quality'];

const paired = matchEvents([0, .4, 1], [.3, .9], .32);
assert.deepEqual(paired.pairs, [[1, 0], [2, 1]], 'Choose a one-to-one alignment with lower timing error');
const phase = planRescue([1.4, 3.4, 5.4, 7.4, 9.4], [1, 3, 5, 7, 9], seconds);
assert.equal(phase.events.length, 0);
assert.equal(phase.offset, .4);
const opposite = planRescue([1, 3, 5, 7, 9], [2, 4, 6, 8, 10], seconds, undefined, [1, 3, 5, 7, 9]);
assert.equal(opposite.phaseAdjusted, true);
assert.equal(opposite.events.length, 0);
const half = planRescue(Array.from({ length: 12 }, (_, i) => i * 2 + .1), Array.from({ length: 24 }, (_, i) => i + .1), seconds, cutoff);
assert.equal(half.halfRate, 'manual');
assert.equal(rescueOutcome(half, half.events.map(event => ({ event, decision: 'breath' }))).count, 24);
assert.equal(rescueOutcome(half, [{ event: half.events[0], decision: 'uncertain' }]).uncertain, 1);

function seeded(seed: number) {
  let state = seed;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function shuffle<T>(input: T[], random: () => number) {
  const output = [...input];
  for (let i = output.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [output[i], output[j]] = [output[j], output[i]];
  }
  return output;
}

for (const { id: fixture, path: base } of [...fixtureNames.map(id => ({ id, path: `public/samples/training-${id}` })), ...extra]) {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', `${base}.mp4`, '-t', String(seconds),
    '-vf', `fps=${fs},scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 40 * 1024 * 1024 });
  assert.equal(bytes.length, width * height * fs * seconds);
  const stream = new StreamAnalyzer(height, width, seconds * fs, models.params);
  const visibility = timeline.map(tick => {
    const gray = Float32Array.from(bytes.subarray(tick * width * height, (tick + 1) * width * height));
    stream.push(gray);
    return frameVisibility(gray, width);
  });
  const analysis = stream.analysis()!;
  const { estimation, gate } = evaluateReading(analysis, models, visibility);
  const evidence = reviewEvidence(analysis, estimation, models.params, gate === 'available', visibility.map(frame => frame.brightness),
    true, visibility.map(frame => frame.contrast));
  const meta = JSON.parse(readFileSync(`${base}.json`, 'utf8')) as { breath_times: number[] };
  // The authored waveform reaches full inhalation 40% into each supplied cycle.
  const truth = meta.breath_times.slice(0, -1).map((onset, i) => onset + .4 * (meta.breath_times[i + 1] - onset)).filter(t => t < seconds);
  const model = estimation.peaks.map(tick => tick / fs);
  const alternate = alternatePhase(estimation.wave, estimation.rr, fs);
  const tracks = extendedOut ? independentReviewSignals(analysis, estimation, models.params) : null;
  const strict = matchEvents(truth, model, Math.min(.35, .35 * medianGap(truth)));
  const inverted = matchEvents(truth, alternate, Math.min(.35, .35 * medianGap(truth)));
  fixtures.push({ fixture, gate, truth_events: truth.length, v6_events: model.length,
    event_precision: strict.pairs.length / Math.max(1, model.length), event_recall: strict.pairs.length / truth.length,
    event_f1: 2 * strict.pairs.length / (truth.length + model.length), timing_mae_s: strict.pairs.length ? strict.error / strict.pairs.length : null,
    opposite_phase_f1: 2 * inverted.pairs.length / (truth.length + alternate.length) });
  if (gate !== 'available') continue;

  const challengeKinds = [...errors, 'clean', 'ai-spurious', 'mixed'] as const;
  const schedules = [...errors.flatMap(kind => [1, 2, 3, 4, 5, 6].map(seed => ({ kind, seed, extended: !fixtureNames.includes(fixture) }))),
    ...(extendedOut ? challengeKinds.flatMap(kind => [707, 1103, 1721, 2711].map(seed => ({ kind, seed, extended: true }))) : [])];
  for (const { kind, seed, extended } of schedules) {
    const neededToCross = truth.length - cutoff + 1;
    if (kind === 'near-cut-off burst' && (neededToCross < 1 || neededToCross > 6)) continue;
    const random = seeded(417 * seed + 73 * fixtureNames.indexOf(fixture));
    const index = Math.floor(3 + random() * (truth.length - 9));
    const distributed = shuffle(truth.map((_, i) => i), random).slice(0, 4);
    const omitted = kind === 'misses' || kind === 'shared-misses' || kind === 'mixed' ? distributed : kind === 'burst' ? [index, index + 1, index + 2, index + 3]
      : kind === 'near-cut-off burst' ? Array.from({ length: neededToCross }, (_, i) => index + i)
      : kind === 'half-rate' ? truth.flatMap((_, i) => i % 2 ? [i] : []) : [];
    const spurious = kind === 'duplicates' || kind === 'mixed' ? distributed.map(i => Math.min(seconds - .01, truth[i] + .27))
      : kind === 'non-breath motion' ? [0, 1, 2, 3].map(i => truth[index + i] + .5 * (truth[index + i + 1] - truth[index + i])) : [];
    const shift = extended ? (random() - .38) * .42 : .12;
    const manual = truth.filter((_, i) => !omitted.includes(i)).map(t => Math.max(.01, Math.min(seconds - .01,
      t + shift + (extended ? (random() - .5) * .24 : 0)))).concat(spurious);
    // Mask the whole authored cycle in both model phases, including expiratory peaks.
    const maskShared = (events: number[]) => kind === 'shared-misses' || kind === 'mixed'
      ? events.filter(t => (kind === 'mixed' ? omitted.slice(0, 2) : omitted).every(i => t < meta.breath_times[i] || t >= meta.breath_times[i + 1]))
      : kind === 'ai-spurious' ? [...events, ...distributed.map(i => truth[i] + .38 * (truth[i + 1] - truth[i])).filter(Number.isFinite)].sort((a, b) => a - b) : events;
    const visibleModel = maskShared(model);
    const plan = planRescue(manual, visibleModel, seconds, cutoff, maskShared(alternate));
    const unadjusted = planRescue(manual, visibleModel, seconds, cutoff);
    const scoreQuality = (bin: number[]) => {
      const start = bin[0] / fs, end = (bin[bin.length - 1] + 1) / fs;
      return Math.max(0, ...evidence.windows.filter(w => w.start < end && w.end > start).map(w => Math.max(...w.margins, 0) + w.jumps));
    };
    const lowQuality = bins.map(bin => ({ bin, quality: scoreQuality(bin) })).sort((a, b) => b.quality - a.quality).flatMap(({ bin }) => bin);
    const reviewTicks = (review: typeof plan) => review.windows.flatMap(window => timeline.filter(tick => tick / fs >= window.start && tick / fs < window.end));
    const priorities: Record<Strategy, number[]> = {
      sequential: timeline, random: shuffle(bins, random).flat(), 'low-quality': lowQuality,
      'rescue-unadjusted': reviewTicks(unadjusted), rescue: reviewTicks(plan), complete: timeline,
    };
    if (tracks) {
      const options = Object.fromEntries(variants.map(variant => [variant, rankRescue(plan,
        sharedMissCandidates(plan, tracks, evidence.windows, variant), seconds, cutoff)]));
      const combined = options.full;
      const proposed = sharedMissCandidates(plan, tracks, evidence.windows);
      const candidates = proposed.filter(event => event.signal === 'observed');
      const local = localGapCandidates(plan, tracks, evidence.windows, proposed);
      const localPlan = incorporateLocalGaps(plan, proposed, local);
      const released = prioritizeRhythmGaps(rankRescue(localPlan.plan, localPlan.additions, seconds, cutoff), evidence.windows, seconds, fs);
      const full = rankRescue(plan, candidates, seconds, cutoff);
      const sharedOnly = rankRescue({ ...plan, events: [] }, candidates, seconds, cutoff);
      const paths: Record<string, number[]> = { ...priorities, raw: [], full: reviewTicks(full), 'all-signal-types': reviewTicks(combined),
        'release-followup': reviewTicks(released), 'shared-only': reviewTicks(sharedOnly),
        'ranking-only': reviewTicks(rankRescue(plan, [], seconds, cutoff)) };
      for (const variant of variants) if (variant !== 'full') paths[variant] = reviewTicks(options[variant]);
      const stats = Object.fromEntries(Object.entries(paths).flatMap(([strategy, ticks]) => budgets.map(cap => {
        const inspected = new Set([...new Set(ticks)].slice(0, cap * fs));
        const found = (time: number) => inspected.has(Math.floor(time * fs));
        const recovered = omitted.filter(i => found(truth[i])).length, removed = spurious.filter(found).length;
        const corrected = manual.length + recovered - removed;
        return [`${strategy}:${cap}`, { found: recovered + removed, seconds: inspected.size / fs,
          error: Math.abs(corrected - truth.length), wrong: (corrected >= cutoff) !== (truth.length >= cutoff) }];
      })));
      const result = { gate, rr: estimation.rr, halfWidth: estimation.halfWidth, hFast: estimation.hFast, tau: models.safety?.tau } as Snapshot;
      const inspected = new Set([...new Set(paths['all-signal-types'])].slice(0, budget * fs));
      const policy = replayPolicy(result, combined, inspected, omitted.map(index => truth[index]), spurious, truth.length, cutoff, fs);
      const releasedInspected = new Set([...new Set(paths['release-followup'])].slice(0, budget * fs));
      const releasedPolicy = replayPolicy(result, released, releasedInspected, omitted.map(index => truth[index]), spurious, truth.length, cutoff, fs);
      extendedTrials.push({ fixture, kind, split: extended ? fixtureNames.includes(fixture) ? 'reserved-injections' : 'reserved-recordings' : 'historical',
        errors: omitted.length + spurious.length, alerts: candidates.length, stats, policy, releasedPolicy });
    }
    if (extended) continue;
    const performance = Object.fromEntries(strategies.map(strategy => {
      const inspected = new Set([...new Set(priorities[strategy])].slice(0, (strategy === 'complete' ? seconds : budget) * fs));
      const found = (time: number) => inspected.has(Math.min(seconds * fs - 1, Math.floor(time * fs)));
      const recovered = omitted.filter(i => found(truth[i])).length;
      const removed = spurious.filter(found).length;
      const corrected = manual.length + recovered - removed;
      return [strategy, { inspected_s: inspected.size / fs, corrected_errors: recovered + removed,
        wrong_side: (corrected >= cutoff) !== (truth.length >= cutoff) }];
    }));
    trials.push({ fixture, kind, seed, errors: omitted.length + spurious.length,
      before_wrong_side: (manual.length >= cutoff) !== (truth.length >= cutoff), phase_adjusted: plan.phaseAdjusted, performance });
  }
}

function summaryFor(input: typeof trials) {
  const totalErrors = input.reduce((sum, row) => sum + row.errors, 0);
  return {
    trials: input.length, injected_errors: totalErrors,
    before_wrong_side: input.filter(row => row.before_wrong_side).length,
    alternate_phase_selected: input.filter(row => row.phase_adjusted).length,
    strategies: Object.fromEntries(strategies.map(strategy => {
      const outcomes = input.map(row => row.performance[strategy]);
      const corrected = outcomes.reduce((sum, row) => sum + row.corrected_errors, 0);
      return [strategy, { corrected, corrected_share: corrected / totalErrors,
        mean_review_s: outcomes.reduce((sum, row) => sum + row.inspected_s, 0) / input.length,
        wrong_side: outcomes.filter(row => row.wrong_side).length }];
    })),
  };
}

const result = { budget_s: budget, cutoff, source: 'Authored inhalation maxima and actual frozen v6 events; oracle correction within inspected video.',
  fixtures, all: summaryFor(trials), by_error: Object.fromEntries(errors.map(kind => [kind, summaryFor(trials.filter(trial => trial.kind === kind))])) };
const output = process.argv[2] === '-' ? undefined : process.argv[2];
if (output) {
  writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
}
if (extendedOut) writeFileSync(extendedOut, JSON.stringify({ budgets, trials: extendedTrials }) + '\n');
console.log(JSON.stringify({ fixtures, ...result.all }, null, 2));
