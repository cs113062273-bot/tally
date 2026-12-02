// Drive the normal file-picker and worker with paired synthetic recordings.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const url = process.env.TALLY_URL ?? 'http://127.0.0.1:4186/';
const camera = process.argv.includes('--camera');
const tmp = camera ? mkdtempSync(join(tmpdir(), 'tally-motion-camera-')) : null;
const footage = tmp && join(tmp, 'shake.y4m');
let browser;
try {
  if (footage) execFileSync('ffmpeg', ['-loglevel', 'error', '-i', 'public/samples/training-shake.mp4',
    '-vf', 'scale=320:180', '-pix_fmt', 'yuv420p', footage]);
  browser = await chromium.launch({
    ...(process.env.TALLY_BROWSER_EXE ? { executablePath: process.env.TALLY_BROWSER_EXE } : { channel: 'chrome' }),
    args: footage ? ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${footage}`] : [],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: camera ? ['camera'] : [] });
  if (camera) {
    await page.goto(url);
    await page.getByRole('button', { name: 'Use camera', exact: true }).click();
    await page.getByRole('button', { name: /2.11 mo/ }).click();
    const begin = performance.now();
    await page.getByRole('button', { name: 'Start counting for 60 s', exact: true }).click();
    await page.getByText('Movement obscured the count', { exact: true }).waitFor({ timeout: 100000 });
    assert.equal(await page.locator('.rate,.range,.estimate-details').count(), 0);
    console.log(JSON.stringify({ input: 'synthetic webcam', browser: browser.version(), elapsed_s: (performance.now() - begin) / 1000,
      outcome: 'motion obscured, automated reading withheld' }));
  } else {
    const check = async (file, expected) => {
      await page.goto(url);
      await page.locator('#file-input').setInputFiles(resolve(`public/samples/training-${file}.mp4`));
      await page.getByRole('button', { name: /2.11 mo/ }).click();
      const started = performance.now();
      await page.getByRole('button', { name: 'Start counting for 60 s', exact: true }).click();
      assert.equal(await page.locator('.rate,.range').count(), 0, 'No provisional reading before the motion check');
      await page.getByText(expected, { exact: true }).waitFor({ timeout: 120000 });
      assert.equal(await page.locator('.truth').count(), 0, 'Uploaded media has no sample reference data');
      return +((performance.now() - started) / 1000).toFixed(2);
    };
    const shake = await check('shake', 'Movement obscured the count');
    assert.equal(await page.locator('.rate,.range,.estimate-details,.heat').count(), 0, 'Reject displays no automated count');
    await page.getByRole('button', { name: 'Recount by hand' }).click();
    await page.getByRole('region', { name: 'Manual recount' }).waitFor();
    const video = page.locator('video');
    await video.evaluate((v) => { v.currentTime = 1; });
    await page.getByRole('button', { name: 'Mark a breath' }).click();
    await video.evaluate((v) => { v.currentTime = 60; });
    await page.getByRole('button', { name: 'Save manual tally' }).click();
    await page.getByText('Movement obscured the count', { exact: true }).waitFor();
    assert.match(await page.locator('.review-summary').innerText(), /1 marked in 60 s/);
    assert.equal(await page.locator('.rate,.range,.estimate-details').count(), 0);
    const fast = await check('fast', 'Estimated fast breathing');
    assert.equal(await page.locator('.rate .big').innerText(), '76');
    const shallow = await check('shallow', 'Manual check needed');
    await page.getByText('Show automated estimate').click();
    assert.equal(await page.locator('.rate .big').innerText(), '30');
    console.log(JSON.stringify({ browser: browser.version(), inputs: 'ordinary local files', timings_s: { shake, fast, shallow },
      passed: ['camera-motion rejection without sample metadata', 'no misleading count or heat overlay', 'manual review remains available',
        'fast positive control', 'paired shallow-breathing control'] }, null, 2));
  }
} finally {
  await browser?.close();
  if (footage) { try { unlinkSync(footage); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  if (tmp) rmdirSync(tmp);
}
