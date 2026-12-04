// Replays frozen timing faults against signal tracks extracted from the real AIR clips.
import { readFileSync, writeFileSync } from 'node:fs';
import type { ReviewSignals } from '../src/engine/reviewSignals';
import type { ReviewWindow } from '../src/engine/reviewEvidence';
import { incorporateLocalGaps, localGapCandidates, localLongGaps, prioritizeRhythmGaps } from '../src/lib/localRescue';
import { medianGap, planRescue, rankRescue, sharedMissCandidates, type Discrepancy, type RescuePlan } from '../src/lib/rescue';

interface Clip {
  id: string; gate: string; seconds: number; truth: number[];
  model: number[]; opposite: number[]; tracks: ReviewSignals | null; windows: ReviewWindow[];
}

const [source, destination, ...additionalSources] = process.argv.slice(2);
if (!destination) throw new Error('Usage: eval_air_rescue.ts signals.json output.json');
const clips: Clip[] = JSON.parse(readFileSync(source, 'utf8'));
for (const path of additionalSources) clips.push(...JSON.parse(readFileSync(path, 'utf8')) as Clip[]);
if (new Set(clips.map(clip => clip.id)).size !== clips.length) throw new Error('A recording appears twice');
const budgets = [5, 10, 12, 20, 30, 60];
const fs = 10;
const threshold = 50; // Fixed ranking stress test, no ages or clinical decisions.
const ticks = (plan: RescuePlan) => [...new Set(plan.windows.flatMap(window => Array.from(
  { length: Math.max(0, Math.ceil(window.end * fs) - Math.ceil(window.start * fs)) },
  (_, i) => Math.ceil(window.start * fs) + i)))];
const covers = (plan: RescuePlan, time: number) => plan.windows.some(window => window.start <= time && time < window.end);

function rhythmProbe(plan: RescuePlan, clip: Clip) {
  const proposed: Discrepancy[] = localLongGaps(plan.manualEvents).flatMap((gap, index) => {
    const ratio = (gap.end - gap.start) / gap.period;
    if (gap.irregular || ratio < 1.70 || ratio > 2.30) return [];
    const time = (gap.start + gap.end) / 2;
    const window = clip.windows.find(w => w.start <= time && time < w.end);
    if (!window || window.luminance < 28 || (window.contrast ?? 2) < 1 || Math.max(0, ...window.margins) >= .35) return [];
    return [{ id: `gap-probe-${index}`, time, source: 'shared', closePair: false, signal: 'rhythm' }];
  });
  return ticks(rankRescue({ ...plan, events: [] }, proposed, clip.seconds));
}

