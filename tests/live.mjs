#!/usr/bin/env node
/**
 * Real-Chrome end-to-end verification for Flick Syntax for GitHub.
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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { PNG } = pngjs;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : path.join(ROOT, 'dist/extension');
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
  idempotency: null,
  selection: null,
  benchmark: null,
  diffRegression: null,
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
      const raw = region.getAttribute('aria-labelledby') || '';
      return raw
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => (document.getElementById(id)?.textContent || '').trim())
        .filter(Boolean)
        .join(' ');
    };
    const isFlLabel = (text) => /\.fl[\u200e\u200f]*$/.test(text);
    const isLegacyFl = (file) => {
      if (!file) return false;
      const fileType = file.getAttribute('data-file-type');
      if (fileType !== null) return fileType === '.fl';
      return (file.getAttribute('data-tagsearch-path') || '').endsWith('.fl');
    };
    const inside = (node) => {
      const el = node.nodeType === 3 ? node.parentElement : node;
      if (!el) return false;
      if (surfaceMode === 'blob') return Boolean(el.closest('.react-file-line'));
      if (surfaceMode === 'markdown') {
        const pre = el.closest('pre');
        return Boolean(pre) && pre.getAttribute('lang') === 'flick';
      }
      if (surfaceMode === 'legacy') {
        return isLegacyFl(el.closest('.file.js-file'));
      }
      if (surfaceMode === 'new') {
        const region = el.closest('[role="region"][aria-labelledby]');
        return Boolean(region) && isFlLabel(labelOf(region));
      }
      const file = el.closest('.file.js-file');
      if (file) return isLegacyFl(file);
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
      if (list.length < 2) continue;
      list.sort((a, b) => a.start - b.start || a.end - b.end);
      let maxEnd = list[0].end;
      for (let i = 1; i < list.length; i += 1) {
        if (list[i].start < maxEnd) overlaps += 1;
        if (list[i].end > maxEnd) maxEnd = list[i].end;
      }
    }
    return { total, multiNode, overlaps };
  });
}

async function scrollToToken(page, highlightName, needle, exact = true, scope = null) {
  return page.evaluate(
    ({ highlightName: name, needle: text, exact: exactMatch, scopeSelector }) => {
      const highlight = CSS.highlights.get(name);
      if (!highlight) return { error: `no highlight ${name}` };
      for (const range of highlight) {
        const value = range.toString();
        const matches = exactMatch ? value === text : value.includes(text);
        if (!matches) continue;
        const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        if (scopeSelector && !element?.closest(scopeSelector)) continue;
        const rect = element.getBoundingClientRect();
        window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - (window.innerHeight - rect.height) / 2), behavior: 'instant' });
        return { ok: true, value };
      }
      return { error: `token not found in ${name}: ${text}` };
    },
    { highlightName, needle, exact, scopeSelector: scope },
  );
}

async function tokenRect(page, highlightName, needle, exact = true, scope = null) {
  return page.evaluate(
    ({ highlightName: name, needle: text, exact: exactMatch, scopeSelector }) => {
      const highlight = CSS.highlights.get(name);
      if (!highlight) return { error: `no highlight ${name}` };
      for (const range of highlight) {
        const value = range.toString();
        const matches = exactMatch ? value === text : value.includes(text);
        if (!matches) continue;
        const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        if (scopeSelector && !element?.closest(scopeSelector)) continue;
        const rect = range.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, value };
      }
      return { error: `token not found in ${name}: ${text}` };
    },
    { highlightName, needle, exact, scopeSelector: scope },
  );
}

async function cssVar(page, name) {
  return page.evaluate((variable) => getComputedStyle(document.body).getPropertyValue(variable).trim(), name);
}

async function verifyPainted(page, label, highlightName, needle, variable, { exact = true, minPixels = 6, scope = null } = {}) {
  const found = await scrollToToken(page, highlightName, needle, exact, scope);
  if (found.error) {
    check(`${label}: locate ${highlightName}[${needle}]`, false, found.error);
    return 0;
  }
  await page.waitForTimeout(300);
  const rect = await tokenRect(page, highlightName, needle, exact, scope);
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

function regionDigest(png, rect) {
  if (!rect) return null;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(png.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(png.height, Math.ceil(rect.y + rect.height));
  if (x1 <= x0 || y1 <= y0) return null;
  const hash = createHash('sha256');
  for (let y = y0; y < y1; y += 1) {
    hash.update(png.data.subarray((y * png.width + x0) * 4, (y * png.width + x1) * 4));
  }
  return hash.digest('hex');
}

/** Waits for the extension to replace the keyword Highlight after a rescan trigger. */
async function waitForReplacedHighlight(page, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const ok = await page.evaluate(() => {
      const before = window.__flickRescanBefore;
      const now = CSS.highlights.get('flick-gh-keyword');
      if (!now || now === before) return false;
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('flick-gh-')) continue;
        for (const range of highlight) {
          if (!range.startContainer.isConnected || !range.endContainer.isConnected) return false;
        }
      }
      return true;
    });
    if (ok) return true;
    await page.waitForTimeout(30);
  }
  return false;
}

