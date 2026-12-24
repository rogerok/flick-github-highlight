# Verification — Flick Syntax for GitHub v0.1.1

This file records how v0.1.1 was built and verified. All commands and checks
below were actually run in this workspace; the evidence is from the v0.1.1
sources and package. v0.1.1 is the bug-fix release for two release-blocking
defects found in the v0.1.0 review. The v0.1.0 tag and release remain in
history unchanged.

## Environment

| Item | Value |
| - | - |
| Date (UTC) | 2026-12-24 (final E2E report generated at 06:14:26Z) |
| OS | Linux x86_64, headed browser under `xvfb-run` (1600×1000×24 virtual screen) |
| Browser | Google Chrome for Testing **159.0.8154.112** (`Mozilla/5.0 ... Chrome/159.0.0.0 Safari/537.36`) |
| Viewport | 1280×800, device scale factor 1 |
| Extension under test | `dist/extension/`, built from this repository (`extension/manifest.json` version `0.1.1`); loaded with `--load-extension` and also listed in `chrome://extensions` |
| Extension ID in the test profile | `plnpcgdkafbfpjjfnedipbmmlmnhadef` (derived from the unpacked path; may differ elsewhere) |
| Flick | 0.4.0 (`std`/`js` 0.4.0, locked in `flick.lock`) |
| Node / pnpm / Python | v24.24.0 / 12.16.1 / 3.14.4 |
| Tests | `tests/LexerTest.fl` (unit), `tests/live.mjs` (real Chrome E2E) |

Why Chrome for Testing: the branded `/opt/google/chrome/chrome` 159 build
ignores `--load-extension` (a Chromium change since M137), so automated
loading uses Google's official Chrome for Testing 159 build. The manifest and
package are not modified for the test. The installed branded Chrome and the
Chrome for Testing build are the same upstream Chrome 159 code; the former can
install the same folder via `chrome://extensions` → **Load unpacked**.

The test extension was loaded from the built `dist/extension` directory and
appeared in `chrome://extensions` as **Flick Syntax for GitHub**, version
`0.1.1`, with no error badge.

## Release-blocking fixes

### 1. Near-linear range mapping (`src/Highlight.fl`)

- **Before:** `piece_for_start` and `piece_for_stop` called `List.find` over
  every text piece for each token, and `apply_name` filtered all
  `(name, range)` pairs once for each of the 12 registry names.
