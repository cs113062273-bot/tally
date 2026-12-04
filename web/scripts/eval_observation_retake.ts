// Scripted paired retakes. The hand-tally inputs are authored, never participant outcomes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { analyze } from '../src/engine/analysis';
import type { Models } from '../src/engine/estimator';
import { inspectableMotion } from '../src/engine/inspection';
import { evaluateReading } from '../src/engine/reading';
import { reviewEvidence } from '../src/engine/reviewEvidence';
import { frameVisibility } from '../src/engine/visibility';
import type { Snapshot } from '../src/engine/worker';
import { assessmentState } from '../src/lib/assessment';
import { AGE_BANDS, type AgeBand } from '../src/lib/clinical';
import { halfRatePattern } from '../src/lib/rescue';

const [manifest, destination] = process.argv.slice(2);
if (!destination) throw new Error('Usage: eval_observation_retake.ts pairs.json report.json');
const pairs = JSON.parse(readFileSync(manifest, 'utf8')) as { id: string; band: AgeBand; first: string; second: string }[];
const models = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;
const W = 320, H = 180, FS = models.params.fs, seconds = 60;

function readObservation(stem: string) {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', `${stem}.mp4`, '-t', '60',
    '-vf', `fps=${FS},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 40 * 1024 * 1024 });
  assert.equal(bytes.length, W * H * FS * seconds);
  const frames = Array.from({ length: seconds * FS }, (_, i) => Float32Array.from(bytes.subarray(i * W * H, (i + 1) * W * H)));
  const { breath_times: onsets } = JSON.parse(readFileSync(`${stem}.json`, 'utf8')) as { breath_times: number[] };
  const truth = onsets.slice(0, -1).map((time, i) => time + .4 * (onsets[i + 1] - time)).filter(time => time < 60);
  assert.ok(truth.length >= 15);
  return { frames, truth };
}

function readFrames(frames: Float32Array[]) {
  const visibility = frames.map(frame => frameVisibility(frame, W));
  const analysis = analyze(frames, H, W, models.params);
  const { estimation, gate } = evaluateReading(analysis, models, visibility);
  const quality = reviewEvidence(analysis, estimation, models.params, false, visibility.map(v => v.brightness), false,
    visibility.map(v => v.contrast)).windows;
  const inspectable = inspectableMotion(analysis, estimation, models.params, gate, quality);
  if (gate === 'motion' || gate === 'flat' || gate === 'dark' || gate === 'insufficient') assert.equal(inspectable.length, 0);
  return { gate, rr: estimation.rr, halfWidth: estimation.halfWidth, peaks: estimation.peaks,
    inspectable: inspectable.length, hFast: estimation.hFast, tau: models.safety?.tau };
}

const conditions = ['dark', 'covered', 'camera-motion', 'half-tally'] as const;
type Condition = typeof conditions[number];

function stressed(frames: Float32Array[], condition: Condition) {
  if (condition === 'dark') return frames.map(frame => frame.map(value => .05 * value));
  if (condition === 'covered') {
    const blocked = new Float32Array(W * H).fill(90);
    return frames.map(() => blocked);
  }
  if (condition !== 'camera-motion') return frames;
  return frames.map((frame, index) => {
    const dx = Math.round(5 * Math.sin(2 * Math.PI * 1.17 * index / FS));
    const dy = Math.round(3 * Math.sin(2 * Math.PI * 1.17 * index / FS + .4));
    return frame.map((_, position) => {
      const x = Math.min(W - 1, Math.max(0, position % W + dx));
      const y = Math.min(H - 1, Math.max(0, Math.floor(position / W) + dy));
      return frame[y * W + x];
    });
  });
}

function byHand(truth: number[], half = false) {
  return truth.filter((_, index) => half ? index % 2 === 0 : index % 23 !== 19)
    .map((event, index) => Math.min(59.99, event + .11 + .05 * Math.sin(1.3 * index)));
}

function decision(result: ReturnType<typeof readFrames>, marks: number[] | null, truth: number[], band: AgeBand,
  followUp = false, sameRecordingRepeat: string | null = null) {
  const liveHalfRate = marks !== null && halfRatePattern(marks, result.peaks.map(tick => tick / FS)) !== null;
  const reading = assessmentState({ result: result as Snapshot, band, seconds, manual: marks?.length ?? null,
    plan: null, edits: [], reviewing: false, liveHalfRate, followUp, sameRecordingRepeat });
  const threshold = AGE_BANDS.find(age => age.id === band)!.threshold;
  const completed = reading.verdict?.kind === 'fast' || reading.verdict?.kind === 'normal';
  const outcome = completed ? (reading.verdict?.kind === 'fast') === (truth.length >= threshold) ? 'correct' : 'wrong' : 'unresolved';
  return { outcome, state: reading.verdict?.title, repeat: reading.requiresNewObservation, gate: result.gate,
    truth: truth.length, marks: marks?.length ?? null, rate: result.gate === 'available' ? +result.rr.toFixed(2) : null,
    reason: reading.verdict?.detail, inspectable: result.inspectable };
}

const rows = pairs.flatMap(pair => {
  const first = readObservation(pair.first), second = readObservation(pair.second);
  const secondClean = readFrames(second.frames), firstClean = readFrames(first.frames);
  console.log('Replaying', pair.id);
  return conditions.map(condition => {
    const half = condition === 'half-tally';
    const firstReading = half ? firstClean : readFrames(stressed(first.frames, condition));
    const unchanged = half ? secondClean : readFrames(stressed(second.frames, condition));
    const initial = decision(firstReading, half ? byHand(first.truth, true) : null, first.truth, pair.band);
    return { id: pair.id, band: pair.band, condition, initial,
      sameMinute: decision(firstReading, half ? byHand(first.truth) : null, first.truth, pair.band, false, initial.repeat ? initial.reason : null),
      unchangedRetake: decision(unchanged, half ? byHand(second.truth, true) : null, second.truth, pair.band, true),
      correctedCaptureOnly: decision(secondClean, half ? byHand(second.truth, true) : null, second.truth, pair.band, true),
      guidedRetake: decision(secondClean, byHand(second.truth), second.truth, pair.band, true),
    };
  });
});

const stages = ['initial', 'sameMinute', 'unchangedRetake', 'correctedCaptureOnly', 'guidedRetake'] as const;
const needing = rows.filter(row => row.initial.outcome === 'unresolved');
const summarize = (list: typeof rows) => Object.fromEntries(stages.map(stage => [stage, {
  correct: list.filter(row => row[stage].outcome === 'correct').length,
  wrong: list.filter(row => row[stage].outcome === 'wrong').length,
  unresolved: list.filter(row => row[stage].outcome === 'unresolved').length,
  marked: list.filter(row => row[stage].marks !== null).length,
  estimateAvailable: list.filter(row => row[stage].gate === 'available').length,
}]));
const report = { protocol: 'Five distinct synthetic scenarios with two independently rendered minutes each. Timing marks and errors are scripted.',
  added_observation_seconds: { sameMinute: 0, unchangedRetake: 60, correctedCaptureOnly: 60, guidedRetake: 60 },
  all: summarize(rows), initiallyUnresolved: summarize(needing), rows };
writeFileSync(destination, JSON.stringify(report, null, 2) + '\n');
console.log(report.initiallyUnresolved);
