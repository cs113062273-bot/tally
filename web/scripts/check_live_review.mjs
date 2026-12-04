// Exercise the production camera path with a synthetic webcam and scripted marks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const url = process.env.TALLY_URL ?? 'http://127.0.0.1:4184/';
const tmp = mkdtempSync(join(tmpdir(), 'tally-browser-'));
const calm = 'public/samples/phantom-calm.mp4';
const video = join(tmp, 'calm.y4m');
const short = join(tmp, 'short.mp4');
let browser, page;
try {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-i', calm, '-pix_fmt', 'yuv420p', video]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-i', calm, '-t', '18', '-c', 'copy', short]);
  browser = await chromium.launch({
    ...(process.env.TALLY_BROWSER_EXE ? { executablePath: process.env.TALLY_BROWSER_EXE } : { channel: 'chrome' }),
    args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
  });
  const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (...args) => window.rejectCamera
      ? Promise.reject(new DOMException('Test permission denial', 'NotAllowedError')) : real(...args);
    const Processor = window.MediaStreamTrackProcessor;
    window.hasCameraProcessor = !!Processor;
    if (Processor) {
      const NativeWorker = window.Worker;
      window.cameraDiagnostics = [];
      window.cameraStreams = [];
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          if (!String(args[0]).includes('camera.worker')) return;
          const stream = { frames: 0, posted: false };
          window.cameraStreams.push(stream);
          const post = this.postMessage.bind(this);
          this.postMessage = (...params) => {
            post(...params);
            stream.posted = true;
          };
          this.addEventListener('message', ({ data }) => {
            if (data.type === 'sample') stream.frames++;
            if (data.type === 'interrupted') window.cameraDiagnostics.push(data.reason);
          });
          this.addEventListener('error', (event) => window.cameraDiagnostics.push(event.message));
          this.addEventListener('messageerror', () => window.cameraDiagnostics.push('Camera message not decoded'));
        }
      };
      window.MediaStreamTrackProcessor = class {
        constructor(options) {
          const { readable } = new Processor(options);
          this.readable = readable;
          if (!window.dropCameraFrames) return;
          let first;
          this.readable = readable.pipeThrough(new TransformStream({
            transform(frame, controller) {
              first ??= frame.timestamp;
              const seconds = (frame.timestamp - first) / 1e6;
              if (1.1 <= seconds && seconds < 1.55) frame.close();
              else controller.enqueue(frame);
            },
          }));
        }
      };
    }
  });
  await page.goto(url);
  await page.evaluate(() => { window.rejectCamera = true; });
  await button('Use camera').click();
  await page.getByText(/Camera access was blocked/).waitFor();
  await page.evaluate(() => { window.rejectCamera = false; });
  await button('Use camera').click();
  const start = button('Start counting for 60 s');
  await start.waitFor();
  assert.equal(await start.isEnabled(), false);
  await button(/2–11 mo/).click();

  const hasProcessor = await page.evaluate(() => window.hasCameraProcessor);
  await page.evaluate(() => { window.dropCameraFrames = true; });
  await start.click();
  await button('Mark a breath').waitFor();
  if (!hasProcessor) {
    await page.locator('.live-time').filter({ hasText: /^0:01/ }).waitFor();
    await page.evaluate(() => { const until = performance.now() + 420; while (performance.now() < until) { /* stall */ } });
  }
  await page.getByText(/Camera frames arrived too slowly/).waitFor();
  await page.evaluate(() => { window.dropCameraFrames = false; });
  assert.equal(await page.locator('.reading .verdict[role="status"]').count(), 0);
  await button('Review recording quality').click();
  await page.getByText(/Observation interrupted at approximately/).waitFor();
  await button('Start a fresh observation').click();
  await start.click();
  await button('Stop').click();
  await start.waitFor();
  assert.equal(await page.locator('.review-summary').count(), 0);

  // Reopen the device so the 62-second fake source does not loop during the full minute.
  await button('Change source').click();
  await button('Use camera').click();
  await button(/2–11 mo/).click();
  const begin = performance.now();
  await start.click();
  const mark = button('Mark a breath');
  await mark.waitFor();
  const videoOrigin = await page.locator('video').evaluate((v) => v.currentTime);
  await page.waitForFunction((t) => document.querySelector('video').currentTime >= t, videoOrigin + 0.35);
  await mark.evaluate((el) => { el.click(); el.click(); });
  await page.getByText('1 marked', { exact: true }).waitFor();
  await button('Undo mark').click();
  await page.getByText('0 marked', { exact: true }).waitFor();
  if (hasProcessor && process.argv.includes('--stall-ui')) {
    await page.evaluate(() => { const until = performance.now() + 420; while (performance.now() < until) { /* stall */ } });
  }
  await mark.evaluate(async (el) => {
    for (let i = 0; i < 33; i++) {
      el.click();
      await new Promise((done) => setTimeout(done, 1700));
    }
  });
  const confirm = button('Confirm my full-minute tally');
  const cameraError = page.locator('.panel [role="alert"]');
  await confirm.or(cameraError).waitFor({ timeout: 20000 });
  assert.equal(await cameraError.count(), 0,
    JSON.stringify({ message: await cameraError.allTextContents(), samples: await page.evaluate(() => window.cameraDiagnostics) }));
  assert.equal(await page.locator('.rate, .trace-card, .tbar').count(), 0);
  assert.match(await page.locator('.review-summary').innerText(), /33 marked in 60 s/);
  await confirm.click();
  await page.getByText('Counts agree · observe again', { exact: true }).waitFor();
  const liveElapsed = +((performance.now() - begin) / 1000).toFixed(2);
  const liveRange = await page.locator('p.range').innerText();
  assert.ok(liveElapsed >= 60 && liveElapsed < 85);

  await page.locator('#file-input').setInputFiles(resolve(short));
  await button('Start counting (18 s)').click();
  await page.getByText(/18-second clip/).waitFor();
  await page.getByText('Estimate withheld', { exact: true }).waitFor();
  assert.equal(await page.locator('.rate,.frequency').count(), 0);
  assert.equal(await page.locator('.tbar, [aria-label="Age group"]').count(), 0);
  console.log(JSON.stringify({ chromium_version: browser.version(), synthetic_camera: {
    elapsed_s: liveElapsed, marks: 33, automated_range: liveRange, track_processor: hasProcessor,
  }, passed: ['camera denial and retry', 'no default age', 'missed frame slots rejected', 'stop and restart',
    'duplicate mark and undo', 'blind manual confirmation', 'same-observation agreement requires a fresh minute', 'short clip estimate withheld'] }, null, 2));
} catch (error) {
  if (page) {
    console.error(JSON.stringify(await page.evaluate(() => ({
      timing: window.cameraDiagnostics, workerStreams: window.cameraStreams, nativeSource: window.hasCameraProcessor,
      visible: document.querySelector('.panel')?.innerText,
    })).catch(() => ({}))));
  }
  throw error;
} finally {
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
}
