// Exercise the real model and recording path with scripted input. No reader results are collected.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4202/');
  await button('Try the sample').click();
  await button('Recount by hand').waitFor({ timeout: 120000 });
  assert.equal(await button('Rescue').isDisabled(), true);
  await button('Recount by hand').click();
  assert.equal(await page.locator('.rate,.heat,.frequency,.rescue-panel').count(), 0);
  const seek = async time => {
    await page.locator('video').evaluate((video, time) => { video.currentTime = time; }, time);
    await page.waitForFunction(() => !document.querySelector('video').seeking);
  };
  for (const time of [1.1, 3.2, 6.1]) {
    await seek(time);
    await button('Mark a breath').click();
  }
  await seek(60);
  await button('Compare with estimate').click();
  await button('Rescue').click();
  const panel = page.getByRole('region', { name: 'Rescue', exact: true });
  const segment = await panel.getByRole('group', { name: 'Review segments' }).getByRole('button').first().innerText();
  const end = Number(segment.match(/([0-9.]+) s/)[1]);
  await button('Play this segment').click();
  await page.waitForFunction(end => {
    const video = document.querySelector('video');
    return video.paused && Math.abs(video.currentTime - end) < .12;
  }, end);
  await panel.getByRole('button', { name: 'Unclear', exact: true }).first().click();
  await page.getByText('Repeat with a new minute', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Breath', exact: true }).first().click();
  const pending = page.waitForEvent('download');
  await button('Report').click();
  await button('Download summary').click();
  const report = readFileSync(await (await pending).path(), 'utf8');
  assert.match(report, /Manual tally: 3 marked/);
  assert.match(report, /Review 1:.+uncertain/);
  assert.match(report, /Review 2:.+breath/);
  await button('Change source').click();
  assert.equal(await page.locator('.rescue-panel').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS blind Rescue, bounded replay, uncertainty gate, revision export and source reset');
} finally {
  await browser.close();
}