/** Ranges whose start (or end) lies in one injected diff test row. */
async function testRowRanges(page, testId) {
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-flick-test="${id}"]`);
    if (!row) return { error: `missing row ${id}` };
    const inner = row.querySelector('.diff-text-inner');
    const textNodes = inner ? Array.from(inner.childNodes).filter((node) => node.nodeType === 3) : [];
    const ranges = [];
    for (const [name, highlight] of CSS.highlights) {
      if (!name.startsWith('flick-gh-')) continue;
      for (const range of highlight) {
        const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
        const startRow = startEl?.closest?.('[data-flick-test]');
        const endRow = endEl?.closest?.('[data-flick-test]');
        if (startRow !== row && endRow !== row) continue;
        ranges.push({
          name,
          text: range.toString(),
          startOffset: range.startOffset,
          endOffset: range.endOffset,
          startNode: range.startContainer.nodeType === 3 ? textNodes.indexOf(range.startContainer) : -1,
          endNode: range.endContainer.nodeType === 3 ? textNodes.indexOf(range.endContainer) : -1,
          startRow: startRow?.getAttribute('data-flick-test') || null,
          endRow: endRow?.getAttribute('data-flick-test') || null,
          collapsed: range.collapsed,
        });
      }
    }
    return {
      text: inner?.textContent ?? '',
      nodeTexts: textNodes.map((node) => node.nodeValue),
      ranges,
    };
  }, testId);
}

const BENCHMARK_SIZES_KB = [20, 60, 120, 240];
const BENCHMARK_REPEATS = 5;

function benchmarkLine(index) {
  const id = String(index).padStart(6, '0');
  return `let v${id} = 1`;
}

function expectedBenchmarkRanges(text) {
  return [
    { name: 'flick-gh-keyword', text: 'let', start: 0, end: 3 },
    { name: 'flick-gh-function', text: text.slice(4, 11), start: 4, end: 11 },
    { name: 'flick-gh-operator', text: '=', start: 12, end: 13 },
    { name: 'flick-gh-constant', text: '1', start: 14, end: 15 },
  ];
}

/** Counts flick highlights anchored in the synthetic benchmark rows. */
async function benchmarkStats(page) {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#flick-benchmark .react-file-line'));
    const rowSet = new Set(rows);
    const perRow = new Map();
    const names = new Set();
    let total = 0;
    let invalid = 0;
    for (const [name, highlight] of CSS.highlights) {
      if (!name.startsWith('flick-gh-')) continue;
      for (const range of highlight) {
        if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
          invalid += 1;
          continue;
        }
        const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
        const row = startEl?.closest?.('#flick-benchmark .react-file-line');
        const endRow = endEl?.closest?.('#flick-benchmark .react-file-line');
        if (!row || !rowSet.has(row)) continue;
        total += 1;
        names.add(name);
        if (row === endRow && range.startContainer.nodeType === 3) {
          const list = perRow.get(row) || [];
          list.push({ name, text: range.toString(), start: range.startOffset, end: range.endOffset });
          perRow.set(row, list);
        }
      }
    }
    const last = rows[rows.length - 1];
    return {
      rows: rows.length,
      total,
      invalid,
      names: [...names],
      last: last ? { text: last.textContent, ranges: perRow.get(last) || [] } : null,
    };
  });
}

async function waitForBenchmarkState(page, expectedRows, expectedTotal, timeout = 30000) {
  const started = Date.now();
  let stats = await benchmarkStats(page);
  while (Date.now() - started < timeout) {
    if (stats.rows === expectedRows && stats.total === expectedTotal && stats.invalid === 0) return stats;
    await page.waitForTimeout(25);
    stats = await benchmarkStats(page);
  }
  return stats;
}

/** Triggers one forced refresh via turbo:load and times the debounced highlight rebuild. */
async function measureBenchmarkRefresh(page, expectedRanges) {
  return page.evaluate(async (expected) => {
    const before = CSS.highlights.get('flick-gh-keyword');
    window.dispatchEvent(new Event('turbo:load'));
    const started = performance.now();
    return await new Promise((resolve) => {
      const deadline = started + 30000;
      const tick = () => {
        const now = CSS.highlights.get('flick-gh-keyword');
        if (now && now !== before) {
          let total = 0;
          let invalid = 0;
          for (const [name, highlight] of CSS.highlights) {
            if (!name.startsWith('flick-gh-')) continue;
            for (const range of highlight) {
              if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
                invalid += 1;
                continue;
              }
              const el = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
              if (el?.closest?.('#flick-benchmark')) total += 1;
            }
          }
          if (invalid === 0 && total === expected) {
            resolve(performance.now() - started);
            return;
          }
        }
        if (performance.now() > deadline) {
          resolve(-1);
          return;
        }
        setTimeout(tick, 2);
      };
      tick();
    });
  }, expectedRanges);
}

async function runBenchmark(page) {
  const sizes = [];
  for (const kb of BENCHMARK_SIZES_KB) {
    const target = kb * 1024;
    const sample = benchmarkLine(0);
    const lineCount = Math.max(1, Math.round(target / (sample.length + 1)));
    const lines = Array.from({ length: lineCount }, (_, index) => benchmarkLine(index));
    const text = lines.join('\n');
    const bytes = Buffer.byteLength(text, 'utf8');
    await page.evaluate((input) => {
      let container = document.getElementById('flick-benchmark');
      if (container) container.remove();
      container = document.createElement('div');
      container.id = 'flick-benchmark';
      container.style.cssText = 'display:block;position:relative;white-space:pre;font-family:monospace;font-size:12px;line-height:18px;';
      const host = document.querySelector('.react-code-lines') || document.querySelector('.react-file-line')?.parentElement || document.body;
      const fragment = document.createDocumentFragment();
      for (const line of input) {
        const row = document.createElement('div');
        row.className = 'react-file-line';
        row.textContent = line;
        fragment.appendChild(row);
      }
      container.appendChild(fragment);
      host.appendChild(container);
    }, lines);
    const expectedRanges = lineCount * 4;
    const initial = await waitForBenchmarkState(page, lineCount, expectedRanges, 45000);
    check(
      `benchmark ${kb} KB: synthetic rows are highlighted exactly`,
      initial.rows === lineCount && initial.total === expectedRanges && initial.invalid === 0 && initial.names.length === 4,
      JSON.stringify({ rows: initial.rows, expectedRows: lineCount, ranges: initial.total, expectedRanges, names: initial.names, invalid: initial.invalid }),
    );
    const lastRanges = (initial.last?.ranges || []).slice().sort((a, b) => a.start - b.start);
    const expectedLast = initial.last ? expectedBenchmarkRanges(initial.last.text) : [];
    const offsetsOk =
      lastRanges.length === expectedLast.length &&
      expectedLast.every((item, index) => {
        const actual = lastRanges[index];
        return actual && actual.name === item.name && actual.text === item.text && actual.start === item.start && actual.end === item.end;
      });
    check(
      `benchmark ${kb} KB: final-row token offsets match the generated line`,
      offsetsOk,
      JSON.stringify({ text: initial.last?.text, actual: lastRanges, expected: expectedLast }),
    );

    const warmupMs = await measureBenchmarkRefresh(page, expectedRanges);
    const samples = [];
    for (let i = 0; i < BENCHMARK_REPEATS; i += 1) {
      samples.push(await measureBenchmarkRefresh(page, expectedRanges));
    }
    const after = await benchmarkStats(page);
    const timedOk = warmupMs > 0 && samples.every((ms) => ms > 0) && after.total === expectedRanges && after.invalid === 0;
    check(
      `benchmark ${kb} KB: repeated refreshes keep exact ranges and are timed`,
      timedOk,
      JSON.stringify({ warmupMs, samples, after: { total: after.total, invalid: after.invalid } }),
    );
    const sorted = [...samples].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    const entry = {
      kb,
      targetBytes: target,
      bytes,
      chars: text.length,
      rows: lineCount,
      ranges: expectedRanges,
      warmupMs,
      samplesMs: samples,
      medianMs,
      minMs: sorted[0],
      maxMs: sorted[sorted.length - 1],
      finalRow: initial.last,
    };
    sizes.push(entry);
    console.log(`BENCHMARK ${kb} KB: ${lines.length} rows, ${expectedRanges} ranges, median ${medianMs.toFixed(1)} ms (warmup ${warmupMs.toFixed(1)} ms, samples ${samples.map((ms) => ms.toFixed(1)).join('/')})`);

    await page.evaluate(() => document.getElementById('flick-benchmark')?.remove());
    const cleaned = await waitForBenchmarkState(page, 0, 0, 15000);
    check(
      `benchmark ${kb} KB: removing synthetic rows drops stale ranges cleanly`,
      cleaned.rows === 0 && cleaned.total === 0 && cleaned.invalid === 0,
      JSON.stringify(cleaned),
    );
  }
  metrics.benchmark = {
    method: 'Visible synthetic .react-file-line rows on the live .fl blob page; each line has 4 tokens (let keyword, function name, operator, constant). One unmeasured warm-up refresh, then 5 refreshes timed in-page from the turbo:load event that schedules the extension scan to the replaced highlight registry (includes the 150 ms debounce).',
    repeats: BENCHMARK_REPEATS,
    sizes,
  };
}

/** Clones real rows of the live React diff DOM and rewrites their text/classes. */
async function injectDiffRegression(page) {
  return page.evaluate(() => {
    const cleanLabel = (text) => (text || '').replace(/[\u200e\u200f]/g, '').trim();
    const region = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).find((candidate) => {
      const id = candidate.getAttribute('aria-labelledby');
      return cleanLabel(document.getElementById(id)?.textContent).endsWith('.fl');
    });
    if (!region) return { error: 'no .fl diff region' };
    const tbody = region.querySelector('tbody');
    if (!tbody) return { error: 'no tbody in .fl diff region' };
    const hunkRow = region.querySelector('code.diff-text-cell.hunk')?.closest('tr');
    const addedRow = region.querySelector('code.addition')?.closest('tr');
    const contextRow = Array.from(region.querySelectorAll('code.diff-text'))
      .find((code) =>
        !code.classList.contains('addition') &&
        !code.classList.contains('deletion') &&
        !code.classList.contains('hunk') &&
        code.querySelector('.diff-text-inner'),
      )
      ?.closest('tr');
    if (!hunkRow || !addedRow || !contextRow) {
      return { error: `diff templates missing hunk=${Boolean(hunkRow)} added=${Boolean(addedRow)} context=${Boolean(contextRow)}` };
    }
    const sanitize = (row) => {
      row.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      row.querySelectorAll('[data-grid-cell-id],[data-line-anchor]').forEach((el) => {
        el.removeAttribute('data-grid-cell-id');
        el.removeAttribute('data-line-anchor');
      });
      row.removeAttribute('id');
    };
    const makeHunk = (label, id) => {
      const row = hunkRow.cloneNode(true);
      sanitize(row);
      row.setAttribute('data-flick-test', id);
      const inner = row.querySelector('.diff-text-inner');
      if (inner) inner.textContent = label;
      return row;
    };
    const makeLine = (template, textParts, side, id) => {
      const row = template.cloneNode(true);
      sanitize(row);
      row.setAttribute('data-flick-test', id);
      const code = row.querySelector('code.diff-text');
      if (code) {
        code.className =
          side === 'addition'
            ? 'diff-text syntax-highlighted-line addition'
            : side === 'deletion'
              ? 'diff-text syntax-highlighted-line deletion'
              : 'diff-text syntax-highlighted-line';
      }
      const inner = row.querySelector('.diff-text-inner');
      inner.textContent = '';
      const parts = Array.isArray(textParts) ? textParts : [textParts];
      for (const part of parts) inner.appendChild(document.createTextNode(part));
      return row;
    };
    const rows = [];
    // A: a deleted block-comment opener/closer surrounds an added line.
    rows.push(makeHunk('@@ -900,1 +900,3 @@ flick-regression a', 'hunk-a'));
    rows.push(makeLine(addedRow, '/*', 'deletion', 'a-delete-open'));
    rows.push(makeLine(addedRow, 'let greeting = "Hello"', 'addition', 'a-add-let'));
    rows.push(makeLine(addedRow, '*/', 'deletion', 'a-delete-close'));
    // B: shared context lines stay in one place and are painted once.
    rows.push(makeHunk('@@ -910,1 +910,5 @@ flick-regression b', 'hunk-b'));
    rows.push(makeLine(contextRow, 'let context_before = 1', 'context', 'b-context-before'));
    rows.push(makeLine(addedRow, 'let added_b = 2', 'addition', 'b-added'));
    rows.push(makeLine(contextRow, 'let context_after = 3', 'context', 'b-context-after'));
    rows.push(makeLine(addedRow, 'let deleted_b = 4', 'deletion', 'b-deleted'));
    rows.push(makeLine(contextRow, 'let context_tail = 5', 'context', 'b-context-tail'));
    // C/D: a block comment continues inside one hunk/side, a new hunk resets it.
    rows.push(makeHunk('@@ -920,1 +920,2 @@ flick-regression c', 'hunk-c'));
    rows.push(makeLine(addedRow, '/* open across lines', 'addition', 'c-open'));
    rows.push(makeLine(addedRow, 'let hidden_by_comment = 1', 'addition', 'c-hidden'));
    rows.push(makeHunk('@@ -930,1 +930,1 @@ flick-regression d', 'hunk-d'));
    rows.push(makeLine(addedRow, 'let visible_in_next_hunk = 2', 'addition', 'd-visible'));
    // E: adjacent text nodes, interpolation holes and UTF-16 offsets.
    rows.push(makeHunk('@@ -940,1 +940,2 @@ flick-regression e', 'hunk-e'));
    rows.push(makeLine(addedRow, ['let multi_node = "hell', 'o world"'], 'addition', 'e-adjacent'));
    rows.push(makeLine(addedRow, 'let emoji = "😀 \\{name} end"', 'addition', 'e-utf16'));
    for (const row of rows) tbody.appendChild(row);
    return {
      injected: rows.length,
      lineIds: rows.filter((row) => row.hasAttribute('data-flick-test') && !row.querySelector('code.diff-text-cell.hunk')).map((row) => row.getAttribute('data-flick-test')),
      regionRows: region.querySelectorAll('tbody > tr').length,
    };
  });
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
  const expectedVersion = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version;
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'flick-live-'));
  let context = null;

  try {
    context = await chromium.launchPersistentContext(profile, {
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
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://github.com' });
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
    check(`extension version is ${expectedVersion}`, extension?.version === expectedVersion, extension?.version || 'missing');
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
    check('blob: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));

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
      window.__flickBeforeUnrelatedProbe = CSS.highlights.get('flick-gh-keyword');
      const probe = document.createElement('div');
      probe.id = 'flick-rescan-probe';
      probe.style.display = 'none';
      document.body.appendChild(probe);
    });
    await page.waitForTimeout(650);
    const afterProbe = (await waitForStable(page, beforeTotal, 8000)).stats;
    const probeSkippedRebuild = await page.evaluate(
      () => CSS.highlights.get('flick-gh-keyword') === window.__flickBeforeUnrelatedProbe,
    );
    check('rescan: unrelated DOM mutation keeps highlights valid and unduplicated', afterProbe.total === beforeTotal && afterProbe.invalid === 0 && afterProbe.collapsed === 0 && afterProbe.nonText === 0, JSON.stringify(afterProbe));
    check('rescan: unrelated DOM mutation does not rebuild highlights', probeSkippedRebuild, probeSkippedRebuild ? 'highlight object unchanged' : 'highlight object was replaced');
    await page.evaluate(() => document.getElementById('flick-rescan-probe')?.remove());
    await page.waitForTimeout(500);
    const afterProbeRemoved = (await waitForStable(page, beforeTotal, 8000)).stats;
    const probeRemovalSkippedRebuild = await page.evaluate(
      () => CSS.highlights.get('flick-gh-keyword') === window.__flickBeforeUnrelatedProbe,
    );
    check('rescan: removing the probe keeps highlights valid', afterProbeRemoved.total === beforeTotal && afterProbeRemoved.invalid === 0, JSON.stringify(afterProbeRemoved));
    check('rescan: removing the unrelated probe does not rebuild highlights', probeRemovalSkippedRebuild, probeRemovalSkippedRebuild ? 'highlight object unchanged' : 'highlight object was replaced');

    // --- Idempotent rescan: turbo:load rebuilds the same registry and pixels ---
    const idemToken = await scrollToToken(page, 'flick-gh-keyword', 'module');
    check('idempotent rescan: keyword token located before the scan', !idemToken.error, idemToken.error || idemToken.value);
    await page.waitForTimeout(400);
    const idemRowRect = await page.evaluate(() => {
      const highlight = CSS.highlights.get('flick-gh-keyword');
      if (!highlight) return null;
      for (const range of highlight) {
        if (range.toString() !== 'module') continue;
        const row = range.startContainer.parentElement?.closest('.react-file-line');
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }
      return null;
    });
    const idemKeywordColor = await cssVar(page, '--color-prettylights-syntax-keyword');
    const idemBeforeShot = await page.screenshot({ type: 'png' });
    const idemBeforePng = PNG.sync.read(idemBeforeShot);
    const idemBeforeDigest = regionDigest(idemBeforePng, idemRowRect);
    const idemBeforePixels = idemRowRect ? countNear(idemBeforePng, idemRowRect, parseColor(idemKeywordColor)) : 0;
    const idem = await page.evaluate(async () => {
      const flickNames = () => {
        const names = [];
        for (const [name] of CSS.highlights) if (name.startsWith('flick-gh-')) names.push(name);
        return names.sort();
      };
      const snapshot = () => {
        const map = {};
        for (const name of flickNames()) {
          map[name] = Array.from(CSS.highlights.get(name), (range) => ({
            startNode: range.startContainer,
            startOffset: range.startOffset,
            endNode: range.endContainer,
            endOffset: range.endOffset,
            text: range.toString(),
          }));
        }
        return map;
      };
      const before = snapshot();
      const beforeObject = CSS.highlights.get('flick-gh-keyword');
      window.dispatchEvent(new Event('turbo:load'));
      const started = performance.now();
      await new Promise((resolve) => {
        const deadline = started + 10000;
        const tick = () => {
          const now = CSS.highlights.get('flick-gh-keyword');
          if (now && now !== beforeObject) {
            let valid = true;
            for (const [name, highlight] of CSS.highlights) {
              if (!name.startsWith('flick-gh-')) continue;
              for (const range of highlight) {
                if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
                  valid = false;
                  break;
                }
              }
            }
            if (valid) {
              resolve();
              return;
            }
          }
          if (performance.now() > deadline) {
            resolve();
            return;
          }
          setTimeout(tick, 2);
        };
        tick();
      });
      const elapsed = performance.now() - started;
      const after = snapshot();
      const beforeNames = Object.keys(before);
      const afterNames = Object.keys(after);
      const namesEqual = beforeNames.length === afterNames.length && beforeNames.every((name, index) => name === afterNames[index]);
      let countsEqual = namesEqual;
      let offsetsEqual = namesEqual;
      let textsEqual = namesEqual;
      let sameNodes = namesEqual;
      if (namesEqual) {
        for (const name of beforeNames) {
          const a = before[name];
          const b = after[name];
          if (a.length !== b.length) {
            countsEqual = false;
            offsetsEqual = false;
            textsEqual = false;
            sameNodes = false;
            continue;
          }
          for (let i = 0; i < a.length; i += 1) {
            if (a[i].startOffset !== b[i].startOffset || a[i].endOffset !== b[i].endOffset) offsetsEqual = false;
            if (a[i].text !== b[i].text) textsEqual = false;
            if (a[i].startNode !== b[i].startNode || a[i].endNode !== b[i].endNode) sameNodes = false;
          }
        }
      }
      const allRanges = [];
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('flick-gh-')) continue;
        for (const range of highlight) allRanges.push({ name, range });
      }
      let duplicateEntries = 0;
      for (let i = 0; i < allRanges.length; i += 1) {
        for (let j = i + 1; j < allRanges.length; j += 1) {
          const a = allRanges[i].range;
          const b = allRanges[j].range;
          if (
            a.startContainer === b.startContainer &&
            a.startOffset === b.startOffset &&
            a.endContainer === b.endContainer &&
            a.endOffset === b.endOffset
          ) {
            duplicateEntries += 1;
          }
        }
      }
      return {
        replaced: CSS.highlights.get('flick-gh-keyword') !== beforeObject,
        elapsed,
        beforeNames,
        afterNames,
        namesEqual,
        countsEqual,
        offsetsEqual,
        textsEqual,
        sameNodes,
        beforeTotal: Object.values(before).reduce((sum, list) => sum + list.length, 0),
        afterTotal: allRanges.length,
        duplicateEntries,
        allConnected: allRanges.every(({ range }) => range.startContainer.isConnected && range.endContainer.isConnected),
        nonText: allRanges.filter(({ range }) => range.startContainer.nodeType !== 3 || range.endContainer.nodeType !== 3).length,
        collapsed: allRanges.filter(({ range }) => range.collapsed).length,
        nameCount: afterNames.length,
      };
    });
    await page.waitForTimeout(300);
    const idemAfterShot = await page.screenshot({ type: 'png' });
    const idemAfterPng = PNG.sync.read(idemAfterShot);
    const idemAfterDigest = regionDigest(idemAfterPng, idemRowRect);
    const idemAfterPixels = idemRowRect ? countNear(idemAfterPng, idemRowRect, parseColor(idemKeywordColor)) : 0;
    check('idempotent rescan: turbo:load actually replaced the highlight object', idem.replaced, `elapsed=${idem.elapsed.toFixed(1)} ms`);
    check(
      'idempotent rescan: registry names and range counts are identical',
      idem.namesEqual && idem.countsEqual && idem.beforeTotal === idem.afterTotal && idem.nameCount >= 8,
      JSON.stringify({ before: idem.beforeNames, after: idem.afterNames, beforeTotal: idem.beforeTotal, afterTotal: idem.afterTotal }),
    );
    check(
      'idempotent rescan: range nodes, offsets and text are identical',
      idem.sameNodes && idem.offsetsEqual && idem.textsEqual,
      JSON.stringify({ sameNodes: idem.sameNodes, offsetsEqual: idem.offsetsEqual, textsEqual: idem.textsEqual }),
    );
    check(
      'idempotent rescan: no duplicate, stale, collapsed or non-text entries',
      idem.duplicateEntries === 0 && idem.allConnected && idem.collapsed === 0 && idem.nonText === 0,
      JSON.stringify({ duplicateEntries: idem.duplicateEntries, allConnected: idem.allConnected, collapsed: idem.collapsed, nonText: idem.nonText }),
    );
    check(
      'idempotent rescan: decoded row pixels are identical before and after',
      idemBeforeDigest !== null && idemBeforeDigest === idemAfterDigest && idemBeforePixels > 0 && idemBeforePixels === idemAfterPixels,
      JSON.stringify({ rect: idemRowRect, beforeDigest: idemBeforeDigest, afterDigest: idemAfterDigest, beforePixels: idemBeforePixels, afterPixels: idemAfterPixels }),
    );
    metrics.idempotency = {
      ...idem,
      rowRect: idemRowRect,
      beforeDigest: idemBeforeDigest,
      afterDigest: idemAfterDigest,
      beforePixels: idemBeforePixels,
      afterPixels: idemAfterPixels,
      keywordColor: idemKeywordColor,
    };

    // --- Selection and clipboard survive a real rescan ---
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.react-file-line')).find((line) => (line.textContent || '').startsWith('module Examples.Demo'));
      row?.scrollIntoView({ block: 'center' });
    });
    await page.waitForTimeout(400);
    const selectionTarget = await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.react-file-line')).find((line) => (line.textContent || '').startsWith('module Examples.Demo'));
      if (!row) return null;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      if (!nodes.length) return null;
      const range = document.createRange();
      range.setStart(nodes[0], 0);
      range.setEnd(nodes[nodes.length - 1], nodes[nodes.length - 1].nodeValue.length);
      const rect = range.getBoundingClientRect();
      return {
        source: nodes.map((node) => node.nodeValue).join(''),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    });
    check('selection: highlighted blob row found', Boolean(selectionTarget), JSON.stringify(selectionTarget));
    if (selectionTarget) {
      const rect = selectionTarget.rect;
      await page.mouse.move(rect.x + 0.5, rect.y + rect.height / 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width - 0.5, rect.y + rect.height / 2, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(250);
    }
    const selectionSummary = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        const sel = window.getSelection();
        return {
          activeTag: active?.tagName || '',
          activeId: active?.id || '',
          selectionStart: typeof active?.selectionStart === 'number' ? active.selectionStart : null,
          selectionEnd: typeof active?.selectionEnd === 'number' ? active.selectionEnd : null,
          selectionDirection: typeof active?.selectionDirection === 'string' ? active.selectionDirection : null,
          valueLength: typeof active?.value === 'string' ? active.value.length : null,
          selectedValue:
            typeof active?.value === 'string' && typeof active.selectionStart === 'number'
              ? active.value.slice(active.selectionStart, active.selectionEnd)
              : '',
          selectionText: sel ? sel.toString() : '',
          rangeCount: sel?.rangeCount ?? 0,
        };
      });
    const selectionBefore = await selectionSummary();
    await page.evaluate(() => {
      const active = document.activeElement;
      window.__flickSelectionBefore = {
        active,
        start: active?.selectionStart,
        end: active?.selectionEnd,
        direction: active?.selectionDirection,
        text: window.getSelection()?.toString() ?? '',
      };
    });
    check(
      'selection: real mouse drag selects the highlighted row text',
      selectionBefore.selectionText === selectionTarget?.source && selectionBefore.selectedValue === selectionTarget?.source,
      JSON.stringify({ selected: selectionBefore.selectionText, value: selectionBefore.selectedValue, expected: selectionTarget?.source }),
    );
    const beforeCopySentinel = `flick-clipboard-sentinel-before-${Date.now()}`;
    await page.evaluate((text) => navigator.clipboard.writeText(text), beforeCopySentinel);
    const seededBefore = await page.evaluate(() => navigator.clipboard.readText());
    check('selection: clipboard sentinel seeded before Ctrl+C', seededBefore === beforeCopySentinel, seededBefore);
    await page.keyboard.press('Control+C');
    await page.waitForTimeout(250);
    const clipboardBefore = await page.evaluate(() => navigator.clipboard.readText());
    check('selection: Ctrl+C copies the selected row text', clipboardBefore === selectionTarget?.source, JSON.stringify({ copied: clipboardBefore, expected: selectionTarget?.source }));
    await page.evaluate(() => {
      window.__flickRescanBefore = CSS.highlights.get('flick-gh-keyword');
      window.dispatchEvent(new Event('turbo:load'));
    });
    const selectionRescan = await waitForReplacedHighlight(page);
    const selectionAfter = await page.evaluate(() => {
      const before = window.__flickSelectionBefore;
      const active = document.activeElement;
      const sel = window.getSelection();
      return {
        sameActive: active === before.active,
        sameStart: active?.selectionStart === before.start,
        sameEnd: active?.selectionEnd === before.end,
        sameDirection: active?.selectionDirection === before.direction,
        sameText: (sel ? sel.toString() : '') === before.text,
        selectedValue:
          typeof active?.value === 'string' && typeof active.selectionStart === 'number'
            ? active.value.slice(active.selectionStart, active.selectionEnd)
            : '',
        selectionText: sel ? sel.toString() : '',
        selectionStart: active?.selectionStart,
        selectionEnd: active?.selectionEnd,
        activeTag: active?.tagName,
        activeId: active?.id,
      };
    });
    check('selection: rescan actually replaced the highlight object', selectionRescan);
    check(
      'selection: selection endpoints and selected text survive the rescan',
      selectionAfter.sameActive &&
        selectionAfter.sameStart &&
        selectionAfter.sameEnd &&
        selectionAfter.sameDirection &&
        selectionAfter.sameText &&
        selectionAfter.selectedValue === selectionTarget?.source &&
        selectionAfter.selectionText === selectionTarget?.source,
      JSON.stringify({ after: selectionAfter, expected: selectionTarget?.source }),
    );
    const afterCopySentinel = `flick-clipboard-sentinel-after-${Date.now()}`;
    await page.evaluate((text) => navigator.clipboard.writeText(text), afterCopySentinel);
    const seededAfter = await page.evaluate(() => navigator.clipboard.readText());
    check('selection: distinct clipboard sentinel seeded after the rescan', seededAfter === afterCopySentinel, seededAfter);
    await page.keyboard.press('Control+C');
    await page.waitForTimeout(250);
    const clipboardAfter = await page.evaluate(() => navigator.clipboard.readText());
    check(
      'selection: fresh Ctrl+C after the rescan copies the same source text',
      clipboardAfter === clipboardBefore && clipboardAfter === selectionTarget?.source,
      JSON.stringify({ before: clipboardBefore, after: clipboardAfter, expected: selectionTarget?.source }),
    );
    metrics.selection = {
      source: selectionTarget?.source ?? null,
      before: selectionBefore,
      after: selectionAfter,
      rescanReplaced: selectionRescan,
      clipboard: { sentinelBefore: beforeCopySentinel, seededBefore, copiedBefore: clipboardBefore, sentinelAfter: afterCopySentinel, seededAfter, copiedAfter: clipboardAfter },
    };
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    // --- Refresh benchmark: 20/60/120/240 KB of visible synthetic .fl rows ---
    await runBenchmark(page);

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
    check('markdown: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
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
    check('PR files: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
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
    check('commit: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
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

    // --- Diff regression: cloned live React diff rows for hunk/side isolation ---
    await page.goto(URLS.commit, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector('[role="region"][aria-labelledby] .diff-text-inner', { timeout: 30000 });
    await page.waitForTimeout(2000);
    await waitForStable(page, 10);
    await page.evaluate(() => {
      window.__flickRescanBefore = CSS.highlights.get('flick-gh-keyword');
    });
    const injected = await injectDiffRegression(page);
    check(
      'diff regression: cloned live React diff rows injected',
      !injected.error && (injected.lineIds?.length ?? 0) === 13,
      JSON.stringify(injected),
    );
    const regressionRescan = await waitForReplacedHighlight(page);
    check('diff regression: extension rescanned after injection', regressionRescan, String(regressionRescan));

    const aAdd = await testRowRanges(page, 'a-add-let');
    const aOwn = (aAdd.ranges || []).filter((range) => range.startRow === 'a-add-let');
    const aKeyword = aOwn.find(
      (range) => range.name === 'flick-gh-keyword' && range.text === 'let' && range.startOffset === 0 && range.endOffset === 3 && range.startNode === 0,
    );
    const aString = aOwn.find(
      (range) => range.name === 'flick-gh-string' && range.text === '"Hello"' && range.startOffset === 15 && range.endOffset === 22,
    );
    const aComment = aOwn.find((range) => range.name === 'flick-gh-comment');
    check(
      'diff regression: deleted /* opener does not swallow the added let greeting',
      Boolean(aKeyword) && !aComment && aOwn.length === 4,
      JSON.stringify({ text: aAdd.text, ranges: aOwn }),
    );
    check(
      'diff regression: added let greeting keeps its own string highlight',
      Boolean(aString),
      JSON.stringify({ text: aAdd.text, ranges: aOwn }),
    );
    await verifyPainted(page, 'diff regression deleted opener', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', {
      scope: '[data-flick-test="a-add-let"]',
    });

    const bIds = ['b-context-before', 'b-added', 'b-context-after', 'b-deleted', 'b-context-tail'];
    let bTotal = 0;
    const bPerRow = [];
    for (const id of bIds) {
      const row = await testRowRanges(page, id);
      const own = (row.ranges || []).filter((range) => range.startRow === id);
      bTotal += own.length;
      bPerRow.push({
        id,
        text: row.text,
        count: own.length,
        keyword: own.some(
          (range) => range.name === 'flick-gh-keyword' && range.text === 'let' && range.startOffset === 0 && range.endOffset === 3 && range.startNode === 0,
        ),
      });
    }
    check(
      'diff regression: shared context lines are each highlighted once in place',
      bPerRow.every((row) => row.count === 4 && row.keyword) && bTotal === 20,
      JSON.stringify({ total: bTotal, rows: bPerRow }),
    );

    const cOpen = await testRowRanges(page, 'c-open');
    const cHidden = await testRowRanges(page, 'c-hidden');
    const cOpenComment = (cOpen.ranges || []).find(
      (range) => range.name === 'flick-gh-comment' && range.startRow === 'c-open' && range.endRow === 'c-open' && range.startOffset === 0 && range.endOffset === cOpen.text.length,
    );
    const cHiddenComment = (cHidden.ranges || []).find(
      (range) => range.name === 'flick-gh-comment' && range.startRow === 'c-hidden' && range.endRow === 'c-hidden' && range.startOffset === 0 && range.endOffset === cHidden.text.length,
    );
    const cHiddenKeyword = (cHidden.ranges || []).find((range) => range.name === 'flick-gh-keyword' && range.startRow === 'c-hidden');
    const cCrossRow = [...(cOpen.ranges || []), ...(cHidden.ranges || [])].some((range) => range.startRow !== range.endRow);
    check(
      'diff regression: a block comment continues across added lines in one hunk and side',
      Boolean(cOpenComment) && Boolean(cHiddenComment) && !cHiddenKeyword && !cCrossRow,
      JSON.stringify({ open: cOpen.ranges, hidden: cHidden.ranges }),
    );

    const dVisible = await testRowRanges(page, 'd-visible');
    const dOwn = (dVisible.ranges || []).filter((range) => range.startRow === 'd-visible');
    const dKeyword = dOwn.find(
      (range) => range.name === 'flick-gh-keyword' && range.text === 'let' && range.startOffset === 0 && range.endOffset === 3 && range.startNode === 0,
    );
    check(
      'diff regression: a new hunk resets lexical state for the same side',
      Boolean(dKeyword) && dOwn.length === 4 && !dOwn.some((range) => range.name === 'flick-gh-comment'),
      JSON.stringify({ text: dVisible.text, ranges: dOwn, spanning: dVisible.ranges }),
    );
    await verifyPainted(page, 'diff regression hunk reset', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', {
      scope: '[data-flick-test="d-visible"]',
    });

    const eAdjacent = await testRowRanges(page, 'e-adjacent');
    const eAdjOwn = (eAdjacent.ranges || []).filter((range) => range.startRow === 'e-adjacent');
    const eAdjStringHead = eAdjOwn.find(
      (range) =>
        range.name === 'flick-gh-string' &&
        range.text === '"hell' &&
        range.startNode === 0 &&
        range.endNode === 0 &&
        range.startOffset === 17 &&
        range.endOffset === 22,
    );
    const eAdjStringTail = eAdjOwn.find(
      (range) =>
        range.name === 'flick-gh-string' &&
        range.text === 'o world"' &&
        range.startNode === 1 &&
        range.endNode === 1 &&
        range.startOffset === 0 &&
        range.endOffset === 8,
    );
    const eKeyword = eAdjOwn.find(
      (range) =>
        range.name === 'flick-gh-keyword' &&
        range.text === 'let' &&
        range.startNode === 0 &&
        range.endNode === 0 &&
        range.startOffset === 0 &&
        range.endOffset === 3,
    );
    const eCrossNode = eAdjOwn.some((range) => range.startNode !== range.endNode || range.startRow !== range.endRow);
    check(
      'diff regression: adjacent text nodes emit exact per-node string ranges',
      Boolean(eAdjStringHead) && Boolean(eAdjStringTail) && Boolean(eKeyword) && !eCrossNode && eAdjOwn.length === 5,
      JSON.stringify({ text: eAdjacent.text, nodes: eAdjacent.nodeTexts, ranges: eAdjOwn }),
    );

    const eUtf16 = await testRowRanges(page, 'e-utf16');
    const eUtfOwn = (eUtf16.ranges || []).filter((range) => range.startRow === 'e-utf16');
    const eName = eUtfOwn.find(
      (range) =>
        range.name === 'flick-gh-variable' &&
        range.text === 'name' &&
        range.startOffset === 18 &&
        range.endOffset === 22,
    );
    const eStringHead = eUtfOwn.find(
      (range) => range.name === 'flick-gh-string' && range.startOffset === 12 && range.endOffset === 16,
    );
    const eStringTail = eUtfOwn.find(
      (range) => range.name === 'flick-gh-string' && range.startOffset === 23 && range.endOffset === 28,
    );
    const eUtfKeyword = eUtfOwn.find(
      (range) => range.name === 'flick-gh-keyword' && range.text === 'let' && range.startOffset === 0 && range.endOffset === 3,
    );
    check(
      'diff regression: interpolation and non-BMP UTF-16 offsets map exactly',
      Boolean(eName) && Boolean(eStringHead) && Boolean(eStringTail) && Boolean(eUtfKeyword),
      JSON.stringify({ text: eUtf16.text, ranges: eUtfOwn }),
    );
    metrics.diffRegression = {
      injected,
      rescanReplaced: regressionRescan,
      addedLine: { text: aAdd.text, ranges: aOwn },
      sharedContext: bPerRow,
      commentLine: { open: cOpen.ranges, hidden: cHidden.ranges },
      nextHunk: { text: dVisible.text, ranges: dOwn },
      adjacentNodes: { text: eAdjacent.text, nodes: eAdjacent.nodeTexts, ranges: eAdjOwn },
      utf16: { text: eUtf16.text, ranges: eUtfOwn },
    };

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
      extensionDir: path.relative(ROOT, EXT),
      extensionVersion: expectedVersion,
      urls: metrics.urls,
      surfaces: metrics.surfaces,
      themes: metrics.themes,
      pixels: metrics.pixels,
      screenshots: metrics.screenshots,
      baselineResourceErrors: metrics.baselineResourceErrors,
      idempotency: metrics.idempotency,
      selection: metrics.selection,
      benchmark: metrics.benchmark,
      diffRegression: metrics.diffRegression,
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
    if (context) await context.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
