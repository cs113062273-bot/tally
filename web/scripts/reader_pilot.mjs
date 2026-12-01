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
  manual: 'Watch the movement and mark each breath. Confirm your tally after the minute ends.',
  sequential: 'Start the analysis, then choose “Recount by hand” and play the clip. Mark each breath and compare the tally at the end.',
  alongside: 'Choose “Count by hand alongside Tally”. Mark each breath and compare the tally at the end.',
};
const rows = [];
const output = join(tmpdir(), `tally-reader-${slot}-${Date.now()}.json`);
let browser;

function manualPage() {
  return `<!doctype html><html lang="en"><title>Tally reader pilot · Manual</title>
    <style>
      body { margin: 40px auto; max-width: 1120px; background: #f1f5f4; font: 16px system-ui; color: #0f2328 }
      main { display: grid; grid-template-columns: 2fr 1fr; gap: 28px }
      video { width: 100%; border-radius: 12px } button { padding: 10px; margin: 4px }
    </style>
    <h1>Count by hand</h1><main>
    <video src="pilot-input.mp4" preload="auto" playsinline muted></video>
    <div><p>Watch the movement and mark each breath. Confirm your tally after the minute ends.</p>
    <p>Age band: 2–11 months · cut-off: 50/min</p>
    <p id="tally" role="status">0 marked</p><p id="clock">0 / 60 s</p>
    <button id="start" disabled>Play from start</button><button id="mark" disabled>Mark a breath</button>
    <button id="undo" disabled>Undo mark</button><button id="done" disabled>Confirm tally</button>
    <button id="unclear" disabled>Breaths are hard to see</button></div></main>
    <script>
      const video = document.querySelector('video');
      const { start, mark, undo, done, unclear, tally, clock } = Object.fromEntries(
        ['start', 'mark', 'undo', 'done', 'unclear', 'tally', 'clock'].map(id => [id, document.getElementById(id)]));
      const marks = [];
      let began;
      video.addEventListener('loadeddata', () => { start.disabled = false; }, { once: true });
      if (video.readyState >= 2) start.disabled = false;
      function show() {
        tally.textContent = marks.length + ' marked';
        undo.disabled = !marks.length;
      }
      function tick() {
        clock.textContent = Math.min(Math.floor(video.currentTime), 60) + ' / 60 s';
        if (video.currentTime < 60) requestAnimationFrame(tick);
        else { video.pause(); mark.disabled = true; done.disabled = !marks.length; }
      }
      start.onclick = async () => {
        began = performance.now();
        await video.play();
        start.disabled = true;
        mark.disabled = false;
        unclear.disabled = false;
        tick();
      };
      mark.onclick = () => {
        if (video.currentTime >= 60 || video.currentTime <= 0) return;
        if (!marks.length || video.currentTime - marks.at(-1) >= 0.25) marks.push(video.currentTime);
        show();
      };
      undo.onclick = () => { marks.pop(); show(); if (video.currentTime >= 60) done.disabled = !marks.length; };
      function finish(count) {
        video.pause();
        window.trial = { elapsed_s: (performance.now() - began) / 1000, marks: count };
      }
      done.onclick = () => finish(marks.length);
      unclear.onclick = () => finish(null);
    </script>`;
}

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
    await page.route('**/pilot-input.mp4', (route) => route.fulfill({ path: file, contentType: 'video/mp4' }));
    await page.goto(source);
    if (mode === 'manual') {
      await page.setContent(manualPage());
      await page.waitForFunction(() => !document.querySelector('#start').disabled);
      if (!setup) {
        await page.waitForFunction(() => window.trial, undefined, { timeout: 300000 });
        observation = await page.evaluate(() => window.trial);
      }
    } else {
      await page.setInputFiles('#file-input', {
        name: 'Pilot recording.mp4', mimeType: 'video/mp4', buffer: readFileSync(file),
      });
      await button(/2–11 mo/).click();
      const startName = mode === 'sequential' ? 'Start counting for 60 s' : 'Count by hand alongside Tally';
      await button(startName).waitFor();
      await page.evaluate(({ heading, instruction, startName }) => {
        const banner = document.createElement('p');
        banner.textContent = `${heading}. ${instruction}`;
        banner.style.cssText = 'text-align:center;padding:10px 20px;margin:0;background:#e4ebff;color:#0f2328';
        document.body.prepend(banner);
        const other = [...document.querySelectorAll('button')].find((el) =>
          /^(Start counting|Count by hand alongside)/.test(el.innerText) && el.innerText !== startName);
        if (other) other.style.display = 'none';
        document.addEventListener('click', (e) => {
          if (e.target.closest('button')?.innerText === startName && window.pilotStarted === undefined) {
            window.pilotStarted = performance.now();
          }
        }, true);
      }, { heading, instruction: instructions[mode], startName });
      if (!setup) {
        await page.locator('.review-summary').waitFor({ timeout: 300000 });
        await page.waitForFunction(() => document.querySelector('.reading .verdict[role="status"]'));
        observation = await page.evaluate(() => {
          const tally = document.querySelector('.review-summary strong');
          const verdict = document.querySelector('.reading .verdict[role="status"]');
          return {
            elapsed_s: (performance.now() - window.pilotStarted) / 1000,
            marks: tally ? Number(tally.textContent) : null,
            app_decision: verdict.classList.contains('fast') ? 'at_or_above'
              : verdict.classList.contains('normal') ? 'below' : 'unresolved',
          };
        });
      }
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
