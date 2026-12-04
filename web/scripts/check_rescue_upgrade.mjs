import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome' });
const base = process.env.TALLY_URL ?? 'http://127.0.0.1:4261/';

async function assessment(page, title, mode) {
  await page.goto(base);
  await page.getByText('Try a Rescue case', { exact: true }).click();
  await page.getByRole('button', { name: title, exact: true }).click();
  const panel = page.getByRole('region', { name: mode, exact: true });
  await panel.waitFor({ timeout: 120_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 2, `${title} overflows the desktop viewport`);
  return panel;
}

async function exportText(page) {
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download summary' }).click();
  return readFile(await (await saved).path(), 'utf8');
}

try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const wide = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await Promise.all([
    (async () => {
      let rescue = await assessment(desktop, 'Shared miss', 'Rescue');
      const segments = rescue.getByRole('group', { name: 'Review segments' }).getByRole('button');
      for (let index = 0; index < await segments.count() && !await rescue.getByText('Possible shared miss').count(); index++) {
        await segments.nth(index).click();
      }
      const shared = rescue.getByText('Possible shared miss').first();
      await shared.waitFor();
      const firstEvent = await shared.boundingBox();
      assert.ok(firstEvent && firstEvent.y + firstEvent.height < 900, 'A shared candidate should fit in the first desktop viewport');
      if (process.env.TALLY_SCREENSHOT_DIR) await desktop.screenshot({ path: resolve(process.env.TALLY_SCREENSHOT_DIR, 'rescue-desktop.png') });
      await rescue.getByRole('button', { name: 'Play this segment' }).click();
      await desktop.waitForFunction(() => document.querySelector('video').currentTime > 0);
      await rescue.getByRole('button', { name: /Possible shared miss/ }).first().click();
      await rescue.getByRole('button', { name: 'Unclear', exact: true }).first().click();
      await desktop.getByText('Repeat with a new minute', { exact: true }).waitFor();
      let record = await exportText(desktop);
      assert.match(record, /Review 1: .*shared.*uncertain/);
      assert.match(record, /Fresh observation required: Yes/);
      await desktop.getByRole('button', { name: 'Report', exact: true }).click();
      await desktop.getByRole('button', { name: 'Rescue', exact: true }).click();
      await rescue.getByRole('button', { name: 'Undo last change' }).click();
      await rescue.getByText('Edit event marks').click();
      await rescue.getByRole('button', { name: /^Add at / }).click();
      await rescue.getByRole('button', { name: 'Move to playhead' }).click();
      await rescue.getByRole('button', { name: 'Remove mark' }).click();
      record = await exportText(desktop);
      assert.match(record, /Original AI events \(s\)/);
      assert.match(record, /Review 2: .*undo/);
      assert.match(record, /Review 4: .* → /);
      assert.match(record, /Review 5: .*not-breath/);
      await rescue.getByRole('button', { name: 'Discard review' }).click();
      record = await exportText(desktop);
      assert.doesNotMatch(record, /Review 1:/);

      rescue = await assessment(desktop, 'Near the cut-off', 'Rescue');
      while (await rescue.getByRole('button', { name: /pending.*cut-off/ }).count()) {
        await rescue.getByRole('button', { name: /pending.*cut-off/ }).first().click();
        const choices = rescue.getByRole('button', { name: 'Breath', exact: true });
        for (const choice of await choices.all()) await choice.click();
      }
      await desktop.getByText('Repeat with a new minute', { exact: true }).waitFor();
      record = await exportText(desktop);
      assert.match(record, /The reviewed tally crosses the age cut-off/);
      assert.match(record, /Hand tally used for the decision: .*reviewed hand tally/);
    })(),
    (async () => {
      let panel = await assessment(wide, 'Camera motion', 'Quality Rescue');
      await panel.getByRole('button', { name: /Frame-edge motion/ }).first().click();
      await panel.getByRole('button', { name: 'Inspect stabilization' }).click();
      await wide.locator('canvas').first().waitFor();
      if (process.env.TALLY_SCREENSHOT_DIR) await wide.screenshot({ path: resolve(process.env.TALLY_SCREENSHOT_DIR, 'quality-rescue-desktop.png') });
      const shaken = await exportText(wide);
      assert.match(shaken, /AI estimate: Withheld/);
      assert.equal(await panel.getByLabel('Inspect local movement').count(), 0);
      panel = await assessment(wide, 'Obscured view', 'Quality Rescue');
      await panel.getByText('Clear the view and bring the chest and abdomen into focus.').waitFor();
      const blocked = await exportText(wide);
      assert.match(blocked, /Obscured or low-detail view/);
      assert.doesNotMatch(blocked, /Original AI events|prediction interval|Synthetic reference/);
      assert.equal(await panel.getByLabel('Inspect local movement').count(), 0);

      const file = wide.waitForEvent('filechooser');
      await panel.getByRole('button', { name: 'Start a fresh observation' }).click();
      await (await file).setFiles(resolve('public/samples/training-fast.mp4'));
      const start = wide.getByRole('button', { name: 'Start counting for 60 s' });
      await start.click();
      const summary = wide.getByRole('region', { name: 'Assessment summary' });
      await summary.getByText('Confirm the new minute by hand', { exact: true }).waitFor({ timeout: 120_000 });
      assert.equal(await summary.getByText('Estimated fast breathing', { exact: true }).count(), 0);
      await wide.getByRole('button', { name: 'Recount by hand', exact: true }).click();
      const manual = wide.getByRole('region', { name: 'Manual recount' });
      await manual.getByRole('button', { name: 'Mark a breath' }).waitFor();
      const clip = wide.locator('video');
      for (let count = 0; count < 75; count++) {
        await clip.evaluate((video, time) => new Promise(resolve => {
          video.addEventListener('seeked', resolve, { once: true });
          video.currentTime = time;
        }), .45 + .79 * count);
        await manual.getByRole('button', { name: 'Mark a breath' }).click();
      }
      await clip.evaluate(video => { video.currentTime = 60; });
      await manual.getByRole('button', { name: 'Compare with estimate' }).click();
      await summary.getByText('Estimated fast breathing', { exact: true }).waitFor();
      const retake = await exportText(wide);
      assert.match(retake, /Prior observation: 60 s .* Estimate withheld/);
      assert.match(retake, /Hand tally used for the decision: 75/);
      assert.match(retake, /Fresh observation required: No/);

      panel = await assessment(wide, 'Manual miss', 'Rescue');
      const windows = panel.getByRole('group', { name: 'Review segments' }).getByRole('button');
      const aiOnly = panel.getByRole('button', { name: /AI only/ });
      for (let i = 0; i < await windows.count() && !await aiOnly.count(); i++) await windows.nth(i).click();
      assert.ok(await aiOnly.count(), await panel.innerText());
    })(),
  ]);
  console.log('PASS all five training cases, reported event edits and undo, age cut-off crossing, quality refusal, linked retake, and both desktop layouts');
} finally {
  await browser.close();
}
