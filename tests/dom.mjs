#!/usr/bin/env node
/**
 * Fast, zero-dependency offline DOM/bundle verification suite for Flick Syntax
 * for GitHub.
 *
 * Executes the real compiled `dist/flick-github-highlight.js` bundle and
 * `extension/start.js` inside an isolated lightweight DOM + CSS Custom
 * Highlight API + MutationObserver + Navigation harness using Node built-ins
 * only. Covers surface detection, word-diff spans, syntax-markup skipping,
 * per-piece single-node ranges, unified & split diff isolation, lexer DoS and
 * crash safety, per-surface error isolation, MutationObserver / WeakRef
 * dirty-checking / maxWait / Navigation API handling, and scope edge cases.
 *
 * Usage: node tests/dom.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = path.join(ROOT, 'dist/flick-github-highlight.js');
const START_PATH = path.join(ROOT, 'extension/start.js');

if (!fs.existsSync(BUNDLE_PATH)) {
  console.error('dist/flick-github-highlight.js is missing: run python3 scripts/package.py first.');
  process.exit(2);
}

const BUNDLE_SCRIPT = new vm.Script(fs.readFileSync(BUNDLE_PATH, 'utf8'), {
  filename: 'dist/flick-github-highlight.js',
});
const START_SCRIPT = new vm.Script(fs.readFileSync(START_PATH, 'utf8'), {
  filename: 'extension/start.js',
});

const ALLOWED_HIGHLIGHTS = new Set([
  'flick-gh-comment',
  'flick-gh-string',
  'flick-gh-constant',
  'flick-gh-keyword',
  'flick-gh-operator',
  'flick-gh-type',
  'flick-gh-function',
  'flick-gh-variable',
  'flick-gh-member',
  'flick-gh-label',
  'flick-gh-placeholder',
  'flick-gh-attribute',
]);

// --- Minimal CSS selector engine (matches all selectors used by Surfaces.fl) ---

function splitTopLevel(input, delimiter) {
  const parts = [];
  let start = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote && input[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth -= 1;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
    } else if (bracketDepth === 0 && parenDepth === 0 && ch === delimiter) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function splitDescendantParts(selector) {
  const parts = [];
  let start = -1;
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote && selector[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (start === -1) start = i;
    } else if (ch === '[') {
      bracketDepth += 1;
      if (start === -1) start = i;
    } else if (ch === ']') {
      bracketDepth -= 1;
    } else if (ch === '(') {
      parenDepth += 1;
      if (start === -1) start = i;
    } else if (ch === ')') {
      parenDepth -= 1;
    } else if (bracketDepth === 0 && parenDepth === 0 && /\s/.test(ch)) {
      if (start !== -1) {
        parts.push(selector.slice(start, i));
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  if (start !== -1) parts.push(selector.slice(start));
  return parts;
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let rest = compound.trim();
  if (!rest) return false;

  const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*|\*)/.exec(rest);
  if (tagMatch) {
    if (tagMatch[1] !== '*' && el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  while (rest.length > 0) {
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) throw new Error(`Unsupported class selector: ${compound}`);
      if (!el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) throw new Error(`Unsupported id selector: ${compound}`);
      if (el.getAttribute('id') !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([a-zA-Z0-9_-]+)(?:([\^*$|~]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (!m) throw new Error(`Unsupported attribute selector: ${compound}`);
      const attrName = m[1];
      const op = m[2] || null;
      const expected = m[3] ?? m[4] ?? m[5] ?? '';
      const actual = el.getAttribute(attrName);
      if (op === null) {
        if (actual === null) return false;
      } else if (actual === null) {
        return false;
      } else if (op === '=') {
        if (actual !== expected) return false;
      } else if (op === '^=') {
        if (!actual.startsWith(expected)) return false;
      } else if (op === '*=') {
        if (!actual.includes(expected)) return false;
      } else if (op === '$=') {
        if (!actual.endsWith(expected)) return false;
      } else if (op === '~=') {
        if (!actual.split(/\s+/).includes(expected)) return false;
      } else if (op === '|=') {
        if (actual !== expected && !actual.startsWith(`${expected}-`)) return false;
      }
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(':not(')) {
      let depth = 0;
      let end = -1;
      for (let i = 4; i < rest.length; i += 1) {
        if (rest[i] === '(') depth += 1;
        else if (rest[i] === ')') {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end === -1) throw new Error(`Unclosed :not() in selector: ${compound}`);
      const inner = rest.slice(5, end);
      if (matchesSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else {
      throw new Error(`Unsupported CSS selector token in ${JSON.stringify(compound)}: ${rest}`);
    }
  }
  return true;
}

function matchesComplex(el, selector) {
  const parts = splitDescendantParts(selector.trim());
  if (parts.length === 0) return false;
  if (!matchesCompound(el, parts[parts.length - 1])) return false;
  let ancestor = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (ancestor && !matchesCompound(ancestor, parts[i])) {
      ancestor = ancestor.parentElement;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

function matchesSelector(el, selectorList) {
  for (const part of splitTopLevel(selectorList, ',')) {
    const trimmed = part.trim();
    if (trimmed && matchesComplex(el, trimmed)) return true;
  }
  return false;
}

// --- Lightweight fake DOM, Highlight API, Observer, Navigation & Clock ---

function createEnv({
  pathname = '/',
  highlightSupported = true,
  missingHighlightRegistry = false,
  withNavigation = true,
  onSetStart = null,
} = {}) {
  const clock = {
    now: 1_700_000_000_000,
    nextId: 1,
    timers: new Map(),
  };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clock.now);
      else super(...args);
    }
    static now() {
      return clock.now;
    }
  }

  function fakeSetTimeout(fn, delay = 0) {
    const id = clock.nextId;
    clock.nextId += 1;
    const ms = Math.max(0, Number(delay) || 0);
    clock.timers.set(id, { at: clock.now + ms, fn });
    return id;
  }

  function fakeClearTimeout(id) {
    clock.timers.delete(id);
  }

  function advance(ms) {
    const target = clock.now + ms;
    while (true) {
      let nextId = null;
      let nextEntry = null;
      for (const [id, entry] of clock.timers) {
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at || (entry.at === nextEntry.at && id < nextId))) {
          nextId = id;
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      clock.timers.delete(nextId);
      clock.now = nextEntry.at;
      nextEntry.fn();
    }
    clock.now = target;
  }

  function pendingTimerCount() {
    return clock.timers.size;
  }

  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this._callback = callback;
      this._entry = null;
    }
    observe(target, options) {
      this.disconnect();
      this._entry = { observer: this, callback: this._callback, target, options };
      observers.push(this._entry);
    }
    disconnect() {
      if (!this._entry) return;
      const idx = observers.indexOf(this._entry);
      if (idx !== -1) observers.splice(idx, 1);
      this._entry = null;
    }
  }

  function emitMutations(records) {
    for (const entry of [...observers]) {
      entry.callback(records, entry.observer);
    }
  }

  class FakeEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      const list = this._listeners.get(type) || [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      const type = typeof event === 'string' ? event : event.type;
      const ev = typeof event === 'string' ? { type } : event;
      for (const fn of [...(this._listeners.get(type) || [])]) {
        fn(ev);
      }
      return true;
    }
  }

  class FakeNode {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class FakeText extends FakeNode {
    constructor(ownerDocument, value) {
      super(ownerDocument);
      this.nodeType = 3;
      this._value = String(value);
    }
    get nodeValue() {
      return this._value;
    }
    set nodeValue(val) {
      this._value = String(val);
    }
    get textContent() {
      return this._value;
    }
    set textContent(val) {
      this._value = String(val);
    }
  }

  class FakeElement extends FakeNode {
    constructor(ownerDocument, tagName, attrs = {}) {
      super(ownerDocument);
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this._attrs = new Map();
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) this._attrs.set(k, String(v));
      }
      this.classList = {
        contains: (name) => {
          const raw = this._attrs.get('class');
          if (!raw) return false;
          return raw.split(/\s+/).includes(name);
        },
        add: (...names) => {
          const set = new Set((this._attrs.get('class') || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this._attrs.set('class', [...set].join(' '));
        },
        remove: (...names) => {
          const set = new Set((this._attrs.get('class') || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this._attrs.set('class', [...set].join(' '));
        },
      };
    }
    getAttribute(name) {
      return this._attrs.has(name) ? this._attrs.get(name) : null;
    }
    setAttribute(name, value) {
      this._attrs.set(name, String(value));
    }
    removeAttribute(name) {
      this._attrs.delete(name);
    }
    get textContent() {
      let out = '';
      for (const child of this.childNodes) out += child.textContent;
      return out;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx === -1) throw new Error('Child not found');
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this.childNodes.indexOf(oldChild);
      if (idx === -1) throw new Error('Old child not found');
      if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
      this.childNodes[idx] = newChild;
      newChild.parentNode = this;
      oldChild.parentNode = null;
      return oldChild;
    }
    matches(selector) {
      return matchesSelector(this, selector);
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const matched = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) matched.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return matched;
    }
    querySelector(selector) {
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) return child;
            const found = walk(child);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(this);
    }
  }

  class FakeRange {
    constructor() {
      this.startContainer = null;
      this.startOffset = 0;
      this.endContainer = null;
      this.endOffset = 0;
    }
    setStart(node, offset) {
      if (onSetStart) onSetStart(node, offset, this);
      if (node.nodeType === 3) {
        if (!Number.isInteger(offset) || offset < 0 || offset > node.nodeValue.length) {
          throw new RangeError(`Invalid startOffset ${offset} for length ${node.nodeValue.length}`);
        }
      }
      this.startContainer = node;
      this.startOffset = offset;
    }
    setEnd(node, offset) {
      if (node.nodeType === 3) {
        if (!Number.isInteger(offset) || offset < 0 || offset > node.nodeValue.length) {
          throw new RangeError(`Invalid endOffset ${offset} for length ${node.nodeValue.length}`);
        }
      }
      this.endContainer = node;
      this.endOffset = offset;
    }
    get collapsed() {
      return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    }
    toString() {
      if (this.startContainer === this.endContainer && this.startContainer?.nodeType === 3) {
        return this.startContainer.nodeValue.slice(this.startOffset, this.endOffset);
      }
      return '';
    }
  }

  class FakeHighlight extends Set {}

  class FakeHighlightRegistry extends Map {
    constructor() {
      super();
      this.setCalls = 0;
      this.deleteCalls = 0;
    }
    set(key, value) {
      this.setCalls += 1;
      return super.set(key, value);
    }
    delete(key) {
      this.deleteCalls += 1;
      return super.delete(key);
    }
    resetCounts() {
      this.setCalls = 0;
      this.deleteCalls = 0;
    }
  }

  const document = {
    documentElement: null,
    body: null,
    createElement(tag, attrs = {}) {
      return new FakeElement(document, tag, attrs);
    },
    createTextNode(value) {
      return new FakeText(document, value);
    },
    createRange() {
      return new FakeRange();
    },
    querySelectorAll(selector) {
      const results = [];
      if (this.documentElement.matches(selector)) results.push(this.documentElement);
      return results.concat(this.documentElement.querySelectorAll(selector));
    },
    querySelector(selector) {
      if (this.documentElement.matches(selector)) return this.documentElement;
      return this.documentElement.querySelector(selector);
    },
    getElementById(id) {
      const walk = (node) => {
        if (node.nodeType === 1 && node.getAttribute('id') === id) return node;
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            const found = walk(child);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(this.documentElement);
    },
  };
  document.documentElement = new FakeElement(document, 'html');
  document.body = new FakeElement(document, 'body');
  document.documentElement.appendChild(document.body);

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag, attrs);
    for (const child of children.flat()) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function text(value) {
    return document.createTextNode(value);
  }

  const windowTarget = new FakeEventTarget();
  const navigationTarget = withNavigation ? new FakeEventTarget() : undefined;
  const location = { pathname };
  const highlights = new FakeHighlightRegistry();

  const sandbox = {
    document,
    location,
    MutationObserver: FakeMutationObserver,
    Date: FakeDate,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    addEventListener: (type, fn) => windowTarget.addEventListener(type, fn),
    removeEventListener: (type, fn) => windowTarget.removeEventListener(type, fn),
    dispatchEvent: (ev) => windowTarget.dispatchEvent(ev),
    navigation: navigationTarget,
    TextEncoder,
    TextDecoder,
    console,
  };

  if (highlightSupported && !missingHighlightRegistry) {
    sandbox.Highlight = FakeHighlight;
    sandbox.HighlightRegistry = FakeHighlightRegistry;
    sandbox.CSS = { highlights };
  } else if (missingHighlightRegistry) {
    sandbox.Highlight = FakeHighlight;
    sandbox.CSS = { highlights: new Map() };
  }

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);

  function boot() {
    BUNDLE_SCRIPT.runInContext(ctx);
    START_SCRIPT.runInContext(ctx);
  }

  function runStartAgain() {
    START_SCRIPT.runInContext(ctx);
  }

  function inspectRanges() {
    const perNode = new Map();
    let total = 0;
    let invalid = 0;
    let collapsed = 0;
    let nonText = 0;
    let multiNode = 0;
    const foreignNames = [];
    const counts = {};

    for (const [name, highlight] of highlights) {
      if (!ALLOWED_HIGHLIGHTS.has(name)) foreignNames.push(name);
      counts[name] = highlight.size;
      for (const range of highlight) {
        total += 1;
        if (!range.startContainer?.isConnected || !range.endContainer?.isConnected) invalid += 1;
        if (range.collapsed) collapsed += 1;
        if (range.startContainer?.nodeType !== 3 || range.endContainer?.nodeType !== 3) nonText += 1;
        if (range.startContainer === range.endContainer && range.startContainer?.nodeType === 3) {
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

    return { total, invalid, collapsed, nonText, multiNode, overlaps, foreignNames, counts };
  }

  function tokens(highlightName) {
    const hl = highlights.get(highlightName);
    if (!hl) return [];
    return [...hl].map((r) => ({
      text: r.toString(),
      node: r.startContainer,
      start: r.startOffset,
      end: r.endOffset,
    }));
  }

  function assertHealthy(label) {
    const stats = inspectRanges();
    assert.deepEqual(stats.foreignNames, [], `${label}: unexpected highlight names`);
    assert.equal(stats.invalid, 0, `${label}: disconnected range endpoints`);
    assert.equal(stats.collapsed, 0, `${label}: collapsed ranges`);
    assert.equal(stats.nonText, 0, `${label}: non-text range endpoints`);
    assert.equal(stats.multiNode, 0, `${label}: multi-node ranges`);
    assert.equal(stats.overlaps, 0, `${label}: overlapping ranges`);
    return stats;
  }

  return {
    sandbox,
    document,
    body: document.body,
    location,
    highlights,
    navigation: navigationTarget,
    el,
    text,
    boot,
    runStartAgain,
    advance,
    pendingTimerCount,
    emitMutations,
    inspectRanges,
    tokens,
    assertHealthy,
  };
}

// --- Test runner ---

const suiteStart = performance.now();
let passed = 0;
let failed = 0;

function test(name, fn) {
  const started = performance.now();
  try {
    fn();
    const elapsed = (performance.now() - started).toFixed(1);
    console.log(`PASS ${name} (${elapsed}ms)`);
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}

// 1. Word-diff <span class="x x-first x-last"> inside modified React & legacy diffs
test('word-diff <span class="x"> highlighted in React diff and legacy diff', () => {
  // React diff with intra-line word-diff emphasis and split identifier across text nodes.
  {
    const env = createEnv({ pathname: '/org/repo/commit/abc123' });
    const { el, body } = env;
    const countText = env.text('count');
    const splitPrefix = env.text('val');
    const splitSuffix = env.text('ue');

    body.appendChild(
      el(
        'div',
        { role: 'region', 'aria-labelledby': 'hdr-1' },
        el('h3', { id: 'hdr-1' }, 'src/app.fl'),
        el('div', { class: 'diff-text-cell hunk' }, '@@ -1,2 +1,2 @@'),
        el(
          'code',
          { class: 'deletion' },
          el('div', { class: 'diff-text-inner' }, 'let ', el('span', { class: 'x x-first x-last' }, 'total'), ' = 1'),
        ),
        el(
          'code',
          { class: 'addition' },
          el('div', { class: 'diff-text-inner' }, 'let ', el('span', { class: 'x x-first x-last' }, countText), ' = 42'),
        ),
        el(
          'code',
          { class: 'addition' },
          el('div', { class: 'diff-text-inner' }, 'let ', el('span', { class: 'x x-first x-last' }, splitPrefix), splitSuffix, ' = true'),
        ),
      ),
    );

    env.boot();
    const stats = env.assertHealthy('react word-diff');
    assert.ok(stats.total > 0);
    const fns = env.tokens('flick-gh-function');
    assert.ok(fns.some((t) => t.text === 'total'), 'deleted word-diff identifier highlighted');
    assert.ok(fns.some((t) => t.text === 'count' && t.node === countText), 'added word-diff identifier highlighted on exact text node');
    assert.ok(fns.some((t) => t.text === 'val' && t.node === splitPrefix), 'split identifier prefix piece highlighted');
    assert.ok(fns.some((t) => t.text === 'ue' && t.node === splitSuffix), 'split identifier suffix piece highlighted');
    const kws = env.tokens('flick-gh-keyword').map((t) => t.text);
    assert.equal(kws.filter((t) => t === 'let').length, 3);
    const consts = env.tokens('flick-gh-constant').map((t) => t.text);
    assert.ok(consts.includes('42') && consts.includes('true'));
  }

  // Legacy diff with word-diff <span class="x"> AND data-tagsearch-path fallback.
  {
    const env = createEnv({ pathname: '/org/repo/pull/1/files' });
    const { el, body } = env;
    const answerText = env.text('answer');

    body.appendChild(
      el(
        'div',
        { class: 'file js-file', 'data-tagsearch-path': 'examples/demo.fl' },
        el(
          'table',
          {},
          el(
            'tr',
            { 'data-hunk': 'h1' },
            el(
              'td',
              { class: 'blob-code js-file-line blob-code-addition' },
              el('span', { class: 'blob-code-inner' }, 'let ', el('span', { class: 'x x-first x-last' }, answerText), ' = 99'),
            ),
          ),
        ),
      ),
    );

    env.boot();
    const stats = env.assertHealthy('legacy word-diff');
    assert.ok(stats.total > 0);
    assert.ok(env.tokens('flick-gh-keyword').some((t) => t.text === 'let'));
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'answer' && t.node === answerText));
    assert.ok(env.tokens('flick-gh-constant').some((t) => t.text === '99'));
  }
});

// 2. Syntax-highlighted (<span class="pl-*">) .fl blob, React diff, legacy diff & Markdown skipped
test('syntax-highlighted (pl-*) blob, React diff, legacy diff, and styled Markdown skipped', () => {
  // Blob with leading pl-k and secondary class "token pl-k"
  for (const cls of ['pl-k', 'token pl-k']) {
    const env = createEnv({ pathname: '/org/repo/blob/main/demo.fl' });
    const { el, body } = env;
    body.appendChild(el('div', { class: 'react-file-line' }, el('span', { class: cls }, 'let'), ' x = 1'));
    env.boot();
    assert.equal(env.inspectRanges().total, 0, `blob with class="${cls}" must be skipped`);
  }

  // React diff with pl-k
  {
    const env = createEnv({ pathname: '/org/repo/commit/abc123' });
    const { el, body } = env;
    body.appendChild(
      el(
        'div',
        { role: 'region', 'aria-labelledby': 'h-pl' },
        el('h3', { id: 'h-pl' }, 'demo.fl'),
        el('code', { class: 'addition' }, el('div', { class: 'diff-text-inner' }, el('span', { class: 'pl-k' }, 'let'), ' x = 1')),
      ),
    );
    env.boot();
    assert.equal(env.inspectRanges().total, 0, 'React diff with pl-k must be skipped');
  }

  // Legacy diff with pl-k
  {
    const env = createEnv({ pathname: '/org/repo/pull/1/files' });
    const { el, body } = env;
    body.appendChild(
      el(
        'div',
        { class: 'file js-file', 'data-file-type': '.fl' },
        el(
          'table',
          {},
          el(
            'tr',
            { 'data-hunk': 'h1' },
            el('td', { class: 'blob-code js-file-line' }, el('span', { class: 'blob-code-inner' }, el('span', { class: 'pl-k' }, 'let'), ' x = 1')),
          ),
        ),
      ),
    );
    env.boot();
    assert.equal(env.inspectRanges().total, 0, 'Legacy diff with pl-k must be skipped');
  }

  // Styled Markdown vs plain Markdown
  {
    const env = createEnv({ pathname: '/org/repo' });
    const { el, body } = env;
    body.appendChild(el('pre', { lang: 'flick' }, el('code', {}, el('span', { class: 'pl-k' }, 'let'), ' skipped = 1')));
    body.appendChild(el('pre', { lang: 'flick' }, el('code', {}, 'let plain_ok = 2')));
    env.boot();
    env.assertHealthy('markdown plain vs styled');
    const fns = env.tokens('flick-gh-function').map((t) => t.text);
    assert.deepEqual(fns, ['plain_ok']);
  }
});

// 3. Per-piece single-node ranges for multi-line comments/strings and unterminated tokens before empty lines
test('per-piece single-node ranges (multiNode === 0) for multi-line and unterminated tokens before empty lines', () => {
  // Multi-line block comment, multi-line triple string, and UTF-16 emoji offsets
  {
    const env = createEnv({ pathname: '/org/repo/blob/main/multi.fl' });
    const { el, body } = env;
    const lines = [
      '/* block line 1 🚀',
      '   block line 2',
      '   block line 3 */',
      'let msg = """',
      'hello 🔥 world',
      '"""',
      'let after = 7',
    ];
    for (const line of lines) {
      body.appendChild(el('div', { class: 'react-file-line' }, line));
    }
    env.boot();
    env.assertHealthy('multi-line comments & strings');
    const comments = env.tokens('flick-gh-comment').map((t) => t.text);
    assert.deepEqual(comments, ['/* block line 1 🚀', '   block line 2', '   block line 3 */']);
    const strings = env.tokens('flick-gh-string').map((t) => t.text);
    assert.deepEqual(strings, ['"""', 'hello 🔥 world', '"""']);
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'after'));
  }

  // Unterminated /*, """, and r" before trailing empty lines
  for (const [label, codeLine, expectedBucket] of [
    ['unterminated block comment', '/* open forever', 'flick-gh-comment'],
    ['unterminated triple string', 'let s = """unterminated', 'flick-gh-string'],
    ['unterminated raw string', 'let r = r"raw unterminated', 'flick-gh-string'],
  ]) {
    const env = createEnv({ pathname: '/org/repo/blob/main/unterm.fl' });
    const { el, body } = env;
    body.appendChild(el('div', { class: 'react-file-line' }, codeLine));
    body.appendChild(el('div', { class: 'react-file-line' }, ''));
    body.appendChild(el('div', { class: 'react-file-line' }, ''));
    env.boot();
    env.assertHealthy(label);
    const bucketTokens = env.tokens(expectedBucket).map((t) => t.text);
    assert.ok(bucketTokens.length >= 1, `${label}: expected token in ${expectedBucket}`);
    assert.ok(bucketTokens.some((t) => codeLine.includes(t)), `${label}: matched text on source line`);
  }
});

