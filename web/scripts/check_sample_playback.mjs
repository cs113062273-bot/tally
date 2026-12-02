import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'msedge' });
const mobile = process.argv.includes('--mobile');
try {
  const page = await browser.newPage(mobile ? devices['Pixel 7'] : { viewport: { width: 1536, height: 740 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4191/');
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  const progress = page.getByRole('progressbar', { name: /Analysing sample/ });
  await progress.waitFor();
  await page.getByText('Example age').waitFor();
  assert.equal(await page.getByRole('group', { name: 'Age group' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Change source' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Count by hand alongside Tally' }).isEnabled(), true);
  const hasPlayingVideo = () => {
    const video = document.querySelector('video');
    return video && !video.paused && video.currentTime > 0.5;
  };
  await page.waitForFunction(hasPlayingVideo);
  // Frame callbacks distinguish video actually advancing from a static preview with a running analysis cursor.
  const video = page.locator('video');
  assert.equal(await video.evaluate(async (element) => {
    const nextFrame = () => new Promise((resolve) => element.requestVideoFrameCallback((_now, frame) => resolve(frame)));
    const first = await nextFrame();
    const second = await nextFrame();
    return second.mediaTime > first.mediaTime && second.presentedFrames > first.presentedFrames;
  }), true);
  await page.getByRole('button', { name: 'Recount by hand' }).waitFor({ timeout: 120000 });
  assert.ok(await video.evaluate((element) => element.currentTime > 0.5), 'The result must not rewind the playing video');
  const result = page.getByRole('region', { name: 'Sample result' });
  const shownComparison = async (expectedReference) => {
    await result.locator('.rate').waitFor({ timeout: 120000 });
    assert.equal(await page.locator('.estimate-details').count(), 0, 'The sample estimate must be visible without opening a disclosure');
    const [estimate, reference] = (await result.locator('dd').allTextContents()).map(Number);
    assert.equal(reference, expectedReference);
    const error = Math.abs(estimate - reference).toFixed(1);
    await result.getByText(`Absolute error ${error}`, { exact: true }).waitFor();
    console.log(`Sample result: ${estimate.toFixed(1)} estimated, ${reference.toFixed(1)} reference, ${error} error (breaths/min).`);
  };
  await shownComparison(54.5);
  assert.equal(await page.locator('.heat').isVisible(), false);
  await page.locator('.motion-map summary').click();
  await page.getByText('Highlights movement used in the breathing estimate.').waitFor();
  assert.equal(await page.locator('.heat').isVisible(), true);
  console.log('Featured sample plays through analysis.');

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Steady breathing', exact: true }).click();
  await shownComparison(30.3);
  await page.getByText('Below the cut-off · verify by hand', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Breathing trace', exact: true }).waitFor();

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Camera shake', exact: true }).click();
  await page.waitForFunction(hasPlayingVideo);
  await page.getByText('Movement obscured the count', { exact: true }).waitFor({ timeout: 120000 });
  await result.getByText('Withheld', { exact: true }).waitFor();
  assert.equal(await result.getByText(/Absolute error|90% range/).count(), 0);
  assert.equal(await page.locator('.rate, .heat, .motion-map').count(), 0);
  console.log('Camera shake sample withholds the automated reading.');

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Fast breathing', exact: true }).click();
  await page.getByRole('button', { name: 'Count by hand alongside Tally' }).click();
  await page.getByRole('region', { name: 'Manual recount' }).getByRole('button', { name: 'Mark a breath' }).click();
  assert.match(await page.locator('.manual-tally').innerText(), /1\s+breath marked/);
  assert.equal(await page.locator('.rate, .heat').count(), 0);
  await page.getByRole('button', { name: 'Stop both counts' }).click();
  await page.getByRole('button', { name: 'Change source' }).click();
  await page.locator('#file-input').setInputFiles(resolve('public/samples/training-mannequin.mp4'));
  const ageGroup = page.getByRole('group', { name: 'Age group' });
  await ageGroup.waitFor();
  assert.equal(await ageGroup.locator('[aria-pressed="true"]').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Start counting for 60 s' }).isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log(`Sample playback, analysis, manual tally and uploaded-video age check passed (${mobile ? 'mobile viewport' : 'desktop'}).`);
} finally {
  await browser.close();
}
