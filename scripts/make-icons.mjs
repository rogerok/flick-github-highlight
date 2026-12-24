// Rasterizes the official Flick icon (assets/flick-light.svg, MIT, see
// assets/LICENSE) into the extension icon sizes and the store icon with
// headless Chrome, transparent background.
//
// Usage: CHROME_PATH=/path/to/chrome node scripts/make-icons.mjs
import { chromium } from 'playwright-core';
import fs from 'fs';

const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const svg = fs.readFileSync('assets/flick-light.svg', 'utf8');
const outputs = [
  [16, 'extension/icons/icon-16.png'],
  [32, 'extension/icons/icon-32.png'],
  [48, 'extension/icons/icon-48.png'],
  [128, 'extension/icons/icon-128.png'],
  [128, 'store/icon.png'],
];

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 1 });
  for (const [size, out] of outputs) {
    await page.setViewportSize({ width: size, height: size });
    const sized = svg.replace('width="32" height="32"', `width="${size}" height="${size}"`);
    await page.setContent(
      `<html><body style="margin:0;background:transparent"><div id="icon" style="width:${size}px;height:${size}px">${sized}</div></body></html>`,
    );
    await page.locator('#icon').screenshot({ path: out, omitBackground: true });
    console.log(`${size}px -> ${out}`);
  }
} finally {
  await browser.close();
}