// 4. React Split Diff and Legacy Split Diff column isolation
test('React Split Diff and Legacy Split Diff keep columns isolated and continuous per side', () => {
  // React Split Diff (.left-side-diff-cell / .right-side-diff-cell)
  {
    const env = createEnv({ pathname: '/org/repo/commit/split1' });
    const { el, body } = env;

    const splitRow = (leftText, leftKind, rightText, rightKind) => {
      const wrap = (text, kind) => {
        if (text === null) return el('td', { class: kind === 'left' ? 'left-side-diff-cell' : 'right-side-diff-cell' });
        const codeCls = kind === 'deletion' ? 'deletion' : kind === 'addition' ? 'addition' : '';
        return el('code', codeCls ? { class: codeCls } : {}, el('div', { class: 'diff-text-inner' }, text));
      };
      return el(
        'tr',
        {},
        el('td', { class: 'left-side-diff-cell' }, wrap(leftText, leftKind)),
        el('td', { class: 'right-side-diff-cell' }, wrap(rightText, rightKind)),
      );
    };

    const leftBodyText = env.text('inside_triple');
    const rightBodyText = env.text('inside_triple');
    const leftCommentClose = env.text('end left */');
    const rightCodeLine = env.text('let still_code = 4');

    body.appendChild(
      el(
        'div',
        { role: 'region', 'aria-labelledby': 'split-hdr' },
        el('h3', { id: 'split-hdr' }, 'src/split.fl'),
        el('div', { class: 'diff-text-cell hunk' }, '@@ -1,7 +1,7 @@'),
        el(
          'table',
          {},
          splitRow('let s = """', 'context', 'let s = """', 'context'),
          el(
            'tr',
            {},
            el('td', { class: 'left-side-diff-cell' }, el('code', {}, el('div', { class: 'diff-text-inner' }, leftBodyText))),
            el('td', { class: 'right-side-diff-cell' }, el('code', {}, el('div', { class: 'diff-text-inner' }, rightBodyText))),
          ),
          splitRow('"""', 'context', '"""', 'context'),
          splitRow('let old_x = 1', 'deletion', 'let new_x = 2', 'addition'),
          splitRow('/* left comment', 'deletion', 'let after_right = 3', 'addition'),
          el(
            'tr',
            {},
            el('td', { class: 'left-side-diff-cell' }, el('code', { class: 'deletion' }, el('div', { class: 'diff-text-inner' }, leftCommentClose))),
            el('td', { class: 'right-side-diff-cell' }, el('code', { class: 'addition' }, el('div', { class: 'diff-text-inner' }, rightCodeLine))),
          ),
          splitRow('let done = true', 'context', 'let done = true', 'context'),
        ),
      ),
    );

    env.boot();
    env.assertHealthy('react split diff');

    const strings = env.tokens('flick-gh-string');
    assert.ok(strings.some((t) => t.node === leftBodyText && t.text === 'inside_triple'), 'left triple-string body highlighted');
    assert.ok(strings.some((t) => t.node === rightBodyText && t.text === 'inside_triple'), 'right triple-string body highlighted (no inversion)');

    const comments = env.tokens('flick-gh-comment');
    assert.ok(comments.some((t) => t.node === leftCommentClose && t.text === 'end left */'), 'left modified block comment stays continuous');

    const fns = env.tokens('flick-gh-function');
    assert.ok(fns.some((t) => t.text === 'old_x'), 'left deletion binding highlighted');
    assert.ok(fns.some((t) => t.text === 'new_x'), 'right addition binding highlighted');
    assert.ok(fns.some((t) => t.text === 'after_right'), 'right addition not swallowed by left comment');
    assert.ok(fns.some((t) => t.node === rightCodeLine && t.text === 'still_code'), 'right row 6 remains code');
    assert.equal(fns.filter((t) => t.text === 'done').length, 2, 'trailing context highlighted on both sides');
  }

  // Legacy Split Diff (table.file-diff-split + data-split-side & fallback without data-split-side)
  for (const withSplitSideAttr of [true, false]) {
    const env = createEnv({ pathname: '/org/repo/pull/2/files?diff=split' });
    const { el, body } = env;

    const leftTripleBody = env.text('legacy_triple');
    const rightTripleBody = env.text('legacy_triple');
    const leftCommentLine2 = env.text('still comment */');
    const rightAdditionLine2 = env.text('let right_ok = 8');

    const cell = (side, extraClass, contentNode) => {
      const attrs = { class: `blob-code js-file-line${extraClass ? ` ${extraClass}` : ''}` };
      if (withSplitSideAttr) attrs['data-split-side'] = side;
      return el('td', attrs, el('span', { class: 'blob-code-inner' }, contentNode));
    };

    body.appendChild(
      el(
        'div',
        { class: 'file js-file', 'data-file-type': '.fl' },
        el(
          'table',
          { class: 'file-diff-split' },
          el('tr', { 'data-hunk': 'h1' }, cell('left', '', 'let s = """'), cell('right', '', 'let s = """')),
          el('tr', { 'data-hunk': 'h1' }, cell('left', '', leftTripleBody), cell('right', '', rightTripleBody)),
          el('tr', { 'data-hunk': 'h1' }, cell('left', '', '"""'), cell('right', '', '"""')),
          el('tr', { 'data-hunk': 'h1' }, cell('left', 'blob-code-deletion', '/* left start'), cell('right', 'blob-code-addition', 'let right_a = 1')),
          el('tr', { 'data-hunk': 'h1' }, cell('left', 'blob-code-deletion', leftCommentLine2), cell('right', 'blob-code-addition', rightAdditionLine2)),
          el('tr', { 'data-hunk': 'h1' }, el('td', { class: 'blob-code js-file-line blob-code-empty' }), cell('right', 'blob-code-addition', 'let extra_right = 9')),
          el('tr', { 'data-hunk': 'h1' }, cell('left', '', 'let finish = false'), cell('right', '', 'let finish = false')),
        ),
      ),
    );

    env.boot();
    env.assertHealthy(`legacy split diff (attr=${withSplitSideAttr})`);

    const strings = env.tokens('flick-gh-string');
    assert.ok(strings.some((t) => t.node === leftTripleBody && t.text === 'legacy_triple'));
    assert.ok(strings.some((t) => t.node === rightTripleBody && t.text === 'legacy_triple'));

    const comments = env.tokens('flick-gh-comment');
    assert.ok(comments.some((t) => t.node === leftCommentLine2 && t.text === 'still comment */'));

    const fns = env.tokens('flick-gh-function');
    assert.ok(fns.some((t) => t.text === 'right_a'));
    assert.ok(fns.some((t) => t.node === rightAdditionLine2 && t.text === 'right_ok'));
    assert.ok(fns.some((t) => t.text === 'extra_right'));
    assert.equal(fns.filter((t) => t.text === 'finish').length, 2);
  }
});

