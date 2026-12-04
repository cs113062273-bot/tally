import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome' });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4202/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 45000 });
  await context.setOffline(true);
  await page.reload();
  const range = await page.evaluate(async () => {
    const response = await fetch('samples/training-shallow.mp4', { headers: { Range: 'bytes=0-15' } });
    return [response.status, (await response.arrayBuffer()).byteLength];
  });
  assert.deepEqual(range, [206, 16]);
  await button('Shallow breathing').click();
  await page.getByText('Manual check needed', { exact: true }).waitFor({ timeout: 120000 });
  const clip = page.locator('video');
  await clip.evaluate(video => { video.pause(); video.currentTime = 12; });
  await page.waitForFunction(() => !document.querySelector('video').seeking);
  await button('Enhance').click();
  const canvas = page.locator('.motion-preview canvas');
  const raw = await canvas.evaluate(node => node.toDataURL());
  await page.getByRole('figure', { name: 'Enhanced motion' }).getByRole('combobox').selectOption('1');
  assert.notEqual(await canvas.evaluate(node => node.toDataURL()), raw, 'Changing gain must render a different frame');
  const beforeSeek = await canvas.evaluate(node => node.toDataURL());
  await clip.evaluate(video => { video.currentTime = 22; });
  await page.waitForFunction(previous => {
    const video = document.querySelector('video');
    return !video.seeking && Math.abs(video.currentTime - 22) < .1
      && document.querySelector('.motion-preview canvas')?.toDataURL() !== previous;
  }, beforeSeek);
  assert.ok(await clip.isVisible(), 'The original recording stays visible');
  await button('Frame edge').click();
  assert.equal(await canvas.count(), 0);
  await button('Enhance').click();
  await button('Recount by hand').click();
  assert.equal(await canvas.count(), 0, 'Independent tally hides enhanced and model evidence');
  await clip.evaluate(video => { video.currentTime = 2; });
  await page.waitForFunction(() => !document.querySelector('video').seeking);
  await button('Mark a breath').click();
  await clip.evaluate(video => { video.currentTime = 60; });
  await button('Compare with estimate').click();
  await button('Rescue').click();
  await page.getByRole('region', { name: 'Rescue', exact: true }).waitFor();
  await button('Unclear').first().click();
  const download = page.waitForEvent('download');
  await button('Report').click();
  await button('Download summary').click();
  assert.match(readFileSync(await (await download).path(), 'utf8'), /Review 1:.+uncertain/);
  await button('Change source').click();
  await page.getByText('Try a Rescue case', { exact: true }).click();
  await button('Shared miss').click();
  await page.getByRole('region', { name: 'Rescue', exact: true }).waitFor({ timeout: 120000 });
  assert.match(await page.locator('.reading').innerText(), /omissions injected in both review lists/);
  console.log('PASS offline load, cached video range, inference, enhancement, blind tally, Rescue and report');
} finally {
  await browser.close();
}
