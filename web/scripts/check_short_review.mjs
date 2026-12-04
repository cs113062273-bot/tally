import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome' });
try {
  const page = await browser.newPage();
  const file = (name, length) => ({
    name: `${name}.mp4`, mimeType: 'video/mp4',
    buffer: execFileSync('ffmpeg', ['-v', 'error', '-i', `public/samples/training-${name}.mp4`, '-t', `${length}.08`,
      '-vf', 'scale=320:180:flags=area', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '12', '-pix_fmt', 'yuv420p',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024 }),
  });
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4191/');
  await page.locator('#file-input').setInputFiles(file('shake', 18));
  await page.getByRole('button', { name: 'Start counting (18 s)', exact: true }).click();
  await page.getByText('Estimate withheld', { exact: true }).waitFor({ timeout: 90_000 });
  assert.equal(await page.locator('.rate,.range,.tbar,.frequency,.review-trace').count(), 0);
  await page.getByRole('button', { name: 'Recount by hand', exact: true }).click();
  assert.equal(await page.locator('.rate,.range,.tbar,.frequency,.window-panel,.heat').count(), 0);
  await page.locator('video').evaluate((v) => { v.currentTime = 1; });
  await page.getByRole('button', { name: 'Mark a breath' }).click();
  await page.locator('video').evaluate((v) => { v.currentTime = 18; });
  await page.getByRole('button', { name: 'Save manual tally' }).click();
  assert.match(await page.locator('.review-summary').innerText(), /1 marked in 18 s/);
  assert.equal(await page.locator('.rate,.range,.tbar,.frequency').count(), 0);

  await page.locator('#file-input').setInputFiles(file('fast', 45));
  await page.getByRole('button', { name: 'Count by hand only', exact: true }).click();
  await page.locator('video').evaluate((v) => { v.currentTime = 1; });
  await page.getByRole('button', { name: 'Mark a breath' }).click();
  await page.locator('video').evaluate((v) => { v.currentTime = 45; });
  await page.getByRole('button', { name: 'Save manual tally' }).click();
  assert.match(await page.locator('.review-summary').innerText(), /1 marked in 45 s/);
  await page.getByRole('button', { name: 'Start counting (45 s)', exact: true }).click();
  await page.getByText(/45-second clip/).or(page.locator('.reading [role="alert"]')).waitFor({ timeout: 90_000 });
  assert.equal(await page.locator('.reading [role="alert"]').count(), 0, await page.locator('.reading').innerText());
  assert.match(await page.locator('.review-summary').innerText(), /1 marked in 45 s/);
  const estimate = await page.locator('.rate .big').innerText();
  assert.ok(Math.abs(Number(estimate) - 75.6) < 3);
  assert.equal(await page.locator('.tbar').count(), 0);
  console.log(`18 s shake withheld with manual tally retained. Manual-only 45 s tally retained through analysis (${estimate}/min).`);
} finally {
  await browser.close();
}