// 5. Unified Diff deletion -> context isolation
test('Unified Diff isolates deletion -> context so deleted /* never swallows context code', () => {
  // React unified diff
  {
    const env = createEnv({ pathname: '/org/repo/commit/uni1' });
    const { el, body } = env;
    body.appendChild(
      el(
        'div',
        { role: 'region', 'aria-labelledby': 'u-hdr' },
        el('h3', { id: 'u-hdr' }, 'src/unified.fl'),
        el('div', { class: 'diff-text-cell hunk' }, '@@ -1,3 +1,2 @@'),
        el('code', { class: 'deletion' }, el('div', { class: 'diff-text-inner' }, '/* deleted unclosed comment')),
        el('code', {}, el('div', { class: 'diff-text-inner' }, 'let alive = 42')),
        el('code', {}, el('div', { class: 'diff-text-inner' }, 'let ok () = alive')),
      ),
    );
    env.boot();
    env.assertHealthy('react unified deletion->context');
    assert.ok(env.tokens('flick-gh-comment').some((t) => t.text === '/* deleted unclosed comment'));
    assert.equal(env.tokens('flick-gh-keyword').filter((t) => t.text === 'let').length, 2);
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'alive'));
    assert.ok(env.tokens('flick-gh-variable').some((t) => t.text === 'alive'));
    assert.ok(env.tokens('flick-gh-constant').some((t) => t.text === '42'));
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'ok'));
  }

  // Legacy unified diff
  {
    const env = createEnv({ pathname: '/org/repo/pull/3/files' });
    const { el, body } = env;
    body.appendChild(
      el(
        'div',
        { class: 'file js-file', 'data-file-type': '.fl' },
        el(
          'table',
          {},
          el('tr', { 'data-hunk': 'h1' }, el('td', { class: 'blob-code js-file-line blob-code-deletion' }, el('span', { class: 'blob-code-inner' }, '/* old open'))),
          el('tr', { 'data-hunk': 'h1' }, el('td', { class: 'blob-code js-file-line' }, el('span', { class: 'blob-code-inner' }, 'let intact = 123'))),
        ),
      ),
    );
    env.boot();
    env.assertHealthy('legacy unified deletion->context');
    assert.ok(env.tokens('flick-gh-comment').some((t) => t.text === '/* old open'));
    assert.ok(env.tokens('flick-gh-keyword').some((t) => t.text === 'let'));
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'intact'));
    assert.ok(env.tokens('flick-gh-constant').some((t) => t.text === '123'));
  }
});

