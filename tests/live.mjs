#!/usr/bin/env node
/**
 * Real-Chrome end-to-end verification for Flick Syntax for GitHub (v0.1.0).
 *
 * Loads the packaged extension (dist/extension) into Chrome for Testing,
 * visits live GitHub surfaces owned by this project and checks:
 *   - highlights are registered, valid, non-overlapping and only on Flick surfaces;
 *   - the DOM and code text are unchanged and no markup is inserted;
 *   - the highlights actually paint, matching GitHub's palette variables in
 *     light, dark and dark high-contrast themes;
 *   - Markdown `flick` fences, legacy diff DOM and the current React commit diff;
 *   - same-document SPA navigation and rescanning after DOM replacement;
 *   - non-Flick pages, `.fln`/`.flick` files, raw.githubusercontent.com and
 *     search pages stay untouched;
 *   - no console/page/extension-context errors and no extension-initiated
 *     network requests.
 * It also writes the Chrome Web Store screenshots (1280x800, DPR 1).
 *
 * Usage:
 *   CHROME_PATH=/path/to/chrome-for-testing/chrome \
 *     xvfb-run -a -s '-screen 0 1600x1000x24' node tests/live.mjs
 */
import { chromium } from 'playwright-core';
import pngjs from 'pngjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { PNG } = pngjs;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist/extension');
const SHOTS = path.join(ROOT, 'store/screenshots');
const REPORT = path.join(ROOT, 'dist/live-report.json');
const VIEW = { width: 1280, height: 800 };

const REPO = 'https://github.com/rogerok/flick-github-highlight';
const FIXTURE_COMMIT = 'c481fdcb07d58a7a309871b1fbc8dea1456bb4d3';
const URLS = {
  blob: `${REPO}/blob/main/examples/demo.fl`,
  markdown: REPO,
  prFiles: `${REPO}/pull/1/files`,
  commit: `${REPO}/commit/${FIXTURE_COMMIT}`,
  compare: `${REPO}/compare/main...fixture/fl-diff-demo`,
  raw: 'https://raw.githubusercontent.com/rogerok/flick-github-highlight/main/examples/demo.fl',
  fln: `${REPO}/blob/main/tests/fixtures/not-flick.fln`,
  flick: `${REPO}/blob/main/tests/fixtures/not-flick.flick`,
  search: 'https://github.com/search?q=flick-github-highlight&type=repositories',
};

const CHROME = (() => {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(ROOT, 'dist/tools/chrome-linux64/chrome'),
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    console.error('No Chrome found. Set CHROME_PATH to Chrome for Testing (see README).');
    process.exit(2);
  }
  return found;
})();

const results = [];
const metrics = {
  chrome: null,
  extensionId: null,
  urls: URLS,
  surfaces: {},
  themes: {},
  pixels: [],
  screenshots: [],
};

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function readLocal(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function readmeFence() {
  const readme = readLocal('README.md');
  const match = /```flick\r?\n([\s\S]*?)```/.exec(readme);
  if (!match) throw new Error('README.md has no ```flick fence');
  return match[1];
}

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

function parseColor(value) {
  const text = String(value || '').trim();
  let match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text);
  if (match) {
    let hex = match[1];
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  }
  match = /^rgba?\(([^)]+)\)$/.exec(text);
  if (match) {
    const parts = match[1].split(',').map((part) => parseFloat(part.trim()));
    return parts.slice(0, 3);
  }
  return null;
}

function countNear(png, rect, rgb, tolerance = 42) {
  const x0 = Math.max(0, Math.floor(rect.x) - 1);
  const y0 = Math.max(0, Math.floor(rect.y) - 1);
  const x1 = Math.min(png.width, Math.ceil(rect.x + rect.width) + 1);
  const y1 = Math.min(png.height, Math.ceil(rect.y + rect.height) + 1);
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (png.width * y + x) * 4;
      const dr = png.data[idx] - rgb[0];
      const dg = png.data[idx + 1] - rgb[1];
      const db = png.data[idx + 2] - rgb[2];
      if (dr * dr + dg * dg + db * db <= tolerance * tolerance) count += 1;
    }
  }
  return count;
}

function pngSize(buffer) {
  const png = PNG.sync.read(buffer);
  return { png, width: png.width, height: png.height };
}

async function highlightStats(page) {
  return page.evaluate(() => {
    const ours = {};
    let total = 0;
    let invalid = 0;
    let collapsed = 0;
    let nonText = 0;
    let foreign = 0;
    for (const [name, highlight] of CSS.highlights) {
      if (!name.startsWith('flick-gh-')) {
        foreign += highlight.size;
        continue;
      }
      ours[name] = highlight.size;
      for (const range of highlight) {
        total += 1;
        if (!range.startContainer.isConnected || !range.endContainer.isConnected) invalid += 1;
        if (range.collapsed) collapsed += 1;
        if (range.startContainer.nodeType !== 3 || range.endContainer.nodeType !== 3) nonText += 1;
      }
    }
    return { names: ours, nameCount: Object.keys(ours).length, total, invalid, collapsed, nonText, foreign };
  });
}

async function waitForHighlights(page, minTotal = 1, timeout = 15000) {
  const start = Date.now();
  let stats = await highlightStats(page);
  while (Date.now() - start < timeout) {
    if (stats.total >= minTotal && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0) return stats;
    await page.waitForTimeout(150);
    stats = await highlightStats(page);
  }
  return stats;
}

