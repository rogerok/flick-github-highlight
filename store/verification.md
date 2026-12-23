# Verification — Flick Syntax for GitHub v0.1.0

This file records how v0.1.0 was built and verified, and what remains
unverified. All checks below were actually run in this workspace; nothing is
copied from earlier probes.

## Environment

| Item | Value |
| - | - |
| Date (UTC) | 2026-12-23 (final E2E report generated at 21:00:22Z) |
| OS | Linux x86_64, headed browser under `xvfb-run` (1600×1000×24 virtual screen) |
| Browser | Google Chrome for Testing **159.0.8154.112** (`Mozilla/5.0 ... Chrome/159.0.0.0 Safari/537.36`) |
| Viewport | 1280×800, device scale factor 1 |
| Extension under test | `dist/extension/` built from this repository; loaded with `--load-extension` and also listed in `chrome://extensions` |
| Extension ID in the test profile | `plnpcgdkafbfpjjfnedipbmmlmnhadef` (derived from the unpacked path; may differ elsewhere) |
| Flick | 0.4.0 (`std`/`js` 0.4.0, locked in `flick.lock`) |
| Node / pnpm | v24.24.0 / 12.16.1 |
| Tests | `tests/LexerTest.fl` (unit), `tests/live.mjs` (real Chrome E2E) |

Why Chrome for Testing: the branded `/usr/bin/google-chrome` 159 build ignores
`--load-extension` (a Chromium change since M137), so automated loading uses
Google's official Chrome for Testing 159 build. The manifest and package are
not modified for the test. The installed branded Chrome and the Chrome for
Testing build are the same upstream Chrome 159 code; the former can install
the same folder via `chrome://extensions` → **Load unpacked**.

The test extension was loaded from the built `dist/extension` directory and
appeared in `chrome://extensions` as **Flick Syntax for GitHub**, version
`0.1.0`, with no error badge.

## Final package

- `python3 scripts/package.py` succeeds and is deterministic: two consecutive
  builds and a rebuild after `flick fmt` produced the same ZIP
  (`dist/flick-github-highlight-0.1.0.zip`, 17,313 bytes):
  - SHA-256 `fa609cc5fd5c554beee5e5832938afbf7bb13d61a8c36c4ce4a3271982fa0d1b`
- `python3 scripts/check.py` → `OK: package checks passed`.
- ZIP contents (manifest at archive root, 10 files):
  `manifest.json`, `flick-github-highlight.js` (25,617 bytes, minified IIFE
  including the Flick runtime), `start.js`, `highlight.css`,
  `icons/icon-16.png`, `icons/icon-32.png`, `icons/icon-48.png`,
  `icons/icon-128.png`, `LICENSE`, `THIRD_PARTY_NOTICES.md`.
- Manifest: MV3, name `Flick Syntax for GitHub`, version `0.1.0`, description
  `Syntax highlighting for Flick (.fl) files and code blocks on GitHub.`,
  one content script on `https://github.com/*` with `run_at: document_idle`,
  no `permissions`, `host_permissions`, `background`, `action`,
  `options_page`, `options_ui`, `storage` or web-accessible resources.
- Static checks on the compiled bundle reject `eval(`, `new Function`,
  dynamic `import(`, `require(`, `fetch(`, XHR/WebSocket/sendBeacon, absolute
  URLs, privileged `chrome.*` APIs, and DOM write APIs (`innerHTML`,
  `outerHTML`, `insertAdjacentHTML`, `appendChild`, `insertBefore`,
  `replaceChild`, `replaceChildren`, `setAttribute`, `removeAttribute`,
  `document.write`). The bundle contains none of them.

### Source and unit checks

```text
$ flick check --warnings-as-errors     # exit 0
$ flick fmt --check                    # All files are formatted.
$ flick test                           # 19 passed · 0 failed · 19 total
$ pnpm install --frozen-lockfile       # Done, exit 0
$ flick install --locked               # Done, exit 0
$ python3 scripts/check.py             # OK: package checks passed
```

`flick test` covers comments (line, doc, comment/dividing `////`, nested block
and unterminated), strings (escapes, interpolation holes including nested
strings/braces/chars, raw strings with hashes and newlines, triple strings,
unterminated), char literals vs labels, numbers (decimal, float, exponent,
hex/octal/binary, underscores, bigint `n`, `f32`, `5.foo`, `1..5`), reserved
and contextual keywords (including test DSL, foreign metadata, `require`),
capitalized names, function/member/value classification, placeholders, CRLF
offsets and non-BMP UTF-16 offsets. `pnpm-workspace.yaml` allows esbuild's
install script (`allowBuilds: esbuild: true`), which keeps
`pnpm install --frozen-lockfile` and `flick install --locked` non-interactive.