// 6. Lexer DoS & crash safety
test('lexer handles nested interpolation (depth 22 & 40), 4000 unbalanced "\\{", and 8000 identifiers fast', () => {
  // Nested interpolation depth=22 and depth=40 (< 100 ms each)
  for (const depth of [22, 40]) {
    const code = `let nested = "${'\\{"'.repeat(depth)}1${'"}"'.repeat(depth)}`;
    const env = createEnv({ pathname: '/org/repo/blob/main/interp.fl' });
    env.body.appendChild(env.el('div', { class: 'react-file-line' }, code));
    const started = performance.now();
    env.boot();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 100, `depth=${depth} took ${elapsed.toFixed(1)}ms (expected < 100ms)`);
    env.assertHealthy(`nested interpolation depth=${depth}`);
    assert.ok(env.tokens('flick-gh-keyword').some((t) => t.text === 'let'));
  }

  // Unbalanced "\{ x 4000 (no throw)
  {
    const code = '"\\{'.repeat(4000);
    const env = createEnv({ pathname: '/org/repo/blob/main/unbalanced.fl' });
    env.body.appendChild(env.el('div', { class: 'react-file-line' }, code));
    const started = performance.now();
    env.boot();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `unbalanced "\\{" x 4000 took ${elapsed.toFixed(1)}ms (expected < 250ms)`);
    env.assertHealthy('unbalanced interpolation x4000');
  }

  // Long single line with 8,000 identifiers (< 250 ms)
  {
    const idents = [];
    for (let i = 0; i < 8000; i += 1) idents.push(`v${i}`);
    const code = `let sum = ${idents.join(' + ')}`;
    const env = createEnv({ pathname: '/org/repo/blob/main/long.fl' });
    env.body.appendChild(env.el('div', { class: 'react-file-line' }, code));
    const started = performance.now();
    env.boot();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `8000 identifiers took ${elapsed.toFixed(1)}ms (expected < 250ms)`);
    env.assertHealthy('8000 identifiers single line');
    assert.ok(env.tokens('flick-gh-variable').length >= 8000);
  }
});

