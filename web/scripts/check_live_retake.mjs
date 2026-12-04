// Desktop camera acceptance exercise with two distinct recorded synthetic observations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [manifest] = process.argv.slice(2);
if (!manifest) throw new Error('Usage: check_live_retake.mjs synthetic-pairs.json');
const pair = JSON.parse(readFileSync(manifest, 'utf8')).find(candidate => candidate.id === 'rapid-infant');
assert.ok(pair);
const scratch = mkdtempSync(join(tmpdir(), 'tally-live-retake-'));
const footage = join(scratch, 'two-observations.y4m');
let browser;
try {
  const scale = 'scale=320:180,fps=20,tpad=stop_mode=clone:stop_duration=7';
  execFileSync('ffmpeg', ['-v', 'error', '-i', `${pair.first}.mp4`, '-i', `${pair.second}.mp4`,
    '-filter_complex', `[0:v]${scale},eq=brightness=-0.7[a];[1:v]${scale}[b];[a][b]concat=n=2:v=1:a=0[out]`,
    '-map', '[out]', '-an', '-pix_fmt', 'yuv420p', footage]);
  browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome',
    args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${footage}`] });
  const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4261/');
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const start = button('Start counting for 60 s');
  const started = performance.now();
  await button('Use camera').click();
  await button(/2–11 mo/).click();
  await start.click();
  await button('Breaths are hard to see').click();
  await page.getByRole('region', { name: 'Assessment summary' }).getByText('Withheld', { exact: true }).waitFor({ timeout: 80000 });
  await button('Review recording quality').click();
  await button('Start a fresh observation').click();
  await page.waitForFunction(() => document.querySelector('video').currentTime >= 69.2, null, { timeout: 25000 });
  await page.getByText('Framing ready', { exact: true }).waitFor({ timeout: 25000 });
  await start.click();
  const mark = button('Mark a breath');
  await mark.waitFor();
  await mark.evaluate(async node => {
    for (let count = 0; count < 73; count++) {
      node.click();
      await new Promise(resolve => setTimeout(resolve, 790));
    }
  });
  await button('Confirm my full-minute tally').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.assessment-summary .rate').count(), 0);
  await button('Confirm my full-minute tally').click();
  await page.getByText('Estimated fast breathing', { exact: true }).waitFor();
  await page.getByText('Estimate now available', { exact: true }).waitFor();
  const downloaded = page.waitForEvent('download');
  await button('Download summary').click();
  const report = readFileSync(await (await downloaded).path(), 'utf8');
  assert.match(report, /Prior observation: 60 s .* Estimate withheld/);
  assert.match(report, /Hand tally used for the decision: 73/);
  assert.match(report, /Fresh observation required: No/);
  console.log(JSON.stringify({ status: 'PASS', first: 'dark and withheld', followUp: 'fast after hand tally',
    marked: 73, total_elapsed_s: +((performance.now() - started) / 1000).toFixed(2), source: 'two synthetic camera takes' }));
} finally {
  await browser?.close();
  rmSync(scratch, { recursive: true, force: true });
}
