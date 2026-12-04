import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { analyze } from '../src/engine/analysis';
import { estimate, type Models } from '../src/engine/estimator';
import { assessMotion, readingGate } from '../src/engine/motionGuard';
import { clipVisibility, frameVisibility } from '../src/engine/visibility';
import { CameraSampling } from '../src/lib/cameraSampling';
import { grayscale, VIDEO_PIXELS_UNAVAILABLE } from '../src/lib/capture';

const WIDTH = 320, HEIGHT = 180, FS = 10;
const model = JSON.parse(readFileSync('src/engine/models.json', 'utf8')) as Models;

function readClip(name: string) {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', `public/samples/training-${name}.mp4`,
    '-t', '60', '-vf', 'fps=10,scale=320:180:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1'],
  { maxBuffer: 40 * 1024 * 1024 });
  const stride = WIDTH * HEIGHT;
  assert.equal(bytes.length, stride * FS * 60);
  return Array.from({ length: FS * 60 }, (_, i) => Float32Array.from(bytes.subarray(stride * i, stride * (i + 1))));
}

function run(frames: Float32Array[]) {
  const visibility = clipVisibility(frames.map((gray) => frameVisibility(gray, WIDTH)));
  const a = analyze(frames, HEIGHT, WIDTH, model.params);
  const e = estimate(a, model);
  const motion = assessMotion(a, e.wave, e.rr, model.params);
  return { gate: readingGate(motion.state, a.T, FS, e.decision === 'ok', visibility),
    raw_rate: +e.rr.toFixed(1) };
}

const results = [];
const retakes = [];
const durations = [15, 18, 19, 20, 30, 45, 60];
for (const fixture of ['fast', 'shallow', 'shake']) {
  const frames = readClip(fixture);
  for (const duration of durations) {
    const row = run(frames.slice(0, duration * FS));
    if (duration < 20) assert.notEqual(row.gate, 'available', `${fixture} for ${duration} s bypassed the gate`);
    if (fixture === 'fast' && duration === 45) {
      assert.equal(row.gate, 'available');
      assert.ok(Math.abs(row.raw_rate - 75.6) < 3);
    }
    if (fixture === 'shake' && duration >= 20) assert.equal(row.gate, 'motion');
    results.push({ fixture, duration, ...row });
  }
  if (fixture === 'shake') {
    const failed = results.find(row => row.fixture === 'shake' && row.duration === 60)!;
    const recovered = run(readClip('shallow'));
    assert.equal(recovered.gate, 'available');
    retakes.push({ condition: 'camera movement', initial: failed.gate, retake: recovered.gate });
  }
  if (fixture !== 'shallow') continue;
  const recovered = results.find(row => row.fixture === 'shallow' && row.duration === 60)!;
  assert.equal(recovered.gate, 'available');
  const dark = run(frames.map((frame) => frame.map((pixel) => pixel * .05)));
  assert.equal(dark.gate, 'dark');
  retakes.push({ condition: 'low light', initial: dark.gate, retake: recovered.gate });
  results.push({ fixture: 'very dim shallow', duration: 60, ...dark });
  const covered = new Float32Array(WIDTH * HEIGHT).fill(90);
  const flat = run(frames.map(() => covered));
  assert.equal(flat.gate, 'flat');
  retakes.push({ condition: 'blocked view', initial: flat.gate, retake: recovered.gate });
  results.push({ fixture: 'fully covered view', duration: 60, ...flat });
}

const sampler = new CameraSampling(2);
const samples: number[] = [];
const emit = (_index: number, gray: Float32Array) => samples.push(gray[0]);
sampler.push(0, () => new Float32Array([0]), emit);
sampler.push(.08, () => new Float32Array([8]), emit);
sampler.push(.12, () => new Float32Array([12]), emit);
assert.deepEqual(samples, [10], 'interpolate only between observed timestamps');
assert.throws(() => sampler.push(.45, () => new Float32Array([45]), emit), /camera sample/);
assert.deepEqual(samples, [10], 'do not emit a fabricated frame across a gap');
assert.throws(() => grayscale(new Uint8ClampedArray(16)), { message: VIDEO_PIXELS_UNAVAILABLE });
assert.deepEqual(grayscale(new Uint8ClampedArray([0, 0, 0, 255])), new Float32Array([0]));
console.log(JSON.stringify({ cases: results, retakes, camera_grid: 'bracketed interpolation and refusal across a 330 ms gap' }, null, 2));