// 7. Per-surface error isolation
test('per-surface error isolation keeps healthy surfaces highlighted with 0 leaked partial ranges', () => {
  let badNode = null;
  let badRangeCount = 0;

  const env = createEnv({
    pathname: '/org/repo',
    onSetStart(node) {
      if (node === badNode) {
        badRangeCount += 1;
        if (badRangeCount === 2) {
          throw new Error('simulated mid-surface Range failure');
        }
      }
    },
  });
  const { el, body } = env;
  badNode = env.text('let broken_one = 1\nlet broken_two = 2');
  const goodNode = env.text('let healthy = 99');

  body.appendChild(el('pre', { lang: 'flick' }, el('code', {}, badNode)));
  body.appendChild(el('pre', { lang: 'flick' }, el('code', {}, goodNode)));

  env.boot();
  env.assertHealthy('per-surface error isolation');

  // Verify 0 ranges leaked from the failing surface
  for (const [, hl] of env.highlights) {
    for (const range of hl) {
      assert.notEqual(range.startContainer, badNode, 'failing surface must not leak partial ranges');
    }
  }
  // Verify healthy surface IS highlighted cleanly
  assert.ok(env.tokens('flick-gh-keyword').some((t) => t.node === goodNode && t.text === 'let'));
  assert.ok(env.tokens('flick-gh-function').some((t) => t.node === goodNode && t.text === 'healthy'));
  assert.ok(env.tokens('flick-gh-constant').some((t) => t.node === goodNode && t.text === '99'));
});