async function waitForNoHighlights(page, timeout = 8000) {
  const start = Date.now();
  let stats = await highlightStats(page);
  while (Date.now() - start < timeout) {
    if (stats.total === 0 && stats.nameCount === 0) return stats;
    await page.waitForTimeout(150);
    stats = await highlightStats(page);
  }
  return stats;
}

async function waitForStable(page, minTotal, timeout = 20000) {
  const started = Date.now();
  let first = await waitForHighlights(page, minTotal, timeout);
  while (Date.now() - started < timeout) {
    await page.waitForTimeout(450);
    const again = await highlightStats(page);
    if (again.total >= minTotal && again.invalid === 0 && again.collapsed === 0 && again.nonText === 0) {
      return { stats: again, first };
    }
    first = await waitForHighlights(page, minTotal, Math.max(1000, timeout - (Date.now() - started)));
  }
  return { stats: await highlightStats(page), first };
}

/** Scrolls down until Flick highlights show up (lazy-loaded diff chunks). */
async function scrollForHighlights(page, rounds = 16, minTotal = 1) {
  for (let i = 0; i < rounds; i += 1) {
    const stats = await highlightStats(page);
    if (stats.total >= minTotal) return stats;
    await page.evaluate(() => window.scrollBy(0, Math.round(window.innerHeight * 0.85)));
    await page.waitForTimeout(450);
  }
  return highlightStats(page);
}

/** Checks every range endpoint sits in the expected surface and nowhere else. */
async function surfaceCheck(page, mode) {
  return page.evaluate((surfaceMode) => {
    const labelOf = (region) => {
      const id = region.getAttribute('aria-labelledby');
      const heading = id ? document.getElementById(id) : null;
      return heading ? (heading.textContent || '').trim() : '';
    };
    const isFlLabel = (text) => /\.fl[\u200e\u200f]*$/.test(text);
    const inside = (node) => {
      const el = node.nodeType === 3 ? node.parentElement : node;
      if (!el) return false;
      if (surfaceMode === 'blob') return Boolean(el.closest('.react-file-line'));
      if (surfaceMode === 'markdown') {
        const pre = el.closest('pre');
        return Boolean(pre) && pre.getAttribute('lang') === 'flick';
      }
      if (surfaceMode === 'legacy') {
        const file = el.closest('.file.js-file');
        return Boolean(file) && file.getAttribute('data-file-type') === '.fl';
      }
      if (surfaceMode === 'new') {
        const region = el.closest('[role="region"][aria-labelledby]');
        return Boolean(region) && isFlLabel(labelOf(region));
      }
      const file = el.closest('.file.js-file');
      if (file) return file.getAttribute('data-file-type') === '.fl';
      const region = el.closest('[role="region"][aria-labelledby]');
      return Boolean(region) && isFlLabel(labelOf(region));
    };
    const counts = { total: 0, inside: 0, outside: 0, startInside: 0, endInside: 0 };
    for (const [name, highlight] of CSS.highlights) {
      if (!name.startsWith('flick-gh-')) continue;
      for (const range of highlight) {
        counts.total += 1;
        const s = inside(range.startContainer);
        const e = inside(range.endContainer);
        if (s) counts.startInside += 1;
        if (e) counts.endInside += 1;
        if (s && e) counts.inside += 1;
        else counts.outside += 1;
      }
    }
    return counts;
  }, mode);
}

async function overlapCheck(page) {
  return page.evaluate(() => {
    const perNode = new Map();
    let total = 0;
    let multiNode = 0;
    for (const [name, highlight] of CSS.highlights) {
      if (!name.startsWith('flick-gh-')) continue;
      for (const range of highlight) {
        total += 1;
        if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
          const list = perNode.get(range.startContainer) || [];
          list.push({ start: range.startOffset, end: range.endOffset, name });
          perNode.set(range.startContainer, list);
        } else {
          multiNode += 1;
        }
      }
    }
    let overlaps = 0;
    for (const list of perNode.values()) {
      list.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 1; i < list.length; i += 1) {
        if (list[i].start < list[i - 1].end) overlaps += 1;
      }
    }
    return { total, multiNode, overlaps };
  });
}

async function scrollToToken(page, highlightName, needle, exact = true) {
  return page.evaluate(
    ({ highlightName: name, needle: text, exact: exactMatch }) => {
      const highlight = CSS.highlights.get(name);
      if (!highlight) return { error: `no highlight ${name}` };
      for (const range of highlight) {
        const value = range.toString();
        const matches = exactMatch ? value === text : value.includes(text);
        if (!matches) continue;
        const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        const rect = element.getBoundingClientRect();
        window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - (window.innerHeight - rect.height) / 2), behavior: 'instant' });
        return { ok: true, value };
      }
      return { error: `token not found in ${name}: ${text}` };
    },
    { highlightName, needle, exact },
  );
}

async function tokenRect(page, highlightName, needle, exact = true) {
  return page.evaluate(
    ({ highlightName: name, needle: text, exact: exactMatch }) => {
      const highlight = CSS.highlights.get(name);
      if (!highlight) return { error: `no highlight ${name}` };
      for (const range of highlight) {
        const value = range.toString();
        const matches = exactMatch ? value === text : value.includes(text);
        if (!matches) continue;
        const rect = range.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, value };
      }
      return { error: `token not found in ${name}: ${text}` };
    },
    { highlightName, needle, exact },
  );
}

async function cssVar(page, name) {
  return page.evaluate((variable) => getComputedStyle(document.body).getPropertyValue(variable).trim(), name);
}

