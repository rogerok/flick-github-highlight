#!/usr/bin/env node
/**
 * Real-Firefox end-to-end verification for Flick Syntax for GitHub (v0.1.1).
 *
 * Loads dist/firefox/ as a temporary add-on through raw WebDriver BiDi
 * (webExtension.install) into a headless Firefox with a disposable profile,
 * visits the live GitHub surfaces owned by this project and checks:
 *   - the install returns the stable Gecko ID from the manifest;
 *   - native CSS Custom Highlight ranges are registered, valid, non-overlapping
 *     and only on Flick surfaces;
 *   - the highlights actually paint, matching GitHub's palette variables;
 *   - page text and markup are unchanged and a text selection survives a rescan;
 *   - replacing a code line rebuilds fresh, connected ranges;
 *   - `.fl` blobs, the README `flick` fence, PR/commit/compare diffs are covered;
 *   - `.fln`, `.flick`, raw.githubusercontent.com and search stay untouched.
 *
 * Usage:
 *   FIREFOX_PATH=/path/to/firefox node tests/firefox.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pngjs from 'pngjs';

const { PNG } = pngjs;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist/firefox');
const FIREFOX = process.env.FIREFOX_PATH;
const VIEW = { width: 1280, height: 800 };

// Same live GitHub URLs as tests/live.mjs.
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

const results = [];

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function createBiDiSession(ws) {
  let nextId = 1;
  const pending = new Map();
  const failAll = (reason) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  };
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const entry = message.id ? pending.get(message.id) : undefined;
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.type === 'error') entry.reject(new Error(`${message.error}: ${message.message}`));
    else entry.resolve(message.result);
  });
  ws.addEventListener('close', () => failAll('Firefox BiDi WebSocket closed unexpectedly'));
  ws.addEventListener('error', () => failAll('Firefox BiDi WebSocket error'));
  return {
    send(method, params = {}, timeoutMs = 120000) {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error(`BiDi WebSocket is not open for ${method}`));
          return;
        }
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`BiDi command timed out: ${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

async function connectFirefox(profile) {
  const child = spawn(
    FIREFOX,
    ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let ws;
  try {
    let log = '';
    const endpoint = new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.stderr.off('data', onData);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Firefox did not announce a BiDi endpoint. stderr: ${log.slice(-1500)}`));
      }, 30000);
      const onData = (chunk) => {
        log += chunk.toString();
        const match = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(log);
        if (match) {
          cleanup();
          resolve(`${match[1]}/session`);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('error', (error) => {
        cleanup();
        reject(error);
      });
      child.once('exit', (code) => {
        cleanup();
        reject(new Error(`Firefox exited (${code}) before a BiDi endpoint. stderr: ${log.slice(-1500)}`));
      });
    });
    const url = await endpoint;
    ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('WebSocket connection to Firefox BiDi failed')), { once: true });
    });
    return { child, ws, session: createBiDiSession(ws) };
  } catch (error) {
    if (ws) {
      try {
        ws.close();
      } catch {}
    }
    child.kill('SIGKILL');
    throw error;
  }
}

async function evaluate(send, context, expression) {
  const result = await send('script.evaluate', {
    expression,
    target: { context },
    awaitPromise: true,
    resultOwnership: 'none',
  });
  if (result.type === 'exception') {
    const exception = result.exceptionDetails?.exception;
    throw new Error(exception?.description || result.exceptionDetails?.text || 'page evaluation exception');
  }
  return result.result?.value;
}

async function evaluateJson(send, context, body) {
  const value = await evaluate(send, context, `JSON.stringify((() => { ${body} })())`);
  if (typeof value !== 'string') throw new Error('page did not return JSON');
  return JSON.parse(value);
}

async function navigate(send, context, url) {
  await send('browsingContext.navigate', { context, url, wait: 'complete' }, 120000);
}

async function waitFor(send, context, expression, timeout = 30000, interval = 200) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(send, context, expression)) return true;
    await delay(interval);
  }
  return false;
}

async function waitForSelector(send, context, selector, timeout = 45000) {
  return waitFor(send, context, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, timeout);
}

async function screenshot(send, context) {
  const { data } = await send('browsingContext.captureScreenshot', { context });
  return PNG.sync.read(Buffer.from(data, 'base64'));
}

async function highlightStats(send, context) {
  return evaluateJson(
    send,
    context,
    `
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
  `,
  );
}

async function waitForStable(send, context, minTotal, timeout = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const stats = await highlightStats(send, context);
    if (
      stats.total >= minTotal &&
      stats.invalid === 0 &&
      stats.collapsed === 0 &&
      stats.nonText === 0
    ) {
      await delay(450);
      const again = await highlightStats(send, context);
      if (again.total >= minTotal && again.invalid === 0 && again.collapsed === 0 && again.nonText === 0) {
        return again;
      }
    } else {
      await delay(200);
    }
  }
  return highlightStats(send, context);
}

async function waitForNoHighlights(send, context, timeout = 8000) {
  const started = Date.now();
  let stats = await highlightStats(send, context);
  while (Date.now() - started < timeout) {
    if (stats.total === 0 && stats.nameCount === 0) return stats;
    await delay(150);
    stats = await highlightStats(send, context);
  }
  return stats;
}

async function scrollForHighlights(send, context, rounds = 16, minTotal = 1) {
  for (let i = 0; i < rounds; i += 1) {
    const stats = await highlightStats(send, context);
    if (stats.total >= minTotal) return stats;
    await evaluate(send, context, 'window.scrollBy(0, Math.round(window.innerHeight * 0.85))');
    await delay(450);
  }
  return highlightStats(send, context);
}

async function surfaceCheck(send, context, mode) {
  return evaluateJson(
    send,
    context,
    `
    const surfaceMode = ${JSON.stringify(mode)};
    const labelOf = (region) => {
      const id = region.getAttribute('aria-labelledby');
      const heading = id ? document.getElementById(id) : null;
      return heading ? (heading.textContent || '').trim() : '';
    };
    const isFlLabel = (text) => /\\.fl[\\u200e\\u200f]*$/.test(text);
    const inside = (node) => {
      const el = node.nodeType === 3 ? node.parentElement : node;
      if (!el) return false;
      if (surfaceMode === 'blob') return Boolean(el.closest('.react-file-line'));
      if (surfaceMode === 'markdown') {
        const pre = el.closest('pre');
        return Boolean(pre) && pre.getAttribute('lang') === 'flick';
      }
      const file = el.closest('.file.js-file');
      if (file) {
        const fileType = file.getAttribute('data-file-type');
        if (fileType !== null) return fileType === '.fl';
        return (file.getAttribute('data-tagsearch-path') || '').endsWith('.fl');
      }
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
  `,
  );
}

async function overlapCheck(send, context) {
  return evaluateJson(
    send,
    context,
    `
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
  `,
  );
}

async function locateToken(send, context, highlightName, needle, exact, scope, scroll) {
  return evaluateJson(
    send,
    context,
    `
    const name = ${JSON.stringify(highlightName)};
    const needle = ${JSON.stringify(needle)};
    const exact = ${JSON.stringify(exact)};
    const scope = ${JSON.stringify(scope)};
    const highlight = CSS.highlights.get(name);
    if (!highlight) return { error: 'no highlight ' + name };
    for (const range of highlight) {
      const value = range.toString();
      if (exact ? value !== needle : !value.includes(needle)) continue;
      const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
      if (scope && !(element && element.closest(scope))) continue;
      const rect = range.getBoundingClientRect();
      if (${JSON.stringify(scroll)}) {
        window.scrollTo({
          top: Math.max(0, window.scrollY + rect.top - (window.innerHeight - rect.height) / 2),
          behavior: 'instant',
        });
      }
      return { ok: true, value, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    return { error: 'token not found in ' + name + ': ' + needle };
  `,
  );
}

async function verifyPainted(send, context, label, highlightName, needle, variable, options = {}) {
  const { exact = true, minPixels = 6, scope = null } = options;
  const found = await locateToken(send, context, highlightName, needle, exact, scope, true);
  if (found.error) {
    check(`${label}: locate ${highlightName}[${needle}]`, false, found.error);
    return;
  }
  await delay(300);
  const rect = await locateToken(send, context, highlightName, needle, exact, scope, false);
  if (rect.error) {
    check(`${label}: rect ${highlightName}[${needle}]`, false, rect.error);
    return;
  }
  const colorText = await evaluate(
    send,
    context,
    `getComputedStyle(document.body).getPropertyValue(${JSON.stringify(variable)}).trim()`,
  );
  const rgb = parseColor(colorText);
  if (!rgb) {
    check(`${label}: parse ${variable}`, false, String(colorText));
    return;
  }
  const png = await screenshot(send, context);
  const pixels = countNear(png, rect, rgb);
  const visible =
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.x + rect.width <= VIEW.width &&
    rect.y + rect.height <= VIEW.height;
  check(
    `${label}: paint ${highlightName}[${needle}] matches ${variable}=${colorText}`,
    visible && pixels >= minPixels,
    `pixels=${pixels}, rect=${JSON.stringify(rect)}, visible=${visible}, screenshot=${png.width}x${png.height}`,
  );
}

async function testBlob(send, context) {
  await navigate(send, context, URLS.blob);
  if (!(await waitForSelector(send, context, '.react-file-line', 45000))) {
    check('blob: page rendered code lines', false, 'no .react-file-line');
    return;
  }
  const stats = await waitForStable(send, context, 100);
  check(
    'blob: native CSS highlight ranges are registered',
    stats.total >= 100 &&
      stats.nameCount >= 8 &&
      stats.invalid === 0 &&
      stats.collapsed === 0 &&
      stats.nonText === 0,
    JSON.stringify(stats),
  );
  check('blob: no foreign CSS highlights', stats.foreign === 0, String(stats.foreign));

  const blob = await evaluateJson(
    send,
    context,
    `
    const lines = Array.from(document.querySelectorAll('.react-file-line'));
    return {
      lineCount: lines.length,
      lines: lines.map((line) => line.textContent),
      elementChildren: lines
        .flatMap((line) => Array.from(line.querySelectorAll('*')).map((child) => child.tagName))
        .filter((tag) => tag !== 'BR').length,
      textContent: lines.map((line) => line.textContent).join('\\n'),
    };
  `,
  );
  const expected = readLocal('examples/demo.fl').replace(/\r\n/g, '\n');
  const actualLines = blob.lines.map((line) => line.replace(/\s+$/, '')).filter((line) => line.trim() !== '');
  const expectedLines = expected
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim() !== '');
  check(
    'blob: code text equals examples/demo.fl',
    actualLines.join('\n') === expectedLines.join('\n'),
    `lines=${blob.lineCount}, chars=${blob.textContent.length}`,
  );
  check('blob: no elements inserted inside code lines', blob.elementChildren === 0, `unexpected=${blob.elementChildren}`);

  const surfaces = await surfaceCheck(send, context, 'blob');
  check(
    'blob: every range is inside a .fl code line',
    surfaces.outside === 0 && surfaces.total === stats.total,
    JSON.stringify(surfaces),
  );
  const overlaps = await overlapCheck(send, context);
  check('blob: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));

  await verifyPainted(send, context, 'blob', 'flick-gh-keyword', 'module', '--color-prettylights-syntax-keyword');
  await verifyPainted(send, context, 'blob', 'flick-gh-string', '"empty"', '--color-prettylights-syntax-string');
  await verifyPainted(send, context, 'blob', 'flick-gh-type', 'Shape', '--color-prettylights-syntax-entity');

  // Selection and markup survive an extension rescan.
  const selected = await evaluateJson(
    send,
    context,
    `
    const line = Array.from(document.querySelectorAll('.react-file-line')).find((el) =>
      (el.textContent || '').includes('module Examples.Demo'));
    if (!line) return { error: 'module line not found' };
    const range = document.createRange();
    range.selectNodeContents(line);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const selectedRange = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    window.__flickBeforeRescan = CSS.highlights.get('flick-gh-keyword');
    // Selection.toString() is empty for programmatic selections in headless Firefox.
    window.__flickSelectionText = selectedRange ? selectedRange.toString() : '';
    window.__flickBlobSignature = Array.from(document.querySelectorAll('.react-file-line'))
      .map((el) => el.innerHTML).join('\\n');
    window.dispatchEvent(new Event('turbo:load'));
    return { ok: true, selected: window.__flickSelectionText };
  `,
  );
  if (selected.error) {
    check('rescan: select a blob line', false, selected.error);
  } else {
    const replaced = await waitFor(
      send,
      context,
      `CSS.highlights.get('flick-gh-keyword') !== window.__flickBeforeRescan`,
      15000,
      50,
    );
    const after = await evaluateJson(
      send,
      context,
      `
      const current = window.getSelection();
      const range = current && current.rangeCount > 0 ? current.getRangeAt(0) : null;
      const selection = range ? range.toString() : '';
      return {
        selection,
        rangeCount: current ? current.rangeCount : 0,
        selectionMatches: selection === window.__flickSelectionText,
        sameMarkup:
          Array.from(document.querySelectorAll('.react-file-line')).map((el) => el.innerHTML).join('\\n') ===
          window.__flickBlobSignature,
        textMatches:
          Array.from(document.querySelectorAll('.react-file-line')).map((el) => el.textContent).join('\\n') ===
          ${JSON.stringify(blob.textContent)},
      };
    `,
    );
    const afterStats = await waitForStable(send, context, 100);
    check(
      'rescan: turbo:load rebuilds the highlight registration',
      replaced,
      replaced ? 'highlight object replaced' : 'highlight object did not change',
    );
    check(
      'rescan: selection survives the rescan',
      after.selectionMatches &&
        after.rangeCount === 1 &&
        after.selection.includes('module Examples.Demo'),
      JSON.stringify({ selection: after.selection, expected: selected.selected, rangeCount: after.rangeCount }),
    );
    check(
      'rescan: markup and text are unchanged',
      after.sameMarkup && after.textMatches,
      JSON.stringify({ sameMarkup: after.sameMarkup, textMatches: after.textMatches }),
    );
    check(
      'rescan: ranges stay valid after the rescan',
      afterStats.total >= 100 && afterStats.invalid === 0 && afterStats.collapsed === 0 && afterStats.nonText === 0,
      JSON.stringify(afterStats),
    );
  }

  // Replace a code line; the MutationObserver rescan must build ranges in the new node.
  const replacement = await evaluateJson(
    send,
    context,
    `
    const line = Array.from(document.querySelectorAll('.react-file-line')).find((el) =>
      (el.textContent || '').includes('module Examples.Demo'));
    if (!line) return { error: 'module line not found' };
    window.__flickBeforeReplacement = CSS.highlights.get('flick-gh-keyword');
    window.__flickReplacement = line.cloneNode(true);
    window.__flickReplacedHTML = line.innerHTML;
    line.replaceWith(window.__flickReplacement);
    return { ok: true, html: window.__flickReplacedHTML };
  `,
  );
  if (replacement.error) {
    check('replacement: replace a blob line', false, replacement.error);
  } else {
    const refreshed = await waitFor(
      send,
      context,
      `CSS.highlights.get('flick-gh-keyword') !== window.__flickBeforeReplacement`,
      15000,
      50,
    );
    const afterReplace = await evaluateJson(
      send,
      context,
      `
      let total = 0;
      let invalid = 0;
      let inReplacement = 0;
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('flick-gh-')) continue;
        for (const range of highlight) {
          total += 1;
          if (!range.startContainer.isConnected || !range.endContainer.isConnected) invalid += 1;
          const el = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
          if (el && el.closest('.react-file-line') === window.__flickReplacement) inReplacement += 1;
        }
      }
      return {
        total,
        invalid,
        inReplacement,
        cloneConnected: window.__flickReplacement.isConnected,
        cloneHTML: window.__flickReplacement.innerHTML,
        expectedHTML: window.__flickReplacedHTML,
      };
    `,
    );
    check(
      'replacement: highlights are rebuilt after a code line is replaced',
      refreshed && afterReplace.total >= 100 && afterReplace.invalid === 0,
      JSON.stringify(afterReplace),
    );
    check(
      'replacement: fresh ranges cover the replaced line',
      afterReplace.inReplacement > 0 && afterReplace.cloneConnected,
      JSON.stringify(afterReplace),
    );
    check(
      'replacement: replaced line keeps its markup and text',
      afterReplace.cloneHTML === afterReplace.expectedHTML,
      `clone=${afterReplace.cloneHTML.slice(0, 80)}`,
    );
  }
}

async function testReadme(send, context) {
  await navigate(send, context, URLS.markdown);
  if (!(await waitForSelector(send, context, 'pre[lang="flick"]', 45000))) {
    check('markdown: README flick fence rendered', false, 'no pre[lang="flick"]');
    return;
  }
  const stats = await waitForStable(send, context, 20);
  check(
    'markdown: flick fence is highlighted',
    stats.total >= 20 && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0,
    JSON.stringify(stats),
  );
  const markdown = await evaluateJson(
    send,
    context,
    `
    const pres = Array.from(document.querySelectorAll('pre[lang="flick"]'));
    const first = pres[0];
    let nonFlickPreWithHighlight = 0;
    for (const [, highlight] of CSS.highlights) {
      for (const range of highlight) {
        const pre = range.startContainer.parentElement?.closest('pre');
        if (pre && pre.getAttribute('lang') !== 'flick') nonFlickPreWithHighlight += 1;
      }
    }
    return {
      preCount: pres.length,
      text: first ? first.textContent : '',
      spans: first ? first.querySelectorAll('span').length : -1,
      insideElements: first ? Array.from(first.querySelectorAll('*')).map((el) => el.tagName) : [],
      nonFlickPreWithHighlight,
    };
  `,
  );
  check(
    'markdown: fence text equals README.md',
    normalizeText(markdown.text) === normalizeText(readmeFence()),
    `pres=${markdown.preCount}, chars=${markdown.text.length}`,
  );
  check(
    'markdown: no markup inserted into the fence',
    markdown.spans === 0 && markdown.insideElements.every((tag) => tag === 'CODE' || tag === 'BR'),
    JSON.stringify({ spans: markdown.spans, elements: markdown.insideElements }),
  );
  check(
    'markdown: only flick fences are highlighted',
    markdown.nonFlickPreWithHighlight === 0,
    String(markdown.nonFlickPreWithHighlight),
  );
  const surfaces = await surfaceCheck(send, context, 'markdown');
  check(
    'markdown: every range is inside pre[lang=flick]',
    surfaces.outside === 0 && surfaces.total === stats.total,
    JSON.stringify(surfaces),
  );
  const overlaps = await overlapCheck(send, context);
  check('markdown: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
  await verifyPainted(
    send,
    context,
    'markdown',
    'flick-gh-keyword',
    'module',
    '--color-prettylights-syntax-keyword',
    { scope: 'pre[lang="flick"]' },
  );
  await verifyPainted(
    send,
    context,
    'markdown',
    'flick-gh-string',
    '"Flick"',
    '--color-prettylights-syntax-string',
    { scope: 'pre[lang="flick"]' },
  );
}

async function diffMode(send, context) {
  return evaluateJson(
    send,
    context,
    `
    return {
      legacyFl: document.querySelectorAll('.file.js-file[data-file-type=".fl"]').length,
      legacyFiles: document.querySelectorAll('.file.js-file').length,
      regions: document.querySelectorAll('[role="region"][aria-labelledby]').length,
      diffInner: document.querySelectorAll('.diff-text-inner').length,
    };
  `,
  );
}

async function waitForDiffLoad(send, context, url) {
  await navigate(send, context, url);
  await delay(2500);
  const stats = await highlightStats(send, context);
  if (stats.total < 10) {
    await scrollForHighlights(send, context, 12, 10);
    await delay(700);
  }
  return waitForStable(send, context, 10);
}

async function testPullRequest(send, context) {
  await navigate(send, context, URLS.prFiles);
  await delay(2500);
  let mode = await diffMode(send, context);
  if (!mode.legacyFl && !mode.diffInner) {
    await scrollForHighlights(send, context, 10, 10);
    mode = await diffMode(send, context);
  }
  const stats = await waitForStable(send, context, 10);
  check(
    'PR files: .fl diff is highlighted',
    stats.total >= 10 &&
      stats.invalid === 0 &&
      stats.collapsed === 0 &&
      stats.nonText === 0 &&
      (mode.legacyFl > 0 || mode.diffInner > 0),
    `${JSON.stringify(stats)} mode=${JSON.stringify(mode)}`,
  );
  const surfaces = await surfaceCheck(send, context, 'diff');
  check(
    'PR files: every range is inside a .fl file diff',
    surfaces.outside === 0 && surfaces.total === stats.total,
    JSON.stringify(surfaces),
  );
  const overlaps = await overlapCheck(send, context);
  check('PR files: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
  const dom = await evaluateJson(
    send,
    context,
    `
    const isLegacyFl = (file) => {
      const fileType = file.getAttribute('data-file-type');
      if (fileType !== null) return fileType === '.fl';
      return (file.getAttribute('data-tagsearch-path') || '').endsWith('.fl');
    };
    const isRegionFl = (region) =>
      /\\.fl[\\u200e\\u200f]*$/.test(
        (document.getElementById(region.getAttribute('aria-labelledby'))?.textContent || '').trim(),
      );
    const allLegacy = Array.from(document.querySelectorAll('.file.js-file'));
    const flFiles = allLegacy.filter(isLegacyFl);
    const otherLegacy = allLegacy.filter((file) => !isLegacyFl(file));
    const diffRegions = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).filter((region) =>
      Boolean(region.querySelector('.diff-text-inner')),
    );
    const flRegions = diffRegions.filter(isRegionFl);
    const otherRegions = diffRegions.filter((region) => !isRegionFl(region));
    let otherFileRanges = 0;
    let hunkRanges = 0;
    for (const [, highlight] of CSS.highlights) {
      for (const range of highlight) {
        const el = range.startContainer.parentElement;
        if (!el) continue;
        const file = el.closest('.file.js-file');
        if (file && !isLegacyFl(file)) otherFileRanges += 1;
        const region = el.closest('[role="region"][aria-labelledby]');
        if (!file && region && !isRegionFl(region)) otherFileRanges += 1;
        if (el.closest('.blob-code-hunk') || el.closest('.diff-text-inner.color-fg-muted')) hunkRanges += 1;
      }
    }
    const legacyCells = flFiles.flatMap((file) => Array.from(file.querySelectorAll('td.blob-code.js-file-line')));
    const reactLines = flRegions.flatMap((region) =>
      Array.from(region.querySelectorAll('.diff-text-inner')).filter(
        (line) => !line.classList.contains('color-fg-muted') && !line.closest('.diff-text-cell.hunk'),
      ),
    );
    const nonBrChildren =
      flFiles
        .flatMap((file) =>
          Array.from(file.querySelectorAll('td.blob-code.js-file-line span.blob-code-inner > *')).map((el) => el.tagName),
        )
        .filter((tag) => tag !== 'BR').length +
      reactLines
        .flatMap((line) => Array.from(line.children).map((el) => el.tagName))
        .filter((tag) => tag !== 'BR').length;
    return {
      flFiles: flFiles.length + flRegions.length,
      otherFiles: otherLegacy.length + otherRegions.length,
      lineCount: legacyCells.length + reactLines.length,
      lineText: [...legacyCells, ...reactLines].map((line) => line.textContent).join('\\n'),
      hunkRanges,
      otherFileRanges,
      nonBrChildren,
    };
  `,
  );
  check(
    'PR files: non-.fl file diffs are not highlighted',
    dom.otherFiles > 0 && dom.otherFileRanges === 0,
    `otherFiles=${dom.otherFiles}, ranges=${dom.otherFileRanges}`,
  );
  check('PR files: hunk headers are not highlighted', dom.hunkRanges === 0, String(dom.hunkRanges));
  check(
    'PR files: diff text contains the fixture change and markup is untouched',
    dom.lineCount > 0 &&
      dom.lineText.includes('greeting : String') &&
      dom.lineText.includes('Hello from the diff fixture') &&
      dom.nonBrChildren === 0,
    `lines=${dom.lineCount}, nonBr=${dom.nonBrChildren}`,
  );
  await verifyPainted(send, context, 'PR diff', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', {
    exact: false,
  });
}

async function testCommit(send, context) {
  const stats = await waitForDiffLoad(send, context, URLS.commit);
  check(
    'commit: .fl diff is highlighted',
    stats.total >= 10 && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0,
    JSON.stringify(stats),
  );
  const surfaces = await surfaceCheck(send, context, 'diff');
  check(
    'commit: every range is inside a .fl file diff',
    surfaces.outside === 0 && surfaces.total === stats.total,
    JSON.stringify(surfaces),
  );
  const overlaps = await overlapCheck(send, context);
  check('commit: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
  const dom = await evaluateJson(
    send,
    context,
    `
    const plainMarkup = Array.from(document.querySelectorAll('.diff-text-inner'))
      .filter((line) => !String(line.className).includes('color-fg-muted'))
      .flatMap((line) => Array.from(line.children).map((el) => el.tagName))
      .filter((tag) => tag !== 'BR').length;
    const regionText = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]'))
      .filter((region) =>
        /\\.fl[\\u200e\\u200f]*$/.test(
          (document.getElementById(region.getAttribute('aria-labelledby'))?.textContent || '').trim()))
      .map((region) => region.textContent || '').join('\\n');
    const legacyText = Array.from(document.querySelectorAll('.file.js-file[data-file-type=".fl"]'))
      .map((file) => file.textContent || '').join('\\n');
    return {
      hasFixture:
        /Hello from the diff fixture/.test(regionText) || /Hello from the diff fixture/.test(legacyText),
      plainMarkup,
    };
  `,
  );
  check(
    'commit: diff text contains the .fl fixture change',
    dom.hasFixture,
    dom.hasFixture ? 'found Hello from the diff fixture' : 'fixture text missing',
  );
  check('commit: no markup was inserted into plain diff lines', dom.plainMarkup === 0, String(dom.plainMarkup));
  await verifyPainted(send, context, 'commit diff', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', {
    exact: false,
  });
}

async function testCompare(send, context) {
  const stats = await waitForDiffLoad(send, context, URLS.compare);
  check(
    'compare: .fl diff is highlighted',
    stats.total >= 10 && stats.invalid === 0 && stats.collapsed === 0 && stats.nonText === 0,
    JSON.stringify(stats),
  );
  const surfaces = await surfaceCheck(send, context, 'diff');
  check(
    'compare: every range is inside a .fl file diff',
    surfaces.outside === 0 && surfaces.total === stats.total,
    JSON.stringify(surfaces),
  );
  const overlaps = await overlapCheck(send, context);
  check('compare: highlight ranges do not overlap', overlaps.overlaps === 0 && overlaps.multiNode === 0, JSON.stringify(overlaps));
  const dom = await evaluateJson(
    send,
    context,
    `
    const isLegacyFl = (file) => {
      const fileType = file.getAttribute('data-file-type');
      if (fileType !== null) return fileType === '.fl';
      return (file.getAttribute('data-tagsearch-path') || '').endsWith('.fl');
    };
    const isRegionFl = (region) =>
      /\\.fl[\\u200e\\u200f]*$/.test(
        (document.getElementById(region.getAttribute('aria-labelledby'))?.textContent || '').trim(),
      );
    let otherRanges = 0;
    for (const [, highlight] of CSS.highlights) {
      for (const range of highlight) {
        const el = range.startContainer.parentElement;
        if (!el) continue;
        const file = el.closest('.file.js-file');
        const region = el.closest('[role="region"][aria-labelledby]');
        if (file && !isLegacyFl(file)) otherRanges += 1;
        if (!file && region && !isRegionFl(region)) otherRanges += 1;
      }
    }
    const files = Array.from(document.querySelectorAll('.file.js-file')).filter(isLegacyFl);
    const cells = files.flatMap((file) => Array.from(file.querySelectorAll('td.blob-code.js-file-line')));
    const flRegions = Array.from(document.querySelectorAll('[role="region"][aria-labelledby]')).filter(
      (region) => Boolean(region.querySelector('.diff-text-inner')) && isRegionFl(region),
    );
    const reactLines = flRegions.flatMap((region) =>
      Array.from(region.querySelectorAll('.diff-text-inner')).filter(
        (line) => !line.classList.contains('color-fg-muted') && !line.closest('.diff-text-cell.hunk'),
      ),
    );
    const text = [...cells, ...reactLines].map((line) => line.textContent || '').join('\\n');
    return { otherRanges, lineCount: cells.length + reactLines.length, text };
  `,
  );
  check('compare: non-.fl file diffs are not highlighted', dom.otherRanges === 0, String(dom.otherRanges));
  check(
    'compare: diff text contains the .fl fixture change',
    dom.lineCount > 0 && dom.text.includes('Hello from the diff fixture'),
    `lines=${dom.lineCount}`,
  );
  await verifyPainted(send, context, 'compare diff', 'flick-gh-keyword', 'let', '--color-prettylights-syntax-keyword', {
    exact: false,
  });
}

async function testExcludedBlobs(send, context) {
  for (const [label, url, marker] of [
    ['.fln blob', URLS.fln, '.fln fixture'],
    ['.flick blob', URLS.flick, '.flick fixture'],
  ]) {
    await navigate(send, context, url);
    if (!(await waitForSelector(send, context, '.react-file-line', 45000))) {
      check(`${label}: page rendered code lines`, false, 'no .react-file-line');
      continue;
    }
    await delay(1600);
    const page = await evaluateJson(
      send,
      context,
      `
      let total = 0;
      for (const [name, highlight] of CSS.highlights) {
        if (name.startsWith('flick-gh-')) total += highlight.size;
      }
      return {
        total,
        path: location.pathname,
        text: Array.from(document.querySelectorAll('.react-file-line')).map((line) => line.textContent).join('\\n'),
      };
    `,
    );
    check(`${label}: no highlights`, page.total === 0, `ranges=${page.total}`);
    check(
      `${label}: GitHub still shows plain Flick code`,
      page.text.includes(marker) && (page.path.includes('.fln') || page.path.includes('.flick')),
      JSON.stringify({ path: page.path }),
    );
  }
}

async function testRaw(send, context) {
  await navigate(send, context, URLS.raw);
  await delay(1200);
  const page = await evaluateJson(
    send,
    context,
    `
    let total = 0;
    for (const [name, highlight] of CSS.highlights) {
      if (name.startsWith('flick-gh-')) total += highlight.size;
    }
    return { total, size: CSS.highlights.size, text: document.body.textContent || '' };
  `,
  );
  check(
    'raw.githubusercontent.com: no highlights',
    page.total === 0 && page.size === 0,
    JSON.stringify({ total: page.total, size: page.size }),
  );
  check(
    'raw.githubusercontent.com: raw Flick source is shown untouched',
    page.text.includes('module Examples.Demo') && page.text.includes('type Shape'),
    `chars=${page.text.length}`,
  );
}

async function testSearch(send, context) {
  await navigate(send, context, URLS.search);
  await waitFor(send, context, `location.pathname.startsWith('/search') && (document.body?.innerText || '').trim().length > 0`, 15000);
  await delay(1800);
  const page = await evaluateJson(
    send,
    context,
    `return { path: location.pathname, textLen: (document.body?.innerText || '').trim().length };`,
  );
  const stats = await waitForNoHighlights(send, context, 5000);
  check(
    'search page: rendered and has no highlights',
    page.path.startsWith('/search') && page.textLen > 0 && stats.total === 0 && stats.nameCount === 0,
    JSON.stringify({ page, stats }),
  );
}

async function main() {
  if (!FIREFOX) {
    console.error('FIREFOX_PATH is not set: point it at a Firefox 140+ executable (see README).');
    return 2;
  }
  if (!fs.existsSync(path.join(EXT, 'manifest.json'))) {
    console.error('dist/firefox/manifest.json is missing: run python3 scripts/package.py first.');
    return 2;
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'flick-firefox-'));
  let child;
  let ws;
  let send;
  let installedId;
  try {
    const connected = await connectFirefox(profile);
    child = connected.child;
    ws = connected.ws;
    send = connected.session.send;

    const session = await send('session.new', { capabilities: {} });
    console.log(`Firefox ${session.capabilities.browserVersion} (WebDriver BiDi)`);

    const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
    const geckoId = manifest.browser_specific_settings?.gecko?.id;
    const tree = await send('browsingContext.getTree', {});
    const context = tree.contexts[0]?.context;
    if (!context) throw new Error('Firefox has no initial browsing context');
    await send('browsingContext.setViewport', {
      context,
      viewport: { width: VIEW.width, height: VIEW.height },
      devicePixelRatio: 1,
    });

    const installed = await send('webExtension.install', {
      extensionData: { type: 'path', path: EXT },
    });
    installedId = installed.extension;
    console.log(`temporary add-on: ${installedId}`);
    check(
      'install returns the stable Gecko ID',
      Boolean(geckoId) && installedId === geckoId,
      `returned=${installedId}, manifest=${geckoId}`,
    );

    await testBlob(send, context);
    await testReadme(send, context);
    await testPullRequest(send, context);
    await testCommit(send, context);
    await testCompare(send, context);
    await testExcludedBlobs(send, context);
    await testRaw(send, context);
    await testSearch(send, context);
  } catch (error) {
    check('suite completed without a fatal error', false, String(error?.stack || error).slice(0, 1000));
  } finally {
    if (installedId && send) {
      try {
        await send('webExtension.uninstall', { extension: installedId }, 15000);
        check('temporary add-on uninstalled', true);
      } catch (error) {
        check('temporary add-on uninstalled', false, String(error.message).slice(0, 300));
      }
    }
    if (ws) {
      try {
        ws.close();
      } catch {}
    }
    if (child) {
      child.kill('SIGKILL');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(3000)]);
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    for (const result of failed) {
      console.log(`FAILED: ${result.name}${result.detail ? ` — ${result.detail}` : ''}`);
    }
    return 1;
  }
  console.log('OK: Firefox checks passed');
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
