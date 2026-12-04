import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipVisibility, frameVisibility } from '../src/engine/visibility';
import { readNpy } from './npy';

const [cache = '../../data/cache/vep320', output] = process.argv.slice(2);
const [header, ...lines] = readFileSync('../results/vep/v6test/engine_test_scored.csv', 'utf8').trim().split(/\r?\n/);
const fields = header.split(',');
const records = lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [fields[i], value])));
assert.equal(records.length, 195);
assert.equal(new Set(records.map(({ key }) => key)).size, 195);
const report = { clips: records.length, visible: 0, dark: 0, flat: 0, archived_direct_fast: 0, archived_direct_fast_withheld: 0 };
for (const row of records) {
  const { data, shape: [length, height, width] } = readNpy(join(cache, `${row.key}.npy`));
  assert.ok(length >= 600, `Incomplete minute for ${row.key}`);
  const divisor = data instanceof Uint16Array ? 257 : 1;
  const stride = height * width;
  const samples = Array.from({ length: 600 }, (_, i) =>
    frameVisibility(data.subarray(i * stride, (i + 1) * stride), width, divisor));
  const visibility = clipVisibility(samples);
  report[visibility]++;
  if (row.call === 'fast') {
    report.archived_direct_fast++;
    if (visibility !== 'visible') report.archived_direct_fast_withheld++;
  }
}
const result = JSON.stringify({
  scope: 'Retrospective visibility check on the 195 cached Zakiganj recordings. The v6 estimator and cutoff policy were not refit.',
  ...report,
}, null, 2) + '\n';
if (output) writeFileSync(output, result);
console.log(result);
