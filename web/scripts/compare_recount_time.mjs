// Scripted desktop workflow check. The marks and timings do not represent a human reader.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [path = 'public/samples/phantom-fast.mp4'] = process.argv.slice(2);
const url = process.env.TALLY_URL ?? 'http://127.0.0.1:4184/';
const browser = await chromium.launch(process.env.TALLY_BROWSER_EXE
  ? { executablePath: process.env.TALLY_BROWSER_EXE }
  : { channel: 'chrome' });

try {
  const rows = [];
  for (const route of ['sequential', 'alongside']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', ({ data }) => {
            if (data.type === 'final') window.finalEstimate = { rr: data.snap.rr, hw90: data.snap.halfWidth['90'] };
          });
        }
      };
    });
    await page.goto(url);
    await page.setInputFiles('#file-input', resolve(path));
    const start = page.getByRole('button', { name: 'Start counting for 60 s' });
    await start.waitFor();
    assert.equal(await start.isEnabled(), false, 'Full-minute measurement requires an explicit age');
    assert.equal(await page.locator('[aria-label="Age group"] button').count(), 3);
    await page.getByRole('button', { name: /2–11 mo/ }).click();
    const begin = performance.now();
    if (route === 'sequential') {
      await start.click();
      await page.getByText('Close to the threshold', { exact: true }).waitFor({ timeout: 90000 });
      await page.getByText('Show automated estimate').click();
      assert.match(await page.locator('.reading').innerText() + await page.locator('.estimate-details').innerText(), /90% range/);
      await page.getByRole('button', { name: 'Recount by hand' }).click();
      await page.getByRole('button', { name: 'Play from start' }).click();
    } else {
      await page.getByRole('button', { name: 'Count by hand alongside Tally' }).click();
    }

    await page.waitForFunction(() => document.querySelector('video').currentTime >= 0.5);
    const playbackReady = performance.now();
    assert.equal(await page.locator('.rate, .review-trace, .heat').count(), 0, 'Automated evidence is hidden during the tally');
    const mark = page.getByRole('button', { name: 'Mark a breath', exact: true });
    await mark.evaluate((el) => { el.click(); el.click(); });
    assert.match(await page.locator('.manual-tally').innerText(), /1\s+breath marked/);
    await page.getByRole('button', { name: 'Slow playback' }).click();
    assert.equal(await page.locator('video').evaluate((v) => v.playbackRate), 0.5);
    await page.getByRole('button', { name: 'Slow playback' }).click();
    await page.waitForFunction(() => document.querySelector('video').currentTime >= 1.5);
    await mark.click();
    await page.getByRole('button', { name: 'Undo mark' }).click();
    await mark.click();
    await page.getByRole('button', { name: 'Compare with estimate' }).click({ timeout: 90000 });
    const elapsed = (performance.now() - begin) / 1000;
    const summary = await page.locator('.review-summary').innerText();
    assert.match(summary, /Manual review\s+2 marked in 60 s/);
    assert.equal(await page.getByText('Manual tally available', { exact: true }).count(), 1);
    const engine = await page.evaluate(() => window.finalEstimate);
    assert.ok(engine);
    rows.push({ route, elapsed_s: +elapsed.toFixed(2), playback_ready_s: +((playbackReady - begin) / 1000).toFixed(2), engine });
    if (process.env.TALLY_SCREENSHOT_DIR) {
      await page.screenshot({ path: resolve(process.env.TALLY_SCREENSHOT_DIR, `tally-${route}.png`), fullPage: true });
    }

    await page.getByRole('button', { name: 'Recount by hand' }).click();
    await page.getByRole('button', { name: 'Breaths are hard to see' }).click();
    assert.match(await page.locator('.review-summary').innerText(), /Unable to verify/);
    await page.setInputFiles('#file-input', resolve('public/samples/phantom-calm.mp4'));
    await start.waitFor();
    assert.equal(await start.isEnabled(), false, 'The next input must get its own age selection');
    assert.equal(await page.locator('.review-summary').count(), 0, 'Review does not persist across inputs');
    await page.close();
  }
  assert.deepEqual(rows[0].engine, rows[1].engine, 'Using a separate decoder preserves the worker estimate');
  console.log(JSON.stringify({ chromium_version: browser.version(), fixture: 'synthetic phantom-fast', rows,
    elapsed_difference_s: +(rows[0].elapsed_s - rows[1].elapsed_s).toFixed(2) }, null, 2));
} finally {
  await browser.close();
}
