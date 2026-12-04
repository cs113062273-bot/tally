// Runs one consenting adult reader through the desktop pilot. Stores only local, anonymous measurements.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [slotArg, consent] = process.argv.slice(2);
const setup = slotArg === '--check-setup';
const slot = setup ? 1 : Number(slotArg);
assert.ok(Number.isInteger(slot) && slot >= 1 && slot <= 6, 'Pass a participant slot (1–6), or --check-setup.');
assert.ok(setup || consent === '--consented', 'Use --consented after the reader has agreed to participate.');
const source = process.env.TALLY_URL ?? 'http://127.0.0.1:4202/';
const cutoff = 50;
const files = ['training-calm', 'training-mannequin', 'training-shake'].map(name => resolve(`public/samples/${name}.mp4`));
const modes = ['manual', 'alongside', 'rescue'];
const instructions = {
  manual: 'Choose “Count by hand only”, play the clip, and mark each breath. Save your tally when the minute ends.',
  alongside: 'Count alongside Tally. Use the original analysis and result to check your count.',
  rescue: 'Count alongside Tally, then use Rescue to inspect disputed breaths or recording quality.',
};
const rows = [];
const output = join(tmpdir(), `tally-reader-${slot}-${Date.now()}.json`);
let browser;

try {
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
    const startName = mode === 'manual' ? 'Count by hand only' : 'Count by hand alongside Tally';
    await button(startName).waitFor();
    await page.evaluate(({ heading, instruction, startName, mode }) => {
      const controls = document.createElement('section');
      controls.style.cssText = 'position:sticky;top:0;z-index:10;text-align:center;padding:9px 14px;background:#e4ebff;color:#0f2328';
      const banner = document.createElement('p');
      banner.textContent = `${heading}. ${instruction}`;
      controls.append(banner);
      const finish = document.createElement('button');
      finish.textContent = 'Finish trial';
      finish.disabled = true;
      const stop = document.createElement('button');
      stop.textContent = 'Leave trial unresolved';
      controls.append(finish, stop);
      const qualityAnswer = document.createElement('select');
      qualityAnswer.setAttribute('aria-label', 'Why was the AI estimate withheld?');
      qualityAnswer.hidden = true;
      for (const [value, label] of [['', 'Why was the estimate withheld?'], ['motion', 'Camera or frame movement'],
        ['visibility', 'Low light or limited view'], ['signal', 'Unclear breathing signal'], ['unknown', 'Unsure']]) {
        qualityAnswer.add(new Option(label, value));
      }
      controls.append(qualityAnswer);
      document.body.prepend(controls);
      if (mode !== 'rescue') {
        const style = document.createElement('style');
        style.textContent = '.rescue-stage,.rescue-entry,.quality-rescue-entry,.enhance-toggle { display: none !important; }';
        document.head.append(style);
      }
      for (const el of document.querySelectorAll('.actions button')) {
        if (el.innerText !== startName) el.style.display = 'none';
      }
      let reviewActions = 0;
      document.addEventListener('click', (e) => {
        const button = e.target.closest('button');
        if (button?.innerText === startName && window.pilotStarted === undefined) {
          window.pilotStarted = performance.now();
        }
        if (button?.closest('.rescue-panel')) reviewActions++;
      }, true);
      let savedAt = null, replayStart = null, replayMs = 0;
      const video = document.querySelector('video');
      video.addEventListener('play', () => { if (savedAt !== null) replayStart = performance.now(); });
      video.addEventListener('pause', () => {
        if (replayStart !== null) { replayMs += performance.now() - replayStart; replayStart = null; }
      });
      new MutationObserver(() => {
        const manualSaved = !!document.querySelector('.assessment-summary .review-summary');
        if (manualSaved) savedAt ??= performance.now();
        const busy = !!document.querySelector('.sample-progress progress');
        qualityAnswer.hidden = !document.querySelector('.assessment-summary .withheld');
        finish.disabled = !manualSaved || busy || (!qualityAnswer.hidden && !qualityAnswer.value);
      }).observe(document.getElementById('root'), { childList: true, subtree: true });
      qualityAnswer.addEventListener('change', () => {
        finish.disabled = !qualityAnswer.value || !document.querySelector('.assessment-summary .review-summary');
      });
      const finishTrial = unresolved => {
        if (window.pilotObservation) return;
        const tally = document.querySelector('.assessment-summary .review-summary strong');
        const reviewed = document.querySelector('[data-reviewed-count]');
        const inReview = !!document.querySelector('.assessment-summary .rescue-summary');
        const aiStatus = document.querySelector('.assessment-summary .verdict[role="status"]')?.classList;
        const original = tally ? Number(tally.textContent) : null;
        const final = unresolved ? null : reviewed ? Number(reviewed.dataset.reviewedCount) : inReview ? null : original;
        window.pilotObservation = {
          elapsed_s: window.pilotStarted === undefined ? null : (performance.now() - window.pilotStarted) / 1000,
          replay_s: (replayMs + (replayStart === null ? 0 : performance.now() - replayStart)) / 1000,
          original, final, unresolved: unresolved || final === null,
          review_actions: reviewActions,
          withheld_reason: qualityAnswer.hidden ? null : qualityAnswer.value || null,
          app_decision: mode === 'manual' ? null : aiStatus?.contains('fast') ? 'at_or_above'
            : aiStatus?.contains('normal') ? 'below' : 'unresolved',
        };
      };
      finish.addEventListener('click', () => finishTrial(false));
      stop.addEventListener('click', () => finishTrial(true));
    }, { heading, instruction: instructions[mode], startName, mode });
    if (!setup) {
      const ended = await page.waitForFunction(() => window.pilotObservation, null, { timeout: 360000 })
        .then(handle => handle.jsonValue(), () => null);
      observation = ended ?? { elapsed_s: 360, replay_s: null, original: null, final: null, unresolved: true, app_decision: 'timeout' };
    }
    if (setup) console.log(`Ready: ${mode}`);
    else {
      const { original, final, elapsed_s, replay_s, app_decision, unresolved, review_actions, withheld_reason } = observation;
      const decision = final === null ? 'unresolved' : final >= cutoff ? 'at_or_above' : 'below';
      rows.push({ mode, scene: scene + 1, reference_marks: reference, original, final, elapsed_s: elapsed_s === null ? null : +elapsed_s.toFixed(2),
        replay_s: replay_s === null ? null : +replay_s.toFixed(2),
        absolute_count_error: final === null ? null : Math.abs(final - reference), unresolved,
        review_actions, withheld_reason,
        changed_toward_error: original === null || final === null ? null : Math.abs(final - reference) > Math.abs(original - reference),
        decision, app_decision, missed_fast: reference >= cutoff && decision === 'below' });
      writeFileSync(output, JSON.stringify({ participant_slot: slot, cutoff, rows }, null, 2) + '\n');
      console.log(output);
    }
    await page.close();
  }
} finally {
  await browser?.close();
}
