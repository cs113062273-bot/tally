import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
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
    const estimate = Number(await result.locator('.rate strong').innerText());
    const reference = Number(await result.locator('.sample-ref b').innerText());
    assert.equal(reference, expectedReference);
    const error = await result.getByText(/Absolute error/).innerText();
    assert.ok(Math.abs(Number(error.replace('Absolute error', '').trim()) - Math.abs(estimate - reference)) <= 0.11);
    console.log(`Sample result: ${estimate.toFixed(1)} estimated, ${reference.toFixed(1)} reference, ${error} (breaths/min).`);
  };
  await shownComparison(54.5);
  assert.ok(await page.getByRole('table', { name: 'Model candidates' }).locator('tbody tr').count() >= 2);
  const viewportContains = async (selector) => assert.ok(await page.locator(selector).first().evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth;
  }), `${selector} must fit in the desktop viewport`);
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const selector of ['.viewer', '.assessment-summary', '.review-trace', '.frequency svg', '.window-panel h2']) await viewportContains(selector);
    if (process.env.TALLY_SCREENSHOT_DIR) await page.screenshot({ path: resolve(process.env.TALLY_SCREENSHOT_DIR, `tally-workspace-${width}.png`) });
  }
  const downloadPromise = page.waitForEvent('download');
  await result.getByRole('button', { name: 'Download summary' }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'tally-assessment.txt');
  const summary = readFileSync(await download.path(), 'utf8');
  for (const field of ['Age group:', 'Observation:', 'Manual tally:', '90% prediction interval:', 'Engine: Tally v6']) assert.ok(summary.includes(field));
  assert.equal(await page.locator('.heat').isVisible(), true);
  await page.getByRole('region', { name: 'Frequency evidence' }).waitFor();
  const timeline = page.getByRole('region', { name: 'Motion timeline' });
  const selectWindow = async (start) => {
    await timeline.getByRole('button', { name: new RegExp(`^${start}–`) }).click();
    await page.waitForFunction((target) => !document.querySelector('video').seeking &&
      Math.abs(document.querySelector('video').currentTime - target) < 1, start);
    return page.locator('.heat').evaluate((canvas) => canvas.toDataURL());
  };
  await video.evaluate((element) => element.pause());
  await page.getByRole('button', { name: 'Motion', exact: true }).click();
  assert.notEqual(await selectWindow(5), await selectWindow(35), 'Motion overlay must follow the analysed window');
  const scrub = page.getByRole('slider', { name: 'Seek in analysed video' });
  const before = await selectWindow(5);
  await scrub.focus();
  for (let i = 0; i < 7; i++) await scrub.press('ArrowRight');
  await page.waitForFunction(() => !document.querySelector('video').seeking);
  assert.notEqual(await page.locator('.heat').evaluate(canvas => canvas.toDataURL()), before, 'Sub-second seek must change the motion map');
  await page.getByRole('button', { name: 'Reliability', exact: true }).click();
  assert.equal(await selectWindow(5), await selectWindow(35), 'Whole-clip reliability must stay fixed');
  await page.getByRole('button', { name: 'Mark chest', exact: true }).click();
  let target = page.getByRole('button', { name: /Place chest marker/ });
  await target.press('ArrowLeft');
  await target.press('Enter');
  await page.getByRole('button', { name: 'Mark belly', exact: true }).click();
  target = page.getByRole('button', { name: /Place belly marker/ });
  await target.press('ArrowRight');
  await target.press('Enter');
  assert.deepEqual(await page.locator('.region-marker').allTextContents(), ['Chest', 'Belly']);
  assert.ok(await page.getByLabel('Chest', { exact: true }).count() + await page.getByLabel('Belly', { exact: true }).count() > 0);
  console.log('Featured sample plays through analysis.');

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Steady breathing', exact: true }).click();
  await shownComparison(30.3);
  await page.getByText('Manual check needed', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Breathing trace', exact: true }).waitFor();

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Camera shake', exact: true }).click();
  await page.waitForFunction(hasPlayingVideo);
  await page.getByText('Movement obscured the count', { exact: true }).waitFor({ timeout: 120000 });
  await result.getByText('Withheld', { exact: true }).waitFor();
  assert.equal(await result.getByText(/Absolute error|90% range/).count(), 0);
  assert.equal(await page.locator('.rate').count(), 0);
  assert.equal(await page.getByRole('region', { name: 'Frequency evidence' }).isVisible(), false);
  await page.getByText('Inspect rejected signal', { exact: true }).click();
  await page.getByText('Diagnostic spectrum', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Frame edge', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('button', { name: 'Reliability', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Frame edge', exact: true }).click();
  assert.equal(await page.locator('.heat').isVisible(), true);
  console.log('Camera shake sample withholds the automated reading.');

  await page.getByRole('button', { name: 'Change source' }).click();
  await page.getByRole('button', { name: 'Fast breathing', exact: true }).click();
  await page.getByRole('button', { name: 'Count by hand alongside Tally' }).click();
  await page.getByRole('region', { name: 'Manual recount' }).getByRole('button', { name: 'Mark a breath' }).click();
  assert.match(await page.locator('.manual-tally').innerText(), /1\s+breath marked/);
  assert.equal(await page.locator('.rate, .heat, .frequency, .window-panel').count(), 0);
  await page.getByRole('button', { name: 'Stop both counts' }).click();
  await page.getByRole('button', { name: 'Change source' }).click();
  await page.locator('#file-input').setInputFiles(resolve('public/samples/training-mannequin.mp4'));
  const ageGroup = page.getByRole('group', { name: 'Age group' });
  await ageGroup.waitFor();
  assert.equal(await ageGroup.locator('[aria-pressed="true"]').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Start counting for 60 s' }).isDisabled(), true);
  await page.getByRole('button', { name: /2–11 mo/ }).click();
  await page.getByRole('button', { name: 'Start counting for 60 s' }).click();
  await page.getByRole('region', { name: 'Assessment summary' }).locator('.rate').waitFor({ timeout: 120000 });
  assert.equal(await page.locator('.sample-ref').count(), 0);
  await page.getByRole('button', { name: 'Recount by hand' }).click();
  await page.locator('video').evaluate(v => { v.currentTime = 2; });
  await page.waitForFunction(() => !document.querySelector('video').seeking);
  await page.getByRole('button', { name: 'Mark a breath', exact: true }).press('b');
  await page.getByRole('button', { name: /Jump to breath at 2/ }).waitFor();
  await page.getByRole('button', { name: 'Mark a breath', exact: true }).press('Backspace');
  assert.equal(await page.getByRole('button', { name: /Jump to breath/ }).count(), 0);
  await page.getByRole('button', { name: 'Breaths are hard to see' }).click();
  await page.getByText('Unable to verify', { exact: true }).waitFor();

  await page.getByRole('link', { name: 'Compare recordings' }).click();
  for (const [pair, expected] of [['Steady vs. fast', ['Manual check needed', 'Estimated fast breathing']],
    ['Shallow vs. camera shake', ['Manual check needed', 'Movement obscured the count']]]) {
    await page.getByRole('button', { name: pair, exact: true }).click();
    for (const label of expected) await page.getByText(label, { exact: true }).waitFor({ timeout: 120000 });
    const slider = page.getByRole('slider', { name: 'Seek both recordings' });
    await slider.fill('25');
    await page.waitForFunction(() => [...document.querySelectorAll('video')].every(v => Math.abs(v.currentTime - 25) < .2));
    const overlays = await page.locator('.heat').evaluateAll(items => items.map(canvas => canvas.toDataURL()));
    assert.equal(overlays.length, 2);
    assert.notEqual(overlays[0], overlays[1]);
    const traceTops = await page.locator('.compare-recording .clip-review').evaluateAll(items => items.map(element => element.getBoundingClientRect().top));
    assert.ok(Math.abs(traceTops[0] - traceTops[1]) < 1, 'Comparison traces align across both columns');
    if (pair.includes('shake') && process.env.TALLY_SCREENSHOT_DIR) await page.screenshot({ path: resolve(process.env.TALLY_SCREENSHOT_DIR, 'tally-compare.png'), fullPage: true });
    if (pair.includes('shake')) {
      await slider.fill('59.5');
      await page.waitForFunction(() => [...document.querySelectorAll('video')].every(v => !v.seeking));
      await page.getByRole('button', { name: 'Play both' }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('video')].every(v => v.paused && v.currentTime === 60));
      assert.equal(await slider.inputValue(), '60');
    }
  }

  await page.getByRole('link', { name: 'Count', exact: true }).click();
  for (const [name, filter, detail] of [['dark', 'color=gray:size=320x180:rate=10:duration=25,eq=brightness=-0.6', 'Add more light or count by hand.'],
    ['occluded', 'color=gray:size=320x180:rate=10:duration=25', 'Clear the camera view or count by hand.']]) {
    const buffer = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
    await page.locator('#file-input').setInputFiles({ name: `${name}.mp4`, mimeType: 'video/mp4', buffer });
    await page.getByRole('button', { name: 'Start counting (25 s)' }).click();
    await page.getByText(detail, { exact: true }).waitFor({ timeout: 90000 });
    assert.equal(await page.locator('.rate').count(), 0);
  }
  assert.deepEqual(errors, []);
  console.log('PASS desktop workspace, both live-inference comparisons, summary export, blind tally and keyboard, ordinary upload, low light, and obscured view.');
} finally {
  await browser.close();
}
