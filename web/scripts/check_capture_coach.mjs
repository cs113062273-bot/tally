import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.TALLY_BROWSER ?? 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    window.scene = 'clear';
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      let tick = 0;
      setInterval(() => {
        if (window.scene === 'frames') return;
        tick++;
        ctx.fillStyle = window.scene === 'dark' ? '#101010' : '#b0b0b0';
        ctx.fillRect(0, 0, 320, 180);
        if (window.scene === 'dark' || window.scene === 'detail') return;
        for (let y = 0; y < 180; y += 13) for (let x = 0; x < 320; x += 13) {
          const moving = window.scene === 'camera' || (window.scene === 'local' && x >= 64 && x <= 250 && y >= 30 && y <= 150);
          const shift = moving ? Math.round(7 * Math.sin(tick * .39)) : 0;
          ctx.fillStyle = (x + y) % 26 ? '#505050' : '#d0d0d0';
          ctx.fillRect(x + shift, y, 8, 9);
        }
      }, 41);
      return canvas.captureStream(24);
    };
  });
  await page.goto(process.env.TALLY_URL ?? 'http://127.0.0.1:4202/');
  await page.getByRole('button', { name: 'Use camera' }).click();
  const coach = page.getByRole('status', { name: 'Capture quality' });
  await coach.getByText('Framing ready').waitFor();
  for (const [scene, hint] of [['dark', 'Add more light'], ['detail', 'Check focus and clear the view'],
    ['camera', 'Steady the camera'], ['local', 'Wait for large movements to settle'], ['frames', 'Camera preview is interrupted']]) {
    await page.evaluate(scene => { window.scene = scene; }, scene);
    await coach.getByText(hint, { exact: true }).waitFor({ timeout: 7000 });
    await page.evaluate(() => { window.scene = 'clear'; });
    await coach.getByText('Framing ready').waitFor();
  }
  assert.ok(await page.locator('.capture-guide').isVisible());
  console.log('PASS live preview lighting, detail, global motion, local activity, frame interruption and recovery');
} finally {
  await browser.close();
}