async function verifyPainted(page, label, highlightName, needle, variable, { exact = true, minPixels = 6 } = {}) {
  const found = await scrollToToken(page, highlightName, needle, exact);
  if (found.error) {
    check(`${label}: locate ${highlightName}[${needle}]`, false, found.error);
    return 0;
  }
  await page.waitForTimeout(300);
  const rect = await tokenRect(page, highlightName, needle, exact);
  if (rect.error) {
    check(`${label}: rect ${highlightName}[${needle}]`, false, rect.error);
    return 0;
  }
  const colorText = await cssVar(page, variable);
  const rgb = parseColor(colorText);
  if (!rgb) {
    check(`${label}: parse ${variable}`, false, colorText);
    return 0;
  }
  const shot = await page.screenshot({ type: 'png' });
  const { png } = pngSize(shot);
  const pixels = countNear(png, rect, rgb);
  const visible = rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= VIEW.width && rect.y + rect.height <= VIEW.height;
  const ok = visible && pixels >= minPixels;
  check(`${label}: paint ${highlightName}[${needle}] matches ${variable}=${colorText}`, ok, `pixels=${pixels}, rect=${JSON.stringify(rect)}, visible=${visible}`);
  metrics.pixels.push({ label, highlight: highlightName, token: needle, variable, color: colorText, pixels, visible });
  return pixels;
}

async function saveScreenshot(page, fileName) {
  await page.waitForTimeout(350);
  const buffer = await page.screenshot({ type: 'png' });
  const { width, height, png } = pngSize(buffer);
  fs.writeFileSync(path.join(SHOTS, fileName), buffer);
  metrics.screenshots.push({ file: `store/screenshots/${fileName}`, width, height, bytes: buffer.length, sampled: Array.from({ length: 4 }, (_, i) => Array.from(png.data.slice(i * 4, i * 4 + 3))) });
  check(`screenshot ${fileName} is 1280x800`, width === VIEW.width && height === VIEW.height, `${width}x${height}`);
}

async function setTheme(page, mode, theme) {
  await page.evaluate(
    ({ mode: colorMode, theme: themeName }) => {
      const html = document.documentElement;
      html.setAttribute('data-color-mode', colorMode);
      if (colorMode === 'dark') html.setAttribute('data-dark-theme', themeName);
      else html.setAttribute('data-light-theme', themeName);
    },
    { mode, theme },
  );
  await page.waitForTimeout(450);
}