function replay(clip: Clip) {
  const truth = clip.truth.filter(time => time >= 0 && time < clip.seconds);
  if (!clip.tracks || truth.length < 8) return null;
  const tracks = clip.tracks;
  const cadence = medianGap(truth);
  const cleanPlan = planRescue(truth, clip.model, clip.seconds, threshold, clip.opposite);
  const cleanPrior = sharedMissCandidates(cleanPlan, tracks, clip.windows);
  const cleanNew = localGapCandidates(cleanPlan, tracks, clip.windows, cleanPrior);
  const cleanIntegrated = incorporateLocalGaps(cleanPlan, cleanPrior, cleanNew);
  const cleanRanked = rankRescue(cleanIntegrated.plan, cleanIntegrated.additions, clip.seconds, threshold);
  const cleanProduction = prioritizeRhythmGaps(cleanRanked, clip.windows, clip.seconds, fs);
  const clean = { previousObserved: cleanPrior.filter(event => event.signal === 'observed').length,
    extraObserved: cleanIntegrated.additions.length - cleanPrior.length,
    reranked: cleanIntegrated.plan.events.filter(event => event.independentSupport).length,
    rhythmProbeSeconds: rhythmProbe(cleanPlan, clip).length / fs,
    releaseRhythmReview: cleanProduction.windows.some(window => window.rhythmReview) };
  const trials = [2, 5, 8].flatMap(offset => ['manual', 'shared'].map(kind => {
    const omitted = truth.filter((_, index) => index > 1 && index < truth.length - 2 && index % 11 === offset);
    const hand = truth.filter(time => !omitted.includes(time));
    const keep = (time: number) => kind !== 'shared' || !omitted.some(ref => Math.abs(ref - time) < .48 * cadence);
    const plan = planRescue(hand, clip.model.filter(keep), clip.seconds, threshold, clip.opposite.filter(keep));
    const candidates = sharedMissCandidates(plan, tracks, clip.windows);
    const observed = candidates.filter(event => event.signal === 'observed');
    const local = localGapCandidates(plan, tracks, clip.windows, candidates);
    const prior = rankRescue(plan, observed, clip.seconds, threshold);
    const merged = incorporateLocalGaps(plan, candidates, local);
    const extended = rankRescue(merged.plan, merged.additions, clip.seconds, threshold);
    const newRelease = prioritizeRhythmGaps(extended, clip.windows, clip.seconds, fs);
    const probe = rhythmProbe(plan, clip);
    const paths = { previous: ticks(prior), extended: ticks(extended), productionPrior: ticks(rankRescue(plan, candidates, clip.seconds, threshold)),
      localOnly: ticks(rankRescue(plan, local, clip.seconds, threshold)), newRelease: ticks(newRelease),
      exploratoryRhythmFirst: [...new Set([...probe.slice(0, 4 * fs), ...ticks(extended)])] };
    const score = (path: number[], budget: number) => {
      const inspected = new Set(path.slice(0, budget * fs));
      return { found: omitted.filter(time => inspected.has(Math.floor(time * fs))).length, seconds: inspected.size / fs };
    };
    const old12 = new Set(paths.previous.slice(0, 12 * fs));
    const new12 = new Set(paths.newRelease.slice(0, 12 * fs));
    const missed = kind === 'shared' ? omitted.filter(time => !old12.has(Math.floor(time * fs))).map(time => {
      const gap = localLongGaps(hand).find(gap => gap.start < time && time < gap.end);
      const nearPrior = candidates.filter(event => Math.abs(event.time - time) <= .65 * cadence);
      const supported = nearPrior.some(event => event.signal === 'observed');
      const reason = covers(prior, time) ? 'outside-12-second-ranking'
        : !gap ? 'no-distinct-local-gap'
          : gap.irregular ? 'irregular-local-rhythm'
            : nearPrior.length && !supported ? 'regional-or-visibility-support-insufficient'
              : 'phase-or-merged-list-alignment';
      return { time: +time.toFixed(2), reason, gap: gap ? +(gap.end - gap.start).toFixed(2) : null,
        old_window_covers: covers(prior, time), old_nearby_signal: nearPrior.map(event => event.signal),
        local_window_covers: covers(extended, time), found_after: new12.has(Math.floor(time * fs)) };
    }) : [];
    return { kind, offset, errors: omitted.length, added: local.length, missed,
      scores: Object.fromEntries(Object.entries(paths).map(([name, path]) => [name,
        Object.fromEntries(budgets.map(budget => [budget, score(path, budget)]))])) };
  }));
  return { clean, trials };
}

const rows = clips.map(clip => {
  const result = replay(clip);
  const count = clip.truth.filter(time => time >= 0 && time < clip.seconds).length;
  const potential = [2, 5, 8].reduce((sum, offset) => sum + Array.from({ length: count }, (_, i) => i)
    .filter(i => i > 1 && i < count - 2 && i % 11 === offset).length, 0);
  return { id: clip.id, gate: clip.gate, seconds: clip.seconds, potential, ...result };
});