// 8. Observer filtering, WeakRef dirty-checking, clone rebuild, maxWait, navigatesuccess, and empty delete skip
test('observer filtering, WeakRef dirty-check, clone rebuild, maxWait, navigatesuccess, and zero-delete non-Flick', () => {
  // 8a. Unrelated DOM mutations schedule 0 rescans; replacing .react-file-line with clone rebuilds fresh ranges
  {
    const env = createEnv({ pathname: '/org/repo/blob/main/demo.fl' });
    const { el, body } = env;
    const container = el('div', { class: 'blob-wrapper' });
    const oldText = env.text('let alpha = 1');
    const oldLine = el('div', { class: 'react-file-line' }, oldText);
    container.appendChild(oldLine);
    body.appendChild(container);

    env.boot();
    env.assertHealthy('observer initial blob');
    assert.ok(env.tokens('flick-gh-function').some((t) => t.node === oldText));

    env.highlights.resetCounts();

    // Unrelated childList mutation
    const hovercard = el('div', { class: 'hovercard' }, el('span', {}, 'tooltip'));
    body.appendChild(hovercard);
    env.emitMutations([{ type: 'childList', target: body, addedNodes: [hovercard], removedNodes: [] }]);
    assert.equal(env.pendingTimerCount(), 0, 'unrelated childList mutation must schedule 0 timers');

    // Unrelated characterData mutation
    const unrelatedText = hovercard.childNodes[0].childNodes[0];
    unrelatedText.nodeValue = 'updated tooltip';
    env.emitMutations([{ type: 'characterData', target: unrelatedText, addedNodes: [], removedNodes: [] }]);
    assert.equal(env.pendingTimerCount(), 0, 'unrelated characterData mutation must schedule 0 timers');
    assert.equal(env.highlights.setCalls, 0);
    assert.equal(env.highlights.deleteCalls, 0);

    // Replace .react-file-line with an identical-text clone -> WeakRef identity changes -> rebuilds fresh ranges
    const newText = env.text('let alpha = 1');
    const newLine = el('div', { class: 'react-file-line' }, newText);
    container.replaceChild(newLine, oldLine);
    env.emitMutations([{ type: 'childList', target: container, addedNodes: [newLine], removedNodes: [oldLine] }]);
    assert.equal(env.pendingTimerCount(), 1, 'relevant replacement schedules a timer');

    env.advance(150);
    assert.ok(env.highlights.setCalls > 0, 'cloned line triggers highlight rebuild');
    env.assertHealthy('observer after clone replacement');
    assert.ok(env.tokens('flick-gh-function').some((t) => t.node === newText), 'ranges point to new cloned text node');
    assert.ok(!env.tokens('flick-gh-function').some((t) => t.node === oldText), 'old detached text node is gone');

    // maxWait debounce cap: continuous mutations every 50ms must flush by 500ms
    env.highlights.resetCounts();
    let flushedAt = -1;
    for (let step = 1; step <= 11; step += 1) {
      newText.nodeValue = `let alpha = ${step}`;
      env.emitMutations([{ type: 'characterData', target: newText, addedNodes: [], removedNodes: [] }]);
      env.advance(50);
      if (flushedAt === -1 && env.highlights.setCalls > 0) flushedAt = step * 50;
    }
    assert.ok(flushedAt > 0 && flushedAt <= 550, `continuous mutations flushed via maxWait (flushedAt=${flushedAt}ms)`);
  }

  // 8b. Unchanged diff-region mutation skips rebuild via WeakRef dirty-check; navigatesuccess forces rebuild
  {
    const env = createEnv({ pathname: '/org/repo/commit/abc' });
    const { el, body } = env;
    const region = el(
      'div',
      { role: 'region', 'aria-labelledby': 'r-hdr' },
      el('h3', { id: 'r-hdr' }, 'src/demo.fl'),
      el('code', { class: 'addition' }, el('div', { class: 'diff-text-inner' }, 'let same = 1')),
    );
    body.appendChild(region);

    env.boot();
    env.assertHealthy('diff region initial');
    env.highlights.resetCounts();

    // Mutate inside diff region without changing the code text nodes
    const badge = el('span', { class: 'comment-badge' }, '0');
    region.appendChild(badge);
    env.emitMutations([{ type: 'childList', target: region, addedNodes: [badge], removedNodes: [] }]);
    assert.equal(env.pendingTimerCount(), 1, 'diff-region mutation schedules check');
    env.advance(150);
    assert.equal(env.highlights.setCalls, 0, 'unchanged diff-region skips Highlight.apply via WeakRef snapshot');
    assert.equal(env.highlights.deleteCalls, 0);

    // navigatesuccess forces a rescan even when DOM is unchanged
    env.navigation.dispatchEvent('navigatesuccess');
    assert.equal(env.pendingTimerCount(), 1, 'navigatesuccess schedules forced rescan');
    env.advance(150);
    assert.ok(env.highlights.setCalls > 0, 'navigatesuccess forces highlight rebuild');
    env.assertHealthy('after navigatesuccess');
  }

  // 8c. Non-Flick pages perform 0 CSS.highlights.delete calls when empty
  {
    const env = createEnv({ pathname: '/org/repo/blob/main/README.md' });
    env.body.appendChild(env.el('p', {}, 'Just a normal GitHub page.'));
    env.boot();
    assert.equal(env.inspectRanges().total, 0);
    assert.equal(env.highlights.setCalls, 0);
    assert.equal(env.highlights.deleteCalls, 0, 'empty non-Flick page must call CSS.highlights.delete 0 times');

    env.sandbox.dispatchEvent('turbo:load');
    env.advance(150);
    assert.equal(env.highlights.deleteCalls, 0, 'subsequent empty rescans still call delete 0 times');
  }
});

