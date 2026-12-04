// Runs one consenting adult reader through the desktop pilot. Stores only local, anonymous measurements.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [slotArg] = process.argv.slice(2);
const setup = slotArg === '--check-setup';
const slot = setup ? 1 : Number(slotArg);
assert.ok(Number.isInteger(slot) && slot >= 1 && slot <= 6, 'Pass a participant slot (1–6), or --check-setup.');
const temp = mkdtempSync(join(tmpdir(), 'tally-reader-'));
const source = process.env.TALLY_URL ?? 'http://127.0.0.1:4184/';
const cutoff = 50;
const phantom = join(temp, 'pilot-motion.mp4');
const files = ['public/samples/phantom-calm.mp4', 'public/samples/phantom-fast.mp4', phantom].map((file) => resolve(file));
const modes = ['manual', 'sequential', 'alongside'];
const instructions = {
  manual: 'Choose “Count by hand only”, play the clip, and mark each breath. Save your tally when the minute ends.',
  sequential: 'Start the analysis, then choose “Recount by hand” and play the clip. Mark each breath and compare the tally at the end.',
  alongside: 'Choose “Count by hand alongside Tally”. Mark each breath and compare the tally at the end.',
};
const rows = [];
const output = join(tmpdir(), `tally-reader-${slot}-${Date.now()}.json`);
let browser;

try {
  execFileSync('python', ['../research/scripts/make_phantom.py', phantom, '--size', '640x360', '--rate', '51',
    '--seed', '5501', '--shake', '0.6', '--light', '0.65'], { stdio: 'ignore' });
  browser = await chromium.launch({ channel: 'chrome', headless: setup });
  for (let i = 0; i < modes.length; i++) {
    // The first three slots rotate order and assignment; the second three reverse the rotations.
    const mode = modes[((slot <= 3 ? i : 2 - i) + slot - 1) % modes.length];
    const scene = slot <= 3 ? i : 2 - i;
    const file = files[scene];
    const { breath_times: breaths } = JSON.parse(readFileSync(file.replace(/\.mp4$/, '.json'), 'utf8'));
    const reference = breaths.slice(0, -1).filter((t, k) => t + 0.4 * (breaths[k + 1] - t) < 60).length;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
    const heading = `Reader pilot · Trial ${i + 1} of 3`;
    let observation;
    await page.goto(source);
    await page.setInputFiles('#file-input', {
      name: 'Pilot recording.mp4', mimeType: 'video/mp4', buffer: readFileSync(file),
    });
    await button(/2–11 mo/).click();
    const startName = {
      manual: 'Count by hand only', sequential: 'Start counting for 60 s', alongside: 'Count by hand alongside Tally',
    }[mode];
    await button(startName).waitFor();
    await page.evaluate(({ heading, instruction, startName }) => {
      const banner = document.createElement('p');
      banner.textContent = `${heading}. ${instruction}`;
      banner.style.cssText = 'text-align:center;padding:10px 20px;margin:0;background:#e4ebff;color:#0f2328';
      document.body.prepend(banner);
      for (const el of document.querySelectorAll('.actions button')) {
        if (el.innerText !== startName) el.style.display = 'none';
      }
      document.addEventListener('click', (e) => {
        if (e.target.closest('button')?.innerText === startName && window.pilotStarted === undefined) {
          window.pilotStarted = performance.now();
        }
      }, true);
    }, { heading, instruction: instructions[mode], startName });
    if (!setup) {
      await page.locator('.review-summary').waitFor({ timeout: 300000 });
      observation = await page.evaluate((manual) => {
        const tally = document.querySelector('.review-summary strong');
        const verdict = document.querySelector('.reading .verdict[role="status"]');
        return {
          elapsed_s: (performance.now() - window.pilotStarted) / 1000,
          marks: tally ? Number(tally.textContent) : null,
          app_decision: manual ? null : verdict?.classList.contains('fast') ? 'at_or_above'
            : verdict?.classList.contains('normal') ? 'below' : 'unresolved',
        };
      }, mode === 'manual');
    }
    if (setup) console.log(`Ready: ${mode}`);
    else {
      assert.ok(Number.isFinite(observation.elapsed_s), 'Start time was not captured');
      const { marks, elapsed_s, app_decision } = observation;
      const manualDecision = marks === null ? 'unresolved' : marks >= cutoff ? 'at_or_above' : 'below';
      rows.push({ mode, scene: scene + 1, reference_marks: reference, marks, elapsed_s: +elapsed_s.toFixed(2),
        absolute_count_error: marks === null ? null : Math.abs(marks - reference),
        decision: app_decision ?? manualDecision, missed_fast: reference >= cutoff && (app_decision ?? manualDecision) === 'below' });
      writeFileSync(output, JSON.stringify({ participant_slot: slot, cutoff, rows }, null, 2) + '\n');
      console.log(output);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
}