## Real Chrome E2E

Command:

```sh
CHROME_PATH="$PWD/dist/tools/chrome-linux64/chrome" \
  xvfb-run -a -s '-screen 0 1600x1000x24' node tests/live.mjs
```

Result of the final run: **77/77 checks passed** (`exit 0`), report written to
`dist/live-report.json` (build artifact, not committed). The script drives the
packaged `dist/extension` on live github.com pages and writes the five store
screenshots. The verified source was commit `2da7d598df391f6ce707a45b4c3dce6956801c9d`;
a later `flick fmt` commit changed only formatting and produced a
byte-identical ZIP (same SHA-256 above). After the test was hardened to wait
for two consecutive valid highlight snapshots (so a late React DOM replacement
is never mistaken for a failed scan), the tagged state was re-run and again
passed **77/77** with the same ZIP SHA-256.

### Surfaces and live pages

| Surface | Live URL | Result |
| - | - | - |
| `.fl` blob (light, dark, dark high-contrast) | <https://github.com/rogerok/flick-github-highlight/blob/main/examples/demo.fl> | 210 ranges, 10 token families (comment, string, constant, keyword, operator, type, function, variable, member, placeholder); text equals `examples/demo.fl`; no elements inside `.react-file-line` |
| Markdown fence tagged `flick` | <https://github.com/rogerok/flick-github-highlight> | 32 ranges, 8 families, all inside the single `<pre lang="flick">`; fence text equals README's fence; other code blocks untouched |
| PR files diff (legacy diff DOM) | <https://github.com/rogerok/flick-github-highlight/pull/1/files> (fixture PR, closed without merging) | 45 ranges in the `.fl` file only; the README diff in the same page is untouched; hunk headers untouched; 13 `.fl` diff cells |
| Commit diff (current React diff DOM) | <https://github.com/rogerok/flick-github-highlight/commit/c481fdcb07d58a7a309871b1fbc8dea1456bb4d3> | 45 ranges inside the region labelled `examples/demo.fl`; the README.md region of the same commit is untouched |
| Compare diff | <https://github.com/rogerok/flick-github-highlight/compare/main...fixture/fl-diff-demo> | 45 ranges in the `.fl` diff only; README diff untouched |

For every surface the script asserts that all range endpoints are text nodes
(`nonText = 0`), ranges are non-collapsed and connected (`invalid = 0`,
`collapsed = 0`), every range's start and end lie inside the expected Flick
surface, and single-node ranges do not overlap. `overlaps` was 0 on the blob
(210 ranges, 2 multi-line ranges), README (32) and all diff pages (45).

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

### DOM unchanged / no markup inserted

- Blob: the `.react-file-line` text (after normalising the extra newlines
  GitHub puts in empty line nodes) equals `examples/demo.fl`; there are zero
  non-`br` descendant elements inside code lines.
- Markdown: the single `<pre lang="flick">` text equals the README fence; its
  only element child is `<code>`; no `<span>` and no highlight ranges exist in
  any other `<pre>`.
- Diff pages: only `.fl` cells/regions contain ranges; non-`.fl` files, hunk
  headers (`td.blob-code-hunk`) and README diff lines have zero ranges; the
  `.fl` legacy cells contain only GitHub's `<span class="blob-code-inner">`
  with text or `<br>` children (no extension elements). New-UI `.diff-text-inner`
  lines for `.fl` are plain text.
- Static bundle analysis (above) proves the extension code has no DOM-writing
  API calls; only `Range`, `Highlight` and `CSS.highlights` (plus read-only
  `querySelectorAll`, node traversal, `MutationObserver`, event listeners and
  `setTimeout`) are used.
- After replacing the rendered `.react-file-line` wrapper with an identical
  clone, the HTML signature of the lines before and after the rescan was
  identical (8,627 bytes), and the highlight count/validity stayed the same.

### Rescan, SPA navigation and lazy content

- **SPA away and back:** from the blob page the test records a marker on
  `window`, clicks the repository's Issues tab (same-document navigation —
  marker and document survive), and observes the registry go to 0 ranges /
  0 names after the debounce. `page.goBack()` returns to the blob in the same
  document, and the extension restores 210 valid ranges. The fixture: test
  added a 1.5 s settle on the Issues page so navigation is not interrupted
  mid-transition.