- **After:** `token_range` binary-searches an ordered `Chunk` of pieces for
  each endpoint (`O(log pieces)` per token; the lexer's tokens are monotone).
  Ranges are appended directly to name-keyed `Chunk` buckets in a persistent
  `HashMap` during one pass over surfaces and tokens. `apply` visits the 12
  registry names once to set ordered ranges or delete stale entries.
- **Semantics preserved:** first piece requires `piece.start <= offset <
  piece.stop`, last piece requires `piece.start < offset <= piece.stop`.
  Missing endpoints skip the token, multi-node ranges keep their endpoints,
  and range order within each name matches token/surface order.
- **Generated code inspected** (`dist/Highlight.js`): token lookup is two
  binary searches; grouping is `HashMap.get` / `HashMap.insert` into a
  persistent `Chunk` (only `Chunk.append` adds the new range). The old
  per-token full piece scan and per-name pair filter are gone. No accumulated
  range array is copied per token.

### 2. React diff hunk/side isolation (`src/Surfaces.fl`)

- **Before:** `new_region_surfaces` concatenated every non-muted
  `.diff-text-inner` in a file region into one surface, ignoring
  `.diff-text-cell.hunk` boundaries and the `code.addition` / `code.deletion`
  wrappers. A deleted `/*` opener could therefore turn added code in another
  hunk or on the other side into a comment.
- **After:** the region walk collects `.diff-text-cell.hunk` and
  `.diff-text-inner` in document order, excludes header descendants and muted
  lines, and classifies lines with `Browser.closest "code.addition"` /
  `"code.deletion"`. Hunk headers flush the current run and reset side state.
  Side switches flush as in the legacy diff walk; neutral context retains the
  last non-neutral side and each context node is included exactly once.
  Eligibility (`.fl` label), the legacy diff path, plain-line checks, the
  300,000-character per-surface cap and the 600,000-character page budget are
  retained.
- **Live regression reproduced the defect on the unmodified v0.1.0 package:**
  see "Diff regression" below. On the final v0.1.1 package the same checks
  pass on the live React commit DOM.

## Final package

- `python3 scripts/package.py` succeeds and is deterministic: a rebuild with
  the same sources produced byte-identical ZIPs
  (`dist/flick-github-highlight-0.1.1.zip`, **18,866 bytes**):
  - SHA-256 `6fd68762d54e75bd3f84d3d3028dafb23fe5b40635f7df246d798c9ecbef27fa`
  - `cmp dist/first-011.zip dist/flick-github-highlight-0.1.1.zip` and
    `cmp dist/flick-github-highlight-0.1.1.zip store/flick-github-highlight-0.1.1.zip`
    both succeeded.
- `python3 scripts/check.py` → `OK: package checks passed`.
- ZIP contents (manifest at archive root, 10 files, uncompressed 39,233
  bytes): `manifest.json`, `flick-github-highlight.js` (30,078 bytes, minified
  IIFE including the Flick runtime), `start.js`, `highlight.css`,
  `icons/icon-16.png`, `icons/icon-32.png`, `icons/icon-48.png`,
  `icons/icon-128.png`, `LICENSE`, `THIRD_PARTY_NOTICES.md`.
- Manifest: MV3, name `Flick Syntax for GitHub`, version `0.1.1`, description
  `Syntax highlighting for Flick (.fl) files and code blocks on GitHub.`,
  one content script on `https://github.com/*` with `run_at: document_idle`,
  no `permissions`, `host_permissions`, `background`, `action`,
  `options_page`, `options_ui`, `storage` or web-accessible resources.
- `scripts/package.py` derives the ZIP name from the manifest and refuses to
  build if `extension/manifest.json` and `package.json` disagree on the
  version; both are `0.1.1`.
- Static checks on the compiled bundle reject `eval(`, `new Function`,
  dynamic `import(`, `require(`, `fetch(`, XHR/WebSocket/sendBeacon, absolute
  URLs, privileged `chrome.*` APIs, and DOM write APIs (`innerHTML`,
  `outerHTML`, `insertAdjacentHTML`, `appendChild`, `insertBefore`,
  `replaceChild`, `replaceChildren`, `setAttribute`, `removeAttribute`,
  `document.write`). The v0.1.1 bundle contains none of them.

### Source and unit checks

```text
$ flick check --warnings-as-errors     # exit 0
$ flick fmt --check                    # All files are formatted.
$ flick test                           # 19 passed · 0 failed · 19 total
$ pnpm install --frozen-lockfile       # Done, exit 0
$ flick install --locked               # Done, exit 0
$ python3 scripts/package.py           # writes dist/ and store/ ZIPs
$ python3 scripts/check.py             # OK: package checks passed
```

`flick test` still covers comments (line, doc, comment/dividing `////`, nested
block and unterminated), strings (escapes, interpolation holes including
nested strings/braces/chars, raw strings with hashes and newlines, triple
strings, unterminated), char literals vs labels, numbers (decimal, float,
exponent, hex/octal/binary, underscores, bigint `n`, `f32`, `5.foo`, `1..5`),
reserved and contextual keywords (including test DSL, foreign metadata,
`require`), capitalized names, function/member/value classification,
placeholders, CRLF offsets and non-BMP UTF-16 offsets.

## Real Chrome E2E

Command:

```sh
xvfb-run -a -s '-screen 0 1600x1000x24' node tests/live.mjs
```

(`CHROME_PATH` may point at Chrome for Testing; the repository-local
`dist/tools/chrome-linux64/chrome` is auto-detected.)

Result of the final run: **118/118 checks passed** (`exit 0`), report written
to `dist/live-report.json` (build artifact, not committed). The script drives
the packaged `dist/extension` on live github.com pages and writes the five
store screenshots. It verifies the extension version is `0.1.1`, and covers
all prior v0.1.0 checks plus the new checks below.

### Baseline comparison with the v0.1.0 package

The same `tests/live.mjs` was run with
`EXT_DIR="$PWD/dist/baseline-011" node tests/live.mjs`, where
`dist/baseline-011` is the unpacked, unmodified
`store/flick-github-highlight-0.1.0.zip` (SHA-256
`fa609cc5fd5c554beee5e5832938afbf7bb13d61a8c36c4ce4a3271982fa0d1b`):

- **109/118 checks passed.** The nine failures were the harness's expected
  version check (v0.1.0 reports `0.1.0`, the harness expects `0.1.1`) and the
  eight new deleted-comment diff-regression checks. All surface, theme,
  paint, SPA, rescan, idempotency, selection and benchmark-count checks
  passed on the v0.1.0 extension too.
- The benchmark against v0.1.0 produced the "before" timings in the benchmark
  table below with the same rows, range counts and final-row offsets as
  v0.1.1. The performance improvement therefore reflects equivalent work, not
  skipped rows or ranges.
- The reproduced diff defect was specific: the added
  `let greeting = "Hello"` row had **zero** highlight ranges because the
  deleted `/*` in a different side/hunk opened a block comment that swallowed
  it. The exact check detail was
  `FAIL diff regression: deleted /* opener does not swallow the added let greeting — {"text":"let greeting = \"Hello\"","ranges":[]}`.

### Surfaces and live pages

| Surface | Live URL | Result |
| - | - | - |
| `.fl` blob (light, dark, dark high-contrast) | <https://github.com/rogerok/flick-github-highlight/blob/main/examples/demo.fl> | 210 ranges, 10 token families; text equals `examples/demo.fl`; no elements inside `.react-file-line` |
| Markdown fence tagged `flick` | <https://github.com/rogerok/flick-github-highlight> | 32 ranges, 8 families, all inside the single `<pre lang="flick">`; fence text equals README's fence; other code blocks untouched |
| PR files diff (legacy diff DOM) | <https://github.com/rogerok/flick-github-highlight/pull/1/files> (fixture PR, closed without merging) | 45 ranges in the `.fl` file only; the README diff in the same page is untouched; hunk headers untouched; 13 `.fl` diff cells |
| Commit diff (current React diff DOM) | <https://github.com/rogerok/flick-github-highlight/commit/c481fdcb07d58a7a309871b1fbc8dea1456bb4d3> | 45 ranges inside the region labelled `examples/demo.fl`; the README.md region of the same commit is untouched |
| Compare diff | <https://github.com/rogerok/flick-github-highlight/compare/main...fixture/fl-diff-demo> | 45 ranges in the `.fl` diff only; README diff untouched |

For every surface the script asserts that all range endpoints are text nodes
(`nonText = 0`), ranges are non-collapsed and connected (`invalid = 0`,
`collapsed = 0`), every range's start and end lie inside the expected Flick
surface, and single-node ranges do not overlap. `overlaps` was 0 on the blob
(210 ranges), README (32) and all diff pages (45). The React diff counts are
unchanged from v0.1.0 because the fixture commit has one hunk and no
deletions; the new grouping matters when hunks/sides differ, as proven by the
diff regression below.

Fixture branch: `fixture/fl-diff-demo` (head
`7c333f492de1e296a9b1367d00b41137bbf9cba9`) adds lines to `examples/demo.fl`
in commit `c481fdcb...` and a README line in `7c333f49...`. PR #1 was closed
without merging after verification; the branch and commits remain public for
reproducible tests. The commit URL deliberately uses `c481fdcb` (the commit
that changes only `examples/demo.fl`).

### Visible paint (pixel evidence)

For a named highlight range, the script scrolls the token into the viewport,
takes a 1280×800 screenshot, resolves the expected CSS variable from GitHub's
computed style, and counts screenshot pixels within RGB distance 42 of that
color inside the token's bounding rect.

| Theme | Token (highlight) | GitHub variable | Value | Pixels within tolerance |
| - | - | - | - | - |
| light | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 34 |
| light | `"empty"` (string) | `--color-prettylights-syntax-string` | `#0a3069` | 32 |
| light | `Shape` (type) | `--color-prettylights-syntax-entity` | `#6639ba` | 31 |
| light | `A short tour` (comment) | `--color-prettylights-syntax-comment` | `#59636e` | 420 |
| light | `3.14159` (constant) | `--color-prettylights-syntax-constant` | `#0550ae` | 45 |
| dark | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#ff7b72` | 38 |
| dark | `"empty"` (string) | `--color-prettylights-syntax-string` | `#a5d6ff` | 34 |
| dark high contrast | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#ff9492` | 34 |
| dark high contrast | `"empty"` (string) | `--color-prettylights-syntax-string` | `#addcff` | 33 |
| light again (after switching back) | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 34 |
| light (after node replacement/rescan) | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 34 |
| light README | `module` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 31 |
| light README | `"Flick"` (string) | `--color-prettylights-syntax-string` | `#0a3069` | 27 |
| light PR diff | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 16 |
| light commit diff | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 16 |
| dark commit diff | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#ff7b72` | 18 |
| light compare diff | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 16 |
| light diff regression (deleted opener) | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 16 |
| light diff regression (new hunk reset) | `let` (keyword) | `--color-prettylights-syntax-keyword` | `#cf222e` | 16 |

Theme switching method: the test profile is signed out, so GitHub's theme was
changed the same way GitHub's own client does it — setting
`data-color-mode` and `data-light-theme`/`data-dark-theme` on `<html>`.
Observed computed values:

| Theme | `data-color-mode` / theme | Body background | keyword | string |
| - | - | - | - | - |
| light | `auto` with `light` (initial) | `rgb(255, 255, 255)` | `#cf222e` | `#0a3069` |
| dark | `dark` / `dark` | `rgb(13, 17, 23)` | `#ff7b72` | `#a5d6ff` |
| dark high contrast | `dark` / `dark_high_contrast` | `rgb(1, 4, 9)` | `#ff9492` | `#addcff` |

High contrast was accepted as working because the theme's background
variables changed, the keyword/string variables resolved to the high-contrast
palette values and the painted pixels matched those values. Light high
contrast (`light_high_contrast`, keyword `#a0111f`) was confirmed separately
during exploration, but the automated run only checks light, dark and dark
high contrast.

### Diff regression (new in v0.1.1)

The fixture commit `c481fdcb` contains only additions, so the test clones the
live React diff DOM rows (hunk header, context row and added row, including
their `code` classes and `.diff-text-inner` structure), rewrites their text
and side classes, appends 18 rows (13 line rows plus 5 hunk headers) to the
live `examples/demo.fl` diff region, and lets the extension rescan the mutated
live DOM. The rows are the actual GitHub React diff markup, not a synthetic
unit-test DOM.

Checks and results on v0.1.1 (all eight failed on v0.1.0):

| Scenario | v0.1.1 result |
| - | - |
| Deleted `/*` opener before added `let greeting = "Hello"`, deleted `*/` after it | Added row has 4 ranges: keyword `let` 0–3, function `greeting` 4–12, operator `=` 13–14, string `"Hello"` 15–22; no comment range. Painted keyword pixels = 16. |
| Shared context lines across a side switch | All 5 lines (`context_before`, `added_b`, `context_after`, `deleted_b`, `context_tail`) have 4 ranges each and a `let` keyword at 0–3; total 20, no duplicate context nodes. |
| Same-hunk/same-side multiline block comment | Comment range starts in the added `/* open across lines` row (offset 0) and ends in the added `let hidden_by_comment = 1` row; the hidden row has no keyword range (continuity preserved). |
| New hunk with the same side | Fresh lexical state: `let visible_in_next_hunk = 2` has 4 ranges, keyword `let` at 0–3, no comment range. Painted keyword pixels = 16. |
| Adjacent text nodes in one `.diff-text-inner` | String range `"hello world"` starts at node 0 offset 17 and ends at node 1 offset 8; keyword `let` 0–3 on node 0; 4 ranges total. |
| Interpolation and non-BMP UTF-16 offsets | `let emoji = "😀 \{name} end"`: string `"😀 ` 12–16, `\{` punctuation unhighlighted, `name` variable 18–22, `}` punctuation unhighlighted, string ` end"` 23–28; keyword 0–3, function 4–9, operator 10–11. |

On v0.1.0 the injected region produced a single comment range from
`c-open` through `e-utf16`; the added `let greeting` had zero ranges and the
paint locator failed. This is the release-blocking bleed reported by the
reviewer.

### Re-scan idempotency (new in v0.1.1)

On the stable highlighted blob, the test captures all `flick-gh-*` entries
and their Range endpoints, dispatches `turbo:load`, and waits for the
extension to actually replace a non-empty `Highlight` object (elapsed 156.7 ms
including the 150 ms debounce). Results:

- Registry names and counts identical: 10 names, 210 ranges before and after.
- Every range's start/end node identity, offsets and `range.toString()` text
  identical; no stale nodes disconnected.
- 0 duplicate entries, 0 collapsed ranges, 0 non-text endpoints; all 210
  ranges connected.
- Decoded pixel digest of the highlighted `module` row identical before and
  after: SHA-256
  `b6108b40a6d35410cfcc2936f1b4b5abaa8035bc2494d5d02de954312ef8a480`
  (row rect x=420, y=388, w=828, h=20), with 86 keyword-colored pixels in both
  screenshots.
- The test would be vacuous if no replacement happened; it asserts the
  keyword `Highlight` object identity changed (`replaced = true`).

### Selection/copy preservation (new in v0.1.1)

The test performs a real mouse drag across the highlighted first blob row
(`module Examples.Demo exposing (main)`) in Chrome, copies with real
`Ctrl+C`, then triggers `turbo:load` and waits for a proven highlight
replacement. GitHub's blob view uses a focused read-only textarea
(`#read-only-cursor-text-area`) for native text selection; the selected row
text is represented there, and the test records the real selection endpoints
on that element as well as `window.getSelection().toString()`.

- Source/selected text: `module Examples.Demo exposing (main)`
  (length 37).
- Before and after the rescan: same active element, same
  `selectionStart = 122` / `selectionEnd = 158` (forward), same selected text
  and same `getSelection().toString()`.
- Clipboard: a distinct sentinel
  (`flick-clipboard-sentinel-before-...` /
  `flick-clipboard-sentinel-after-...`) was written and read back before each
  copy; the fresh `Ctrl+C` before and after the rescan both yielded
  `module Examples.Demo exposing (main)`, matching the source.
- The rescan was proven to have replaced the keyword `Highlight` object.

This is a real user-selection path in Chrome, not just a DOM Range check. The
extension itself never reads or writes the selection or clipboard; only the
test uses the browser clipboard APIs.

### Refresh benchmark (new in v0.1.1)

Method: on the live `.fl` blob page, the test inserts visible synthetic
`.react-file-line` rows inside the code lines container. Each generated line is
`let vNNNNNN = 1` (15 chars; four tokens: keyword, function, operator,
constant) and has exactly 4 highlight ranges. Sizes are 20/60/120/240 KB
targets. For each size:

1. Insert the rows and wait until the extension has produced the exact
   expected range count (4 × rows) with zero invalid ranges.
2. Assert the final row's token names, texts and offsets exactly match the
   generated line (keyword 0–3, function 4–11, operator 12–13, constant
   14–15).
3. Run one unmeasured warm-up refresh, then five measured refreshes. Each
   refresh is triggered by a DOM mutation and timed in-page from the mutation
   to the point where the registry was replaced with the expected benchmark
   range count and zero invalid ranges, including the extension's 150 ms
   debounce.
4. Remove the synthetic rows and wait for zero invalid/stale ranges before the
   next size.

The same test was run with the unmodified v0.1.0 package (see baseline above).
Medians and spread in milliseconds:

| Target | Bytes | Rows | Ranges | v0.1.0 median (min–max) | v0.1.1 median (min–max) |
| - | - | - | - | - | - |
| 20 KB | 20,479 | 1,280 | 5,120 | 196.4 (193.6–201.6) | 194.3 (189.8–199.8) |
| 60 KB | 61,439 | 3,840 | 15,360 | 315.0 (308.9–520.6) | 258.1 (243.3–380.6) |
| 120 KB | 122,879 | 7,680 | 30,720 | 604.2 (601.8–655.1) | 371.4 (368.8–372.4) |
| 240 KB | 245,759 | 15,360 | 61,440 | 1,960.8 (1,800.1–2,201.8) | 631.2 (557.9–1,218.5) |

Individual samples (ms):

- v0.1.0: 20 KB `193.6/196.6/193.6/201.6/196.4` (warm-up 195.7); 60 KB
  `319.8/313.7/308.9/315.0/520.6` (warm-up 320.5); 120 KB
  `655.1/601.8/623.5/602.6/604.2` (warm-up 590.2); 240 KB
  `2201.8/1984.1/1817.6/1960.8/1800.1` (warm-up 1859.6).
- v0.1.1: 20 KB `199.8/192.5/198.3/194.3/189.8` (warm-up 190.3); 60 KB
  `263.8/246.6/243.3/258.1/380.6` (warm-up 271.7); 120 KB
  `369.1/368.8/372.0/372.4/371.4` (warm-up 383.3); 240 KB
  `631.2/658.0/557.9/1218.5/613.8` (warm-up 650.0).

The fixed 150 ms debounce is included. Subtracting it, the v0.1.0 scan cost
grew from about 46 ms at 20 KB to 1,811 ms at 240 KB (roughly quadratic: each
doubling of size roughly quadrupled the scan cost at the larger sizes). The
v0.1.1 scan cost grows from about 44 ms to 481 ms (near-linear: 108 ms at
60 KB, 221 ms at 120 KB, 481 ms at 240 KB). The 20 KB result is dominated by
the debounce and is essentially unchanged. Both versions produce the same
exact range counts and final-row offsets at every size, and the other
surfaces keep the same range counts (210 blob, 32 Markdown, 45 per diff), so
the improvement is not from skipping work. The 1,218.5 ms sample is a single
outlier in an otherwise 557.9–658.0 ms set of five at 240 KB; the median is
used.

### Rescan, SPA navigation and lazy content

- **SPA away and back:** from the blob page the test records a marker on
  `window`, clicks the repository's Issues tab (same-document navigation —
  marker and document survive), and observes the registry go to 0 ranges /
  0 names after the debounce. `page.goBack()` returns to the blob in the same
  document, and the extension restores 210 valid ranges.