function summarize(group: typeof rows) {
  const eligible = group.filter(row => row.trials);
  const trials = eligible.flatMap(row => row.trials ?? []);
  const byType = Object.fromEntries(['manual', 'shared'].map(kind => {
    const matching = trials.filter(trial => trial.kind === kind);
    const errors = matching.reduce((sum, trial) => sum + trial.errors, 0);
    const values = Object.fromEntries(['previous', 'extended', 'productionPrior', 'localOnly', 'exploratoryRhythmFirst', 'newRelease'].map(mode => [mode,
      Object.fromEntries(budgets.map(budget => [budget, { found: matching.reduce((sum, row) => sum + row.scores[mode][budget].found, 0),
        inspected_s: matching.reduce((sum, row) => sum + row.scores[mode][budget].seconds, 0) }]))]));
    return [kind, { errors, values }];
  }));
  const failures = trials.flatMap(trial => trial.missed);
  const primary = Object.fromEntries([...new Set(failures.map(failure => failure.reason))].sort()
    .map(reason => [reason, failures.filter(failure => failure.reason === reason).length]));
  const subjectKeys = [...new Set(group.map(row => row.id.split('/')[0]))];
  const subjects = subjectKeys.map(key => {
    const shared = group.filter(row => row.id.startsWith(`${key}/`)).flatMap(row => row.trials ?? [])
      .filter(trial => trial.kind === 'shared');
    return { errors: shared.reduce((sum, trial) => sum + trial.errors, 0),
      difference: shared.reduce((sum, trial) => sum + trial.scores.newRelease[12].found - trial.scores.productionPrior[12].found, 0) };
  });
  let randomState = 1205;
  const draws = [];
  for (let run = 0; subjects.length && run < 3000; run++) {
    let denominator = 0, improvement = 0;
    for (let index = 0; index < subjects.length; index++) {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      const match = subjects[Math.floor(randomState / 2 ** 32 * subjects.length)];
      denominator += match.errors;
      improvement += match.difference;
    }
    if (denominator) draws.push(100 * improvement / denominator);
  }
  draws.sort((a, b) => a - b);
  const pairedSubjectBootstrap95pp = draws.length ? [draws[Math.floor(.025 * draws.length)], draws[Math.floor(.975 * draws.length)]] : null;
  return { recordings: group.length, eligible: eligible.length, full_minute_eligible: eligible.filter(row => row.seconds === 60).length,
    potential_omissions_all_recordings: group.reduce((sum, row) => sum + row.potential, 0),
    byType, failures: primary, pairedSubjectBootstrap95pp,
    clean_extra_alerts: eligible.reduce((sum, row) => sum + (row.clean?.extraObserved ?? 0), 0),
    clean_with_extra_alerts: eligible.filter(row => row.clean?.extraObserved).length,
    clean_reranked_alerts: eligible.reduce((sum, row) => sum + (row.clean?.reranked ?? 0), 0),
    clean_rhythm_probe_recordings: eligible.filter(row => row.clean?.rhythmProbeSeconds).length,
    clean_release_rhythm_recordings: eligible.filter(row => row.clean?.releaseRhythmReview).length };
}

const legacy = rows.filter(row => row.id.endsWith('/1'));
const additional = rows.filter(row => /\/[23]$/.test(row.id));
const confirmation = rows.filter(row => /\/[45]$/.test(row.id));
const frozen = rows.filter(row => /\/[67]$/.test(row.id));
const groups = { legacy: summarize(legacy), additional: summarize(additional), confirmation: summarize(confirmation), frozen: summarize(frozen), all: summarize(rows),
  full_minute: summarize(rows.filter(row => row.seconds === 60)) };
writeFileSync(destination, JSON.stringify({ scope: 'Diagnostic AIR replay. Additional clips from the same subjects may overlap v6 training. Every roster clip contributes to applicability.',
  groups, rows }, null, 2) + '\n');
for (const [name, group] of Object.entries(groups)) console.log(name, group.recordings, group.eligible, group.full_minute_eligible,
  group.byType.shared.values.productionPrior[12], group.byType.shared.values.newRelease[12], group.failures, group.clean_release_rhythm_recordings);