- **Re-render:** replacing the line wrapper triggered the MutationObserver;
  within the debounce interval the extension rebuilt 210 valid ranges on the
  new nodes (no stale `DIV`-anchored ranges, no duplicates).
- **Unrelated mutation:** adding a hidden `<div>` to the page and removing it
  left the same 210 valid, non-duplicated ranges.
- **Lazy-loaded diffs:** the commit-page (React diff UI) and compare/PR pages
  are scrolled and waited for; highlighting appears on the `.fl` file after the
  diff content renders (the first scan at `document_idle` may precede React's
  rendering; the observer rescan picks it up).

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
- Failed HTTP responses in the final run: **0**. (The check permits only
  GitHub's own analytics beacon (`collector.github.com/.../collect`) as
  baseline noise; an earlier run hit a transient 404 on that beacon, which was
  the only resource error seen across runs. The final 77/77 run had none.)
- Requests with `chrome-extension://` URLs from the pages: **0**.
- Network requests whose initiator stack references the extension ID: **0**.
- The compiled bundle contains no `fetch`, XHR, WebSocket, beacon, URL or
  `require`/`import` calls (static check).

## Store screenshots

All five are 1280×800 PNG, produced by the final E2E run from live github.com
pages with the extension active:

| File | Content |
| - | - |
| `store/screenshots/blob-light.png` | `examples/demo.fl` blob, light theme: doc comments grey, keywords red, types/constructors purple, strings blue, values orange, numbers blue, interpolation holes split from the string |
| `store/screenshots/blob-dark.png` | Same blob, dark theme (`data-color-mode=dark`, `data-dark-theme=dark`), colors follow the dark palette |
| `store/screenshots/markdown-light.png` | Repository README fenced `flick` block highlighted in light theme; the surrounding shell fence is untouched |
| `store/screenshots/diff-pr-light.png` | Fixture PR Files changed: README.md diff left untouched, `examples/demo.fl` diff highlighted (light) |
| `store/screenshots/diff-commit-dark.png` | Fixture commit `c481fdcb` in the current React diff UI, dark theme, `.fl` hunk highlighted |

## Known gaps and residual risks

- The highlighter is lexical, not a parser; contextual keywords are recognized
  by lexical context rules (documented in README). Some contextual words may
  be colored as values or vice versa in unusual positions.
- Diffs are fragments of a file: lines are lexed per hunk and separated at
  addition/deletion boundaries, so a multi-line construct crossing such a
  boundary or omitted hunk lines can differ from the full-file view. The
  legacy diff renderer is covered; if GitHub serves the React diff UI for PR
  files (as it did in one external PR observed during exploration), the same
  `[role=region][aria-labelledby]` selectors apply.
- Inputs above 300,000 characters per surface or 600,000 per page are skipped;
  virtualized large blobs are only covered for rendered lines.
- GitHub can change its DOM at any time. The test verifies the live DOM as of
  2026-12-23; a GitHub redesign may require selector updates. CI for this repo
  is not configured to run the live test automatically.
- The E2E test depends on the public fixture PR #1/compare/commit URLs and on
  GitHub's current pages; if the fixture branch or repository is deleted, the
  test will fail at those steps. The PR is closed without merging, as planned.
- Automated loading used Chrome for Testing 159 rather than the installed
  branded Chrome, because branded Chrome 159 ignores `--load-extension`. The
  same extension folder is intended for **Load unpacked** in any Chrome 105+
  build; a manual load in branded Chrome was not performed in this
  environment.
- The extension has not been submitted to or approved by the Chrome Web Store.
  `store/listing.md`, `store/submission.md` and `store/flick-github-highlight-0.1.0.zip`
  prepare the owner's manual upload; the store listing URL does not exist yet.
- v0.1.1 (multiple palettes and popup) is deliberately not implemented.

## Reproducing

```sh
pnpm install --frozen-lockfile
flick install --locked
flick test
python3 scripts/package.py
python3 scripts/check.py
CHROME_PATH=/path/to/chrome-for-testing/chrome \
  xvfb-run -a -s '-screen 0 1600x1000x24' node tests/live.mjs
```

The last command needs Chrome for Testing (or another Chromium build that
honors `--load-extension`) and network access to github.com. It overwrites
`store/screenshots/*.png` and `dist/live-report.json` (the report is ignored
by git).