- **Re-render:** replacing the line wrapper triggers the MutationObserver;
  within the debounce interval the extension rebuilds 210 valid ranges on the
  new nodes (no stale `DIV`-anchored ranges, no duplicates).
- **Unrelated mutation:** adding a hidden `<div>` to the page and removing it
  left the same 210 valid, non-duplicated ranges.
- **Lazy-loaded diffs:** the commit-page (React diff UI) and compare/PR pages
  are scrolled and waited for; highlighting appears on the `.fl` file after
  the diff content renders (the first scan at `document_idle` may precede
  React's rendering; the observer rescan picks it up).

### Exclusions and scope

| Case | Result |
| - | - |
| `.fln` blob (`tests/fixtures/not-flick.fln`) | GitHub shows the plain code; 0 highlight ranges |
| `.flick` blob (`tests/fixtures/not-flick.flick`) | GitHub shows the plain code; 0 highlight ranges |
| `raw.githubusercontent.com/.../examples/demo.fl` | no content-script execution context; 0 highlights |
| GitHub repository search (`/search?...`) | content-script context exists (github.com match) but 0 ranges because `/search` is skipped |
| README's shell fences and other non-`flick` `<pre>` blocks | no ranges |
| Non-`.fl` files in PR/commit/compare diffs | no ranges |
| Manifest scope only `https://github.com/*` | static package check confirms no other match, no permissions, no raw/Enterprise hosts |

### Console errors and network

- Extension isolated-world errors (`Runtime.exceptionThrown` and error-level
  `console` calls in the Flick context): **0**.
- Page exceptions and non-resource console errors: **0**.
- Failed HTTP responses in the final run: **0**.
- Requests with `chrome-extension://` URLs from the pages: **0**.
- Network requests whose initiator stack references the extension ID: **0**.
- The compiled bundle contains no `fetch`, XHR, WebSocket, beacon, URL or
  `require`/`import` calls (static check).

## Store screenshots

All five are 1280×800 PNG, produced by the final v0.1.1 E2E run from live
github.com pages with the extension active. SHA-256 of the frozen files:

| File | Content | SHA-256 |
| - | - | - |
| `store/screenshots/blob-light.png` | `examples/demo.fl` blob, light theme | `7eb0613be5173742e25e0149d3eb4fe61ca4c587e1f8369197b4b0e0ad0d7a58` |
| `store/screenshots/blob-dark.png` | Same blob, dark theme (`data-color-mode=dark`, `data-dark-theme=dark`) | `b6e5718d45b015fd701a3a2a869e47409618eb8292347b7d64096ab00f584057` |
| `store/screenshots/markdown-light.png` | Repository README fenced `flick` block highlighted in light theme; the surrounding shell fence is untouched | `80dc4932b8ad156bd6d166b5a2f3e9963aeca983350c607de7601f870c67430a` |
| `store/screenshots/diff-pr-light.png` | Fixture PR Files changed: README.md diff left untouched, `examples/demo.fl` diff highlighted (light) | `05d664bdfee016b4672cee4792b0c68d1247baf061a92c855c8411e3feeb24bb` |
| `store/screenshots/diff-commit-dark.png` | Fixture commit `c481fdcb` in the current React diff UI, dark theme, `.fl` hunk highlighted | `f1610be1547ad8e1da61d3694fad569be07498c601256809e9bd0d2697e87353` |

The blob screenshots were refreshed in v0.1.1 (the rendered page differs from
the older v0.1.0 capture); the Markdown and diff screenshots are byte-identical
to the v0.1.0 files. Unlike the v0.1.0 release — whose attached screenshot
assets did not all match the tag — the v0.1.1 release assets are taken from
this tagged tree and verified against it after upload.

## Known gaps and residual risks

- The highlighter is lexical, not a parser; contextual keywords are recognized
  by lexical context rules (documented in README). Some contextual words may
  be colored as values or vice versa in unusual positions.
- Diffs are fragments of a file: lines are lexed per hunk and separated at
  addition/deletion boundaries, so a multi-line construct crossing such a
  boundary or omitted hunk lines can differ from the full-file view. The
  legacy diff renderer and the current React diff UI are both covered;
  shared context is included once and neutral context retains the last
  non-neutral side per the legacy semantics.
- Inputs above 300,000 characters per surface or 600,000 per page are skipped;
  virtualized large blobs are only covered for rendered lines.
- GitHub can change its DOM at any time. The test verifies the live DOM as of
  2026-12-24; a GitHub redesign may require selector updates. CI for this repo
  is not configured to run the live test automatically.
- The E2E test depends on the public fixture PR #1/compare/commit URLs and on
  GitHub's current pages; if the fixture branch or repository is deleted, the
  test will fail at those steps. The PR is closed without merging, as planned.
- The deleted-opener diff regression clones live React diff rows into the
  live commit region because the fixture commit contains additions only; it
  exercises the extension on the real GitHub row structure but does not add a
  new remote fixture commit. The selectors and classes (`code.addition`,
  `code.deletion`, `.diff-text-cell.hunk`) are the live ones observed in
  December 2026.
- Automated loading used Chrome for Testing 159 rather than the installed
  branded Chrome, because branded Chrome 159 ignores `--load-extension`. The
  same extension folder is intended for **Load unpacked** in any Chrome 105+
  build; a manual load in branded Chrome was not performed in this
  environment.
- The extension has not been submitted to or approved by the Chrome Web Store.
  No Chrome Web Store API calls were made. `store/listing.md`,
  `store/submission.md` and `store/flick-github-highlight-0.1.1.zip` prepare
  the owner's manual upload; the store listing URL does not exist yet.
- v0.1.2 (multiple palettes and a popup) is deliberately not implemented.
  v0.1.1 changes no permissions, manifest scope, UI or storage.

## Reproducing

```sh
pnpm install --frozen-lockfile
flick install --locked
flick test
flick fmt --check
flick check --warnings-as-errors
python3 scripts/package.py
python3 scripts/check.py
CHROME_PATH=/path/to/chrome-for-testing/chrome \
  xvfb-run -a -s '-screen 0 1600x1000x24' node tests/live.mjs
```

The last command needs Chrome for Testing (or another Chromium build that
honors `--load-extension`) and network access to github.com. It overwrites
`store/screenshots/*.png` and `dist/live-report.json` (the report is ignored
by git). To reproduce the before/after benchmark and the baseline failures,
unpack the v0.1.0 ZIP into `dist/baseline-011` and run the same command with
`EXT_DIR="$PWD/dist/baseline-011"`; the harness expects version `0.1.1`, so
that baseline run reports 109/118, with the expected version failure and the
eight deleted-comment diff-regression checks failing while all timing and
range-count assertions for the benchmark still run.