async function resetScroll(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function main() {
  if (!fs.existsSync(path.join(EXT, 'manifest.json'))) {
    console.error('dist/extension/manifest.json is missing: run python3 scripts/package.py first.');
    process.exit(2);
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'flick-live-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: VIEW,
    deviceScaleFactor: 1,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=1280,800',
    ],
  });

  try {
    // --- Extension identity and load health (chrome://extensions) ---
    const extensionPage = await context.newPage();
    await extensionPage.goto('chrome://extensions', { waitUntil: 'domcontentloaded' });
    const readExtensionItems = () =>
      extensionPage.evaluate(() => {
        const manager = document.querySelector('extensions-manager');
        const items = manager?.shadowRoot?.querySelector('extensions-item-list')?.shadowRoot?.querySelectorAll('extensions-item') || [];
        return [...items].map((item) => {
          const shadow = item.shadowRoot;
          const errorButton = shadow?.querySelector('#errors');
          const errorCount = shadow?.querySelector('#error-count');
          return {
            id: item.id,
            name: shadow?.querySelector('#name')?.textContent?.trim() || '',
            version: shadow?.querySelector('#version')?.textContent?.trim() || '',
            errors: (errorButton?.textContent || errorCount?.textContent || '').trim(),
          };
        });
      });
    let extensionInfo = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await extensionPage.waitForTimeout(300);
      extensionInfo = await readExtensionItems();
      if (extensionInfo.some((item) => item.name === 'Flick Syntax for GitHub')) break;
    }
    const extension = extensionInfo.find((item) => item.name === 'Flick Syntax for GitHub');
    check('chrome://extensions lists Flick Syntax for GitHub', Boolean(extension), JSON.stringify(extensionInfo));
    check('extension version is 0.1.0', extension?.version === '0.1.0', extension?.version || 'missing');
    check('extension loaded without errors', extension?.errors === '', extension?.errors || 'none');
    const extId = extension?.id || '';
    metrics.extensionId = extId;
    await extensionPage.close();

    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    const activeContexts = new Map();
    const extensionContextIds = new Set();
    const extensionErrors = [];
    const pageErrors = [];
    const consoleErrors = [];
    const pageRequests = [];
    const extensionInitiatedRequests = [];

    cdp.on('Runtime.executionContextCreated', ({ context: info }) => {
      activeContexts.set(info.id, info);
      if (info.name === 'Flick Syntax for GitHub' || (info.origin || '').startsWith('chrome-extension://')) {
        extensionContextIds.add(info.id);
      }
    });
    cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => {
      activeContexts.delete(executionContextId);
      extensionContextIds.delete(executionContextId);
    });
    cdp.on('Runtime.executionContextsCleared', () => {
      activeContexts.clear();
      extensionContextIds.clear();
    });
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      const description = exceptionDetails.exception?.description || exceptionDetails.text || 'exception';
      if (extensionContextIds.has(exceptionDetails.executionContextId)) extensionErrors.push(`EXCEPTION ${description}`);
      else pageErrors.push(`EXCEPTION ${description.slice(0, 300)}`);
    });
    cdp.on('Runtime.consoleAPICalled', ({ type, args, executionContextId }) => {
      if (type !== 'error') return;
      const text = args.map((arg) => arg.value ?? arg.description ?? '').join(' ').slice(0, 400);
      if (extensionContextIds.has(executionContextId)) extensionErrors.push(`CONSOLE ${text}`);
      else consoleErrors.push(text);
    });
    cdp.on('Network.requestWillBeSent', ({ request, initiator }) => {
      const frames = initiator?.stack?.callFrames || [];
      const stackUrls = frames.map((frame) => frame.url || '');
      const origin = initiator?.url || '';
      if (
        (extId && (origin.includes(extId) || stackUrls.some((url) => url.includes(extId)))) ||
        request.url.startsWith('chrome-extension://')
      ) {
        extensionInitiatedRequests.push({ url: request.url, type: initiator?.type || '', stack: stackUrls.slice(0, 2) });
      }
    });
    page.on('request', (request) => {
      if (request.url().startsWith('chrome-extension://')) pageRequests.push(request.url());
    });
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 400));
    });
    page.on('pageerror', (error) => pageErrors.push(`PAGEERROR ${error.message.slice(0, 300)}`));
    const failedResponses = [];
    cdp.on('Network.responseReceived', ({ response }) => {
      if (response.status >= 400) failedResponses.push({ url: response.url, status: response.status });
    });

    const waitForUrl = async (pattern, timeout = 20000) => {
      await page.waitForFunction((source) => new RegExp(source).test(location.href), pattern, { timeout });
    };

    // --- Blob page ---
    await page.goto(URLS.blob, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector('.react-file-line', { timeout: 30000 });
    let stats = (await waitForStable(page, 100)).stats;
    check('blob: highlights registered', stats.total >= 100 && stats.nameCount >= 8 && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0, JSON.stringify(stats));
    check('blob: no foreign CSS highlights', stats.foreign === 0, String(stats.foreign));
    metrics.surfaces.blob = stats;

    const blob = await page.evaluate(() => ({
      lineCount: document.querySelectorAll('.react-file-line').length,
      lines: Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.textContent),
      elementChildren: Array.from(document.querySelectorAll('.react-file-line')).flatMap((line) => Array.from(line.querySelectorAll('*')).map((child) => child.tagName)).filter((tag) => tag !== 'BR').length,
      textContent: Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.textContent).join('\n'),
      pre: document.querySelectorAll('pre[lang="flick"]').length,
    }));
    const expectedDemo = readLocal('examples/demo.fl');
    const blobCodeLines = blob.lines.map((line) => line.replace(/\s+$/, '')).filter((line) => line.trim() !== '');
    const expectedCodeLines = expectedDemo.replace(/\r\n/g, '\n').split('\n').map((line) => line.replace(/\s+$/, '')).filter((line) => line.trim() !== '');
    check('blob: code lines equal examples/demo.fl (DOM text untouched)', blobCodeLines.join('\n') === expectedCodeLines.join('\n'), `lines=${blob.lineCount}, chars=${blob.textContent.length}`);
    check('blob: no elements inserted inside code lines', blob.elementChildren === 0, `unexpected elements=${blob.elementChildren}`);
    let surfaces = await surfaceCheck(page, 'blob');
    check('blob: every highlight range is inside a .fl code line', surfaces.outside === 0 && surfaces.total === stats.total, JSON.stringify(surfaces));
    let overlaps = await overlapCheck(page);
    check('blob: highlight ranges do not overlap', overlaps.overlaps === 0, JSON.stringify(overlaps));

    // Paint checks in light theme, then the light store screenshot.
    await verifyPainted(page, 'blob light', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');
    await verifyPainted(page, 'blob light', 'flick-gh-string', '"empty"', '--color-prettylights-syntax-string');
    await verifyPainted(page, 'blob light', 'flick-gh-type', 'Shape', '--color-prettylights-syntax-entity');
    await verifyPainted(page, 'blob light', 'flick-gh-comment', 'short tour', '--color-prettylights-syntax-comment', { exact: false });
    await verifyPainted(page, 'blob light', 'flick-gh-constant', '3.14159', '--color-prettylights-syntax-constant');
    await resetScroll(page);
    await saveScreenshot(page, 'blob-light.png');

    const initialTheme = await page.evaluate(() => ({
      mode: document.documentElement.getAttribute('data-color-mode'),
      light: document.documentElement.getAttribute('data-light-theme'),
      dark: document.documentElement.getAttribute('data-dark-theme'),
    }));
    metrics.themes.initial = initialTheme;

    // --- Dark theme and dark high-contrast theme ---
    await setTheme(page, 'dark', 'dark');
    let themeStats = await waitForHighlights(page, 100, 5000);
    const darkVars = {
      background: await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      keyword: await cssVar(page, '--color-prettylights-syntax-keyword'),
      string: await cssVar(page, '--color-prettylights-syntax-string'),
    };
    metrics.themes.dark = darkVars;
    check('dark: highlights stay valid after switching theme', themeStats.total >= 100 && themeStats.invalid === 0 && themeStats.collapsed === 0, JSON.stringify(themeStats));
    check('dark: GitHub palette switched', darkVars.keyword !== '#cf222e' && darkVars.keyword !== '', darkVars.keyword);
    await verifyPainted(page, 'blob dark', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');
    await verifyPainted(page, 'blob dark', 'flick-gh-string', '"empty"', '--color-prettylights-syntax-string');
    await resetScroll(page);
    await saveScreenshot(page, 'blob-dark.png');

    await setTheme(page, 'dark', 'dark_high_contrast');
    const highContrastVars = {
      background: await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      keyword: await cssVar(page, '--color-prettylights-syntax-keyword'),
      string: await cssVar(page, '--color-prettylights-syntax-string'),
    };
    metrics.themes.darkHighContrast = highContrastVars;
    check('high contrast: theme applied (background differs from dark)', highContrastVars.background !== darkVars.background, `${highContrastVars.background} vs ${darkVars.background}`);
    check('high contrast: palette variables present', highContrastVars.keyword !== '' && highContrastVars.string !== '', JSON.stringify(highContrastVars));
    await verifyPainted(page, 'blob high contrast', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');
    await verifyPainted(page, 'blob high contrast', 'flick-gh-string', '"empty"', '--color-prettylights-syntax-string');
    await setTheme(page, 'light', 'light');
    await page.waitForTimeout(350);
    await verifyPainted(page, 'blob light again', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');

    // --- SPA navigation: same document, away and back ---
    await page.evaluate(() => {
      window.__flickSpaMarker = 'keep';
    });
    const issuesLink = page.locator('a[href="/rogerok/flick-github-highlight/issues"]').first();
    check('SPA: Issues link present', (await issuesLink.count()) > 0);
    await issuesLink.click();
    await waitForUrl('/rogerok/flick-github-highlight/issues');
    const cleared = await waitForNoHighlights(page, 8000);
    const markerOnIssues = await page.evaluate(() => window.__flickSpaMarker);
    check('SPA: navigation to Issues is same-document', markerOnIssues === 'keep', String(markerOnIssues));
    check('SPA: highlights are cleared on a non-Flick page', cleared.total === 0 && cleared.nameCount === 0, JSON.stringify(cleared));
    await page.waitForTimeout(1500);
    await page.goBack();
    await waitForUrl('/blob/main/examples/demo\\.fl');
    await page.waitForSelector('.react-file-line', { timeout: 20000 });
    const restored = await waitForStable(page, 100);
    const markerAfterBack = await page.evaluate(() => window.__flickSpaMarker);
    check('SPA: back navigation is same-document', markerAfterBack === 'keep', String(markerAfterBack));
    check('SPA: highlights restored after returning to the .fl blob', restored.stats.total >= 100 && restored.stats.invalid === 0 && restored.stats.collapsed === 0 && restored.stats.nonText === 0, JSON.stringify(restored.stats));
    surfaces = await surfaceCheck(page, 'blob');
    check('SPA: restored ranges belong to the current blob lines', surfaces.outside === 0 && surfaces.total === restored.stats.total, JSON.stringify(surfaces));

    // --- Rescan after React-style node replacement and unrelated mutations ---
    const beforeSignature = await page.evaluate(() => Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.outerHTML).join('\n'));
    const beforeTotal = restored.stats.total;
    await page.evaluate(() => {
      const first = document.querySelector('.react-file-line');
      const wrapper = first?.parentElement;
      if (wrapper) wrapper.replaceWith(wrapper.cloneNode(true));
    });
    await page.waitForTimeout(900);
    const afterReplace = (await waitForStable(page, 100, 8000)).stats;
    const afterSignature = await page.evaluate(() => Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.outerHTML).join('\n'));
    check('rescan: highlights are rebuilt after code nodes are replaced', afterReplace.total === beforeTotal && afterReplace.invalid === 0 && afterReplace.collapsed === 0 && afterReplace.nonText === 0, `${afterReplace.total} vs ${beforeTotal}`);
    check('rescan: replacing the lines with an identical clone leaves DOM text/markup identical', beforeSignature === afterSignature, `before=${beforeSignature.length}, after=${afterSignature.length}`);
    await verifyPainted(page, 'rescan light', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');

    await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.id = 'flick-rescan-probe';
      probe.style.display = 'none';
      document.body.appendChild(probe);
    });
    await page.waitForTimeout(650);
    const afterProbe = (await waitForStable(page, beforeTotal, 8000)).stats;
    check('rescan: unrelated DOM mutation keeps highlights valid and unduplicated', afterProbe.total === beforeTotal && afterProbe.invalid === 0 && afterProbe.collapsed === 0 && afterProbe.nonText === 0, JSON.stringify(afterProbe));
    await page.evaluate(() => document.getElementById('flick-rescan-probe')?.remove());
    await page.waitForTimeout(500);
    const afterProbeRemoved = (await waitForStable(page, beforeTotal, 8000)).stats;
    check('rescan: removing the probe keeps highlights valid', afterProbeRemoved.total === beforeTotal && afterProbeRemoved.invalid === 0, JSON.stringify(afterProbeRemoved));

    // --- Markdown fenced block on the README ---
    await page.goto(URLS.markdown, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector('pre[lang="flick"]', { timeout: 30000 });
    stats = (await waitForStable(page, 20)).stats;
    check('markdown: pre[lang=flick] is highlighted', stats.total >= 20 && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0, JSON.stringify(stats));
    metrics.surfaces.markdown = stats;
    const markdown = await page.evaluate(() => {
      const pres = Array.from(document.querySelectorAll('pre[lang="flick"]'));
      const first = pres[0];
      return {
        preCount: pres.length,
        text: first?.textContent || '',
        insideElements: Array.from(first?.querySelectorAll('*') || []).map((el) => el.tagName),
        spans: first?.querySelectorAll('span').length || 0,
        nonFlickPreWithHighlight: (() => {
          let count = 0;
          for (const [, highlight] of CSS.highlights) {
            for (const range of highlight) {
              const pre = range.startContainer.parentElement?.closest('pre');
              if (pre && pre.getAttribute('lang') !== 'flick') count += 1;
            }
          }
          return count;
        })(),
      };
    });
    check('markdown: README flick fence text is unchanged', normalizeText(markdown.text) === normalizeText(readmeFence()), `preCount=${markdown.preCount}, chars=${markdown.text.length}`);
    check('markdown: no spans or markup were inserted inside the fence', markdown.spans === 0 && markdown.insideElements.every((tag) => tag === 'CODE' || tag === 'BR'), JSON.stringify(markdown.insideElements));
    check('markdown: fenced blocks not tagged flick are untouched', markdown.nonFlickPreWithHighlight === 0, String(markdown.nonFlickPreWithHighlight));
    surfaces = await surfaceCheck(page, 'markdown');
    check('markdown: every range is inside pre[lang=flick]', surfaces.outside === 0 && surfaces.total === stats.total, JSON.stringify(surfaces));
    overlaps = await overlapCheck(page);
    check('markdown: highlight ranges do not overlap', overlaps.overlaps === 0, JSON.stringify(overlaps));
    await verifyPainted(page, 'markdown light', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');
    await verifyPainted(page, 'markdown light', 'flick-gh-string', '"Flick"', '--color-prettylights-syntax-string');
    await page.evaluate(() => {
      const pre = document.querySelector('pre[lang="flick"]');
      if (!pre) return;
      const rect = pre.getBoundingClientRect();
      window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - 230), behavior: 'instant' });
    });
    await page.waitForTimeout(400);
    await saveScreenshot(page, 'markdown-light.png');

    // --- Fixture pull request files (legacy diff DOM), with a non-.fl file also present ---
    await page.goto(URLS.prFiles, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(2500);
    let prMode = await page.evaluate(() => ({
      legacyFl: document.querySelectorAll('.file.js-file[data-file-type=".fl"]').length,
      legacyFiles: document.querySelectorAll('.file.js-file').length,
      regions: document.querySelectorAll('[role="region"][aria-labelledby]').length,
      diffInner: document.querySelectorAll('.diff-text-inner').length,
    }));
    if (!prMode.legacyFl && !prMode.diffInner) {
      await scrollForHighlights(page, 10, 10);
      prMode = await page.evaluate(() => ({
        legacyFl: document.querySelectorAll('.file.js-file[data-file-type=".fl"]').length,
        legacyFiles: document.querySelectorAll('.file.js-file').length,
        regions: document.querySelectorAll('[role="region"][aria-labelledby]').length,
        diffInner: document.querySelectorAll('.diff-text-inner').length,
      }));
    }
    const pr = await waitForStable(page, 10);
    check('PR files: .fl diff is highlighted', pr.stats.total >= 10 && pr.stats.invalid === 0 && pr.stats.collapsed === 0 && pr.stats.nonText === 0 && (prMode.legacyFl > 0 || prMode.diffInner > 0), `${JSON.stringify(pr.stats)} mode=${JSON.stringify(prMode)}`);
    metrics.surfaces.pr = { stats: pr.stats, dom: prMode };
    surfaces = await surfaceCheck(page, 'diff');
    check('PR files: every range is inside a .fl file diff', surfaces.outside === 0 && surfaces.total === pr.stats.total, JSON.stringify(surfaces));
    overlaps = await overlapCheck(page);
    check('PR files: highlight ranges do not overlap', overlaps.overlaps === 0, JSON.stringify(overlaps));
    const prDom = await page.evaluate(() => {
      const flFiles = Array.from(document.querySelectorAll('.file.js-file[data-file-type=".fl"]'));
      const otherFiles = Array.from(document.querySelectorAll('.file.js-file')).filter((file) => file.getAttribute('data-file-type') !== '.fl');
      const hunkRanges = (() => {
        let count = 0;
        for (const [name, highlight] of CSS.highlights) {
          if (!name.startsWith('flick-gh-')) continue;
          for (const range of highlight) {
            const el = range.startContainer.parentElement;
            if (el?.closest('.blob-code-hunk') || el?.closest('.diff-text-inner.color-fg-muted')) count += 1;
          }
        }
        return count;
      })();
      const otherFileRanges = (() => {
        let count = 0;
        for (const [name, highlight] of CSS.highlights) {
          if (!name.startsWith('flick-gh-')) continue;
          for (const range of highlight) {
            const el = range.startContainer.parentElement;
            const file = el?.closest('.file.js-file');
            if (file && !flFiles.includes(file)) count += 1;
            const region = el?.closest('[role="region"][aria-labelledby]');
            if (region && !/\.fl[\u200e\u200f]*$/.test((document.getElementById(region.getAttribute('aria-labelledby'))?.textContent || '').trim())) count += 1;
          }
        }
        return count;
      })();
      const cells = flFiles.flatMap((file) => Array.from(file.querySelectorAll('td.blob-code.js-file-line')));
      const cellMarkup = cells.map((cell) => cell.querySelector('span.blob-code-inner')?.children.length || 0);
      const nonBrChildren = flFiles.flatMap((file) => Array.from(file.querySelectorAll('td.blob-code.js-file-line span.blob-code-inner > *')).map((el) => el.tagName)).filter((tag) => tag !== 'BR').length;
      return {
        flFiles: flFiles.length,
        otherFiles: otherFiles.length,
        cells: cells.length,
        cellText: cells.map((cell) => cell.textContent).join('\n'),
        hunkRanges,
        otherFileRanges,
        nonBrChildren,
        maxInnerChildren: Math.max(0, ...cellMarkup),
      };
    });
    check('PR files: non-.fl file diffs are not highlighted', prDom.otherFiles > 0 && prDom.otherFileRanges === 0, `otherFiles=${prDom.otherFiles}, ranges=${prDom.otherFileRanges}`);
    check('PR files: hunk headers are not highlighted', prDom.hunkRanges === 0, String(prDom.hunkRanges));
    check('PR files: diff text contains the fixture change and no markup was inserted', prDom.cells > 0 && prDom.cellText.includes('greeting : String') && prDom.cellText.includes('Hello from the diff fixture') && prDom.nonBrChildren === 0, `cells=${prDom.cells}, nonBr=${prDom.nonBrChildren}, maxInner=${prDom.maxInnerChildren}`);
    await verifyPainted(page, 'PR diff light', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', { exact: false });
    await page.evaluate(() => {
      const file = document.querySelector('.file.js-file[data-file-type=".fl"]');
      const region = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).find((candidate) => /\.fl[\u200e\u200f]*$/.test((document.getElementById(candidate.getAttribute('aria-labelledby'))?.textContent || '').trim()));
      const target = file || region;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - 95), behavior: 'instant' });
    });
    await page.waitForTimeout(450);
    await saveScreenshot(page, 'diff-pr-light.png');

    // --- Fixture commit (current React diff DOM) ---
    await page.goto(URLS.commit, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(2500);
    let commitStats = await highlightStats(page);
    if (commitStats.total < 10) {
      await scrollForHighlights(page, 12, 10);
      await page.waitForTimeout(700);
    }
    const commit = await waitForStable(page, 10);
    const commitMode = await page.evaluate(() => ({
      legacyFl: document.querySelectorAll('.file.js-file[data-file-type=".fl"]').length,
      regions: document.querySelectorAll('[role="region"][aria-labelledby]').length,
      diffInner: document.querySelectorAll('.diff-text-inner').length,
      labels: Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).map((r) => (document.getElementById(r.getAttribute('aria-labelledby'))?.textContent || '').trim()).filter(Boolean).slice(0, 12),
    }));
    check('commit: .fl diff is highlighted', commit.stats.total >= 10 && commit.stats.invalid === 0 && commit.stats.collapsed === 0 && commit.stats.nonText === 0, `${JSON.stringify(commit.stats)} mode=${JSON.stringify(commitMode)}`);
    metrics.surfaces.commit = { stats: commit.stats, dom: commitMode };
    surfaces = await surfaceCheck(page, 'diff');
    check('commit: every range is inside a .fl file diff', surfaces.outside === 0 && surfaces.total === commit.stats.total, JSON.stringify(surfaces));
    overlaps = await overlapCheck(page);
    check('commit: highlight ranges do not overlap', overlaps.overlaps === 0, JSON.stringify(overlaps));
    const commitDom = await page.evaluate(() => {
      const flRanges = (() => {
        let count = 0;
        for (const [name, highlight] of CSS.highlights) {
          if (!name.startsWith('flick-gh-')) continue;
          count += highlight.size;
        }
        return count;
      })();
      const innerLines = Array.from(document.querySelectorAll('.diff-text-inner')).map((line) => ({ text: line.textContent || '', children: line.children.length, cls: String(line.className) }));
      const flRegionText = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]'))
        .filter((region) => /\.fl[\u200e\u200f]*$/.test((document.getElementById(region.getAttribute('aria-labelledby'))?.textContent || '').trim()))
        .map((region) => region.textContent || '')
        .join('\n');
      const legacyFl = Array.from(document.querySelectorAll('.file.js-file[data-file-type=".fl"]'));
      const legacyText = legacyFl.map((file) => file.textContent || '').join('\n');
      return {
        flRanges,
        innerLines: innerLines.slice(0, 30),
        flRegionHasFixture: /Hello from the diff fixture/.test(flRegionText) || /Hello from the diff fixture/.test(legacyText),
        markupInsidePlainLines: innerLines.filter((line) => line.cls.includes('diff-text-inner') && line.children > 0 && !line.cls.includes('color-fg-muted')).length,
      };
    });
    check('commit: diff text contains the .fl fixture change', commitDom.flRegionHasFixture, `ranges=${commitDom.flRanges}`);
    await verifyPainted(page, 'commit light', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', { exact: false });
    await setTheme(page, 'dark', 'dark');
    await page.waitForTimeout(300);
    await verifyPainted(page, 'commit dark', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', { exact: false });
    await page.evaluate(() => {
      const region = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).find((candidate) => /\.fl[\u200e\u200f]*$/.test((document.getElementById(candidate.getAttribute('aria-labelledby'))?.textContent || '').trim()));
      const file = document.querySelector('.file.js-file[data-file-type=".fl"]');
      const target = region || file;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - 95), behavior: 'instant' });
    });
    await page.waitForTimeout(450);
    await saveScreenshot(page, 'diff-commit-dark.png');

    // --- Fixture compare page ---
    await page.goto(URLS.compare, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(2500);
    let compareStats = await highlightStats(page);
    if (compareStats.total < 10) {
      await scrollForHighlights(page, 12, 10);
      await page.waitForTimeout(700);
    }
    const compare = await waitForStable(page, 10);
    check('compare: .fl diff is highlighted', compare.stats.total >= 10 && compare.stats.invalid === 0 && compare.stats.collapsed === 0 && compare.stats.nonText === 0, JSON.stringify(compare.stats));
    metrics.surfaces.compare = compare.stats;
    surfaces = await surfaceCheck(page, 'diff');
    check('compare: every range is inside a .fl file diff', surfaces.outside === 0 && surfaces.total === compare.stats.total, JSON.stringify(surfaces));
    const compareDom = await page.evaluate(() => {
      const flFiles = Array.from(document.querySelectorAll('.file.js-file[data-file-type=".fl"]'));
      const cells = flFiles.flatMap((file) => Array.from(file.querySelectorAll('td.blob-code.js-file-line')));
      const otherRanges = (() => {
        let count = 0;
        for (const [name, highlight] of CSS.highlights) {
          if (!name.startsWith('flick-gh-')) continue;
          for (const range of highlight) {
            const el = range.startContainer.parentElement;
            const file = el?.closest('.file.js-file');
            if (file && file.getAttribute('data-file-type') !== '.fl') count += 1;
          }
        }
        return count;
      })();
      return { cells: cells.length, text: cells.map((cell) => cell.textContent).join('\n'), otherRanges };
    });
    check('compare: non-.fl file diffs are not highlighted', compareDom.otherRanges === 0, String(compareDom.otherRanges));
    check('compare: diff text contains the .fl fixture change', compareDom.cells > 0 && compareDom.text.includes('Hello from the diff fixture'), `cells=${compareDom.cells}`);
    await verifyPainted(page, 'compare light', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', { exact: false });

    // --- Exclusions: .fln, .flick, raw.githubusercontent.com, search ---
    for (const [label, url, expectedText] of [
      ['.fln blob', URLS.fln, '.fln fixture'],
      ['.flick blob', URLS.flick, '.flick fixture'],
    ]) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForSelector('.react-file-line', { timeout: 30000 });
      await page.waitForTimeout(1600);
      const excluded = await page.evaluate(() => ({
        total: (() => {
          let count = 0;
          for (const [name, highlight] of CSS.highlights) if (name.startsWith('flick-gh-')) count += highlight.size;
          return count;
        })(),
        text: Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.textContent).join('\n'),
        path: location.pathname,
      }));
      check(`${label}: not highlighted`, excluded.total === 0 && (excluded.path.includes('.fln') || excluded.path.includes('.flick')), `ranges=${excluded.total}, path=${excluded.path}`);
      check(`${label}: GitHub still shows the plain Flick code`, excluded.text.includes(expectedText), excluded.text.slice(0, 80));
    }

    // raw.githubusercontent.com: no content script context at all.
    await page.goto(URLS.raw, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(1000);
    const rawContext = [...activeContexts.values()].some((info) => info.name === 'Flick Syntax for GitHub');
    const rawTotal = await page.evaluate(() => (window.CSS && CSS.highlights ? CSS.highlights.size : 0)).catch(() => 0);
    check('raw.githubusercontent.com: extension is not injected', !rawContext, `contexts=${activeContexts.size}`);
    check('raw.githubusercontent.com: no highlights', rawTotal === 0, String(rawTotal));

    // GitHub search page.
    await page.goto(URLS.search, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(1800);
    const searchStats = await waitForNoHighlights(page, 5000);
    const searchContext = [...activeContexts.values()].some((info) => info.name === 'Flick Syntax for GitHub');
    check('search page: extension context exists but adds no highlights', searchContext && searchStats.total === 0 && searchStats.nameCount === 0, `context=${searchContext}, stats=${JSON.stringify(searchStats)}`);

    // --- Errors, network and cleanup ---
    const resourceConsoleErrors = consoleErrors.filter((text) => /^Failed to load resource/.test(text));
    const scriptConsoleErrors = consoleErrors.filter((text) => !/^Failed to load resource/.test(text));
    const nonBaselineFailedResponses = failedResponses.filter((failure) => !/(^|\.)collector\.github\.com\//.test(failure.url) && !/\/github\/collect/.test(failure.url));
    check('no extension-context errors or console errors', extensionErrors.length === 0, extensionErrors.slice(0, 4).join(' | '));
    check('no page exceptions or script console errors', pageErrors.length === 0 && scriptConsoleErrors.length === 0, [...pageErrors, ...scriptConsoleErrors].slice(0, 4).join(' | '));
    check('only GitHub baseline resource errors (e.g. its analytics beacon)', nonBaselineFailedResponses.length === 0, JSON.stringify({ failedResponses: failedResponses.slice(0, 4), resourceConsoleErrors: resourceConsoleErrors.slice(0, 2) }));
    metrics.baselineResourceErrors = { failedResponses, resourceConsoleErrors };
    check('no chrome-extension:// requests are made by the pages', pageRequests.length === 0, pageRequests.slice(0, 3).join(' | '));
    check('no network request is initiated by the extension script', extensionInitiatedRequests.length === 0, JSON.stringify(extensionInitiatedRequests.slice(0, 3)));

    const failed = results.filter((result) => !result.ok);
    metrics.chrome = await page.evaluate(() => navigator.userAgent).catch(() => '');
    const report = {
      generatedAt: new Date().toISOString(),
      chrome: metrics.chrome,
      extensionId: metrics.extensionId,
      urls: metrics.urls,
      surfaces: metrics.surfaces,
      themes: metrics.themes,
      pixels: metrics.pixels,
      screenshots: metrics.screenshots,
      baselineResourceErrors: metrics.baselineResourceErrors,
      checks: results,
      passed: results.length - failed.length,
      failed: failed.length,
    };
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log(`\n${results.length - failed.length}/${results.length} checks passed; report: ${path.relative(ROOT, REPORT)}`);
    if (failed.length > 0) {
      console.log('FAILED CHECKS:');
      for (const failure of failed) console.log(` - ${failure.name}${failure.detail ? ` — ${failure.detail}` : ''}`);
      process.exitCode = 1;
    }
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
