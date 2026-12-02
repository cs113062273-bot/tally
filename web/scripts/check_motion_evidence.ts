import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeSignals, type Params } from '../src/engine/analysis';
import { frameMedian, median } from '../src/engine/dsp';
import { callAt } from '../src/engine/estimator';
import { motionEvidence, peripheralMotion } from '../src/engine/motionEvidence';
import { stabilizeByMargins } from '../src/engine/peripheralStabilization';
import { removePeripheralPeriod } from '../src/engine/periodicResidual';
import { credibleFastEvidence } from '../src/engine/thresholdEvidence';

const T = 600, fs = 10, gh = 8, gw = 10;
for (const size of [1, 2, 3, 15, 30, 99, 100]) {
  for (let seed = 0; seed < 64; seed++) {
    const base = Float64Array.from({ length: size }, (_, i) => ((seed * (i + 149) + 59 * i * i) % 127) / 3);
    assert.equal(frameMedian(base.slice()), median(base));
    assert.equal(frameMedian(base.map(() => seed)), seed);
  }
}
const camera = Float64Array.from({ length: T }, (_, i) => Math.sin(2 * Math.PI * .9 * i / fs));
const breathing = Float64Array.from({ length: T }, (_, i) => Math.sin(2 * Math.PI * 1.4 * i / fs));
const X = new Float64Array(2 * gw * gh * T);
for (let s = 0; s < gw * gh; s++) X.set(camera, s * T);
const background = peripheralMotion({ X, T, gh, gw, nch: 2 });
const nuisance = motionEvidence(camera, background, .9, fs);
assert.ok(nuisance.motion_coherence > .99 && nuisance.motion_residual < .02);
const clean = motionEvidence(breathing, background, 1.4, fs);
assert.ok(clean.motion_prominence < .001);

const evidence = credibleFastEvidence([25.6, 79.9, 80.0], [.28, .78, .8], [50]);
assert.equal(evidence['50'].fast, .8);
const estimate = { rr: 25.6, halfWidth: { '90': 9 }, decision: 'ok', hFast: { '50': .1 }, candidateEvidence: evidence };
assert.equal(callAt(estimate, 50, .6), 'notfast');
assert.equal(callAt(estimate, 50, .6, { reviewAt: .7 }), 'recount');
assert.equal(callAt(estimate, 50, .6, { elevateAt: .6 }), 'notfast');
assert.equal(callAt(estimate, 50, .6, { elevateAt: .55 }), 'fast');
assert.deepEqual(credibleFastEvidence([25.6, 80], [.28, .8], [50]), evidence);

const height = 120, width = 144, length = 90;
const texture = (x: number, y: number) => 128 + 35 * Math.sin(.22 * x + .16 * y)
  + 30 * Math.sin(.17 * x - .23 * y) + 12 * Math.sin(.09 * x + .45 * y);
const render = (i: number, camera: boolean) => Float32Array.from({ length: width * height }, (_, pos) => {
  const x = pos % width, y = Math.floor(pos / width);
  const phase = 2 * Math.PI * .8 * i / fs;
  const shift = camera ? 2.2 * Math.sin(phase) : 0;
  const expansion = camera ? .023 * Math.cos(phase) : 0;
  const rotation = camera ? .022 * Math.sin(phase) : 0;
  const xx = x - shift - expansion * (x - width / 2) + rotation * (y - height / 2);
  const yy = y - expansion * (y - height / 2) - rotation * (x - width / 2);
  return texture(xx, yy) + 20 * Math.sin(2 * Math.PI * 1.3 * i / fs)
    * Math.exp(-((xx - width / 2) ** 2 + (yy - height / 2) ** 2) / 190);
});
const cleanFrames = Array.from({ length }, (_, i) => render(i, false));
const perturbed = Array.from({ length }, (_, i) => render(i, true));
const stabilized = stabilizeByMargins(perturbed, height, width);
assert.ok(stabilized.applied && stabilized.coverage > .95);
const interiorError = (frames: Float32Array[]) => frames.reduce((error, f, i) => {
  for (let y = 8; y < height - 8; y++) for (let x = 8; x < width - 8; x++) {
    error += Math.abs(f[y * width + x] - cleanFrames[i][y * width + x]);
  }
  return error;
}, 0);
assert.ok(interiorError(stabilized.frames) < .22 * interiorError(perturbed));

const params = JSON.parse(readFileSync('src/engine/models.json', 'utf8')).params as Params;
const motion = new Float64Array(3 * gw * gh * T);
motion.set(X);
const offset = (3 * gw + 4) * T;
for (let i = 0; i < T; i++) motion[offset + i] += .25 * breathing[i];
const analysis = analyzeSignals(motion, T, gh, gw, [], params);
const residual = removePeripheralPeriod(analysis, params);
assert.ok(residual.referenceRates.some((rr) => Math.abs(rr - 54) < .5));
const correlation = (values: Float64Array, ref: Float64Array) => values.reduce((sum, v, i) => sum + v * ref[i], 0);
const before = analysis.X.subarray(offset, offset + T), after = residual.analysis.X.subarray(offset, offset + T);
assert.ok(Math.abs(correlation(after, camera)) < .2 * Math.abs(correlation(before, camera)));
assert.ok(correlation(after, breathing) > .7 * correlation(before, breathing));
console.log('PASS motion attribution, hidden-fast evidence, margin registration, and peripheral regression');
