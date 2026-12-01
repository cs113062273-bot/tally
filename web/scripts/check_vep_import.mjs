// Post-hoc browser transfer check. Requires the locally obtained VEP files.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [directory = '../../data/vep/Video Files'] = process.argv.slice(2);
const paths = new Map(readdirSync(directory, { recursive: true })
  .filter((path) => path.toLowerCase().endsWith('.mp4'))
  .map((path) => [basename(path, '.mp4').toLowerCase(), resolve(directory, path)]));
const csv = readFileSync('../results/vep/v6test/engine_test_scored.csv', 'utf8').trim().split(/\r?\n/);
const fields = csv.shift().split(',');
const rows = csv.map((line) => {
  const values = line.split(',');
  assert.equal(values.length, fields.length);
  return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
}).sort((a, b) => a.key.localeCompare(b.key));
const actualFast = (row) => Number(row.ref) >= Number(row.imci_thr);
const cases = [
  ...rows.filter((r) => r.call === 'notfast' && actualFast(r)),
  rows.find((r) => r.call === 'fast'),
  rows.find((r) => r.call === 'notfast' && !actualFast(r)),
  rows.find((r) => r.call === 'recount' && Number(r.age_m) < 2),
];
assert.equal(cases.length, 6);
const url = new URL(process.env.TALLY_URL ?? 'http://127.0.0.1:4184/');
const browser = await chromium.launch({ channel: 'chrome' });
const checks = [];
try {
  for (const row of cases) {
    const path = paths.get(row.filename.toLowerCase());
    assert.ok(path, `Missing local VEP video for ${row.key}`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const externalRequests = [];
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === url.origin) return route.continue();
      externalRequests.push(new URL(route.request().url()).origin);
      return route.abort();
    });
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', ({ data }) => {
            if (data.type === 'final') window.finalEstimate = {
              rate: data.snap.rr, half_width_90: data.snap.halfWidth['90'], frames: data.snap.covered,
            };
          });
        }
      };
    });
    await page.goto(url.href);
    await page.setInputFiles('#file-input', path);
    const group = page.getByRole('group', { name: 'Age group' });
    const age = Number(row.age_m);
    await group.getByRole('button', { name: age < 2 ? /<2 mo/ : age < 12 ? /2–11 mo/ : /12–59 mo/ }).click();
    const began = performance.now();
    await page.getByRole('button', { name: 'Start counting for 60 s' }).click();
    const status = page.locator('.reading > .verdict[role="status"]');
    await status.waitFor({ timeout: 120000 });
    const shown = await status.locator('b').innerText();
    const measured = await page.evaluate(() => window.finalEstimate);
    assert.equal(measured.frames, 600);
    assert.notEqual(await status.getAttribute('class'), 'verdict normal');
    assert.deepEqual(externalRequests, []);
    checks.push({ key: row.key, reference: Number(row.ref), age_cutoff: Number(row.imci_thr),
      archived_call: row.call, archived_rate: Number(row.rr), browser: measured, status_without_manual: shown,
      elapsed_s: +((performance.now() - began) / 1000).toFixed(2) });
    await page.close();
  }
  console.log(JSON.stringify({ chromium_version: browser.version(),
    scope: 'Post-hoc desktop browser import check on selected archived VEP children. No media or requests left localhost.',
    selection: 'Three historical misses, first key with a fast call, first key with a true below-cut-off call, and first infant under 2 months with a recount.',
    checks }, null, 2));
} finally {
  await browser.close();
}