// 9. Scope & edge cases (/blame/, multi-ID aria-labelledby, /search, .fln, .flick, missing HighlightRegistry)
test('scope & edge cases: /blame/, multi-ID aria-labelledby, /search, .fln, .flick, missing HighlightRegistry', () => {
  // /blame/.../foo.fl highlights
  {
    const env = createEnv({ pathname: '/org/repo/blame/main/src/foo.fl' });
    env.body.appendChild(env.el('div', { class: 'react-file-line' }, 'let blamed = 1'));
    env.boot();
    env.assertHealthy('/blame/ .fl');
    assert.ok(env.tokens('flick-gh-keyword').some((t) => t.text === 'let'));
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'blamed'));
  }

  // Multi-ID aria-labelledby with bidi mark + whitespace
  {
    const env = createEnv({ pathname: '/org/repo/commit/multi-id' });
    const { el, body } = env;
    body.appendChild(el('span', { id: 'diff-prefix' }, 'File:'));
    body.appendChild(el('span', { id: 'diff-name' }, 'src/multi.fl\u200E'));
    body.appendChild(
      el(
        'div',
        { role: 'region', 'aria-labelledby': '  diff-prefix\t\ndiff-name  ' },
        el('code', { class: 'addition' }, el('div', { class: 'diff-text-inner' }, 'let multi_id = 7')),
      ),
    );
    env.boot();
    env.assertHealthy('multi-ID aria-labelledby');
    assert.ok(env.tokens('flick-gh-function').some((t) => t.text === 'multi_id'));
  }

  // /search, .fln, and .flick produce 0 highlights
  for (const pathname of ['/search', '/org/repo/blob/main/nope.fln', '/org/repo/blob/main/nope.flick']) {
    const env = createEnv({ pathname });
    env.body.appendChild(env.el('div', { class: 'react-file-line' }, 'let ignored = 1'));
    if (pathname === '/search') {
      env.body.appendChild(env.el('pre', { lang: 'flick' }, env.el('code', {}, 'let ignored_md = 2')));
    }
    env.boot();
    assert.equal(env.inspectRanges().total, 0, `${pathname} must produce 0 highlights`);
  }

  // Missing HighlightRegistry global and missing CSS.highlights do not throw
  {
    const envMissingRegistry = createEnv({
      pathname: '/org/repo/blob/main/demo.fl',
      missingHighlightRegistry: true,
    });
    envMissingRegistry.body.appendChild(envMissingRegistry.el('div', { class: 'react-file-line' }, 'let x = 1'));
    assert.doesNotThrow(() => envMissingRegistry.boot());
    assert.equal(envMissingRegistry.inspectRanges().total, 0);

    const envNoCss = createEnv({
      pathname: '/org/repo/blob/main/demo.fl',
      highlightSupported: false,
    });
    envNoCss.body.appendChild(envNoCss.el('div', { class: 'react-file-line' }, 'let x = 1'));
    assert.doesNotThrow(() => envNoCss.boot());

    // Calling start.js a second time is a no-op via __flickGitHubHighlightBooted
    const envBootOnce = createEnv({ pathname: '/org/repo/blob/main/demo.fl' });
    envBootOnce.body.appendChild(envBootOnce.el('div', { class: 'react-file-line' }, 'let once = 1'));
    envBootOnce.boot();
    envBootOnce.highlights.resetCounts();
    envBootOnce.runStartAgain();
    assert.equal(envBootOnce.highlights.setCalls, 0, 'duplicate start.js execution is guarded');
  }
});

const totalMs = (performance.now() - suiteStart).toFixed(1);
console.log(`\n${passed}/${passed + failed} DOM/bundle tests passed in ${totalMs}ms`);
if (failed > 0) {
  process.exit(1);
}
