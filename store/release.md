# GitHub Release notes — v0.1.1

**Title:** Flick Syntax for GitHub v0.1.1

**Tag:** `v0.1.1`

## Release notes

Flick Syntax for GitHub v0.1.1 is a bug-fix release for the Manifest V3 Chrome
extension that adds Flick syntax highlighting to GitHub while leaving GitHub's
DOM and code text untouched. All extension logic remains written in Flick
0.4.0 and compiled with the official Flick JS backend; JavaScript is limited
to inline-FFI browser primitives, a two-line bootstrap and the esbuild
bundling step. The manifest, permissions, scope and user-visible feature set
are unchanged from v0.1.0.

v0.1.1 fixes two release-blocking defects found in the v0.1.0 review:

- **Near-linear range mapping.** The old token-to-text mapping called
  `List.find` over every text piece for every token and filtered all
  highlight pairs once per registry name (quadratic). `src/Highlight.fl` now
  binary-searches the ordered text pieces and groups ranges by highlight name
  in one pass into name-keyed `Chunk` buckets. Range semantics are unchanged:
  `[start, stop)` for the first piece, `(start, stop]` for the last,
  multi-node ranges and skipped missing endpoints are preserved.
- **React diff isolation by hunk and side.** `src/Surfaces.fl` used to
  concatenate every non-muted `.diff-text-inner` in a file region, ignoring
  `.diff-text-cell.hunk` boundaries and `code.addition` / `code.deletion`
  wrappers. A deleted `/*` could turn added code in another hunk or side into
  a comment (and the reviewer reproduced a lost `let` keyword on a live commit
  DOM). The React diff scanner now walks `.diff-text-cell.hunk` and
  `.diff-text-inner` in document order, flushes at every hunk header and side
  switch, keeps the legacy side-switch semantics (the last non-neutral side is
  retained through shared context, which is included once), and preserves the
  legacy diff path, eligibility checks, plain-line checks and size budgets.

### Performance evidence (real Chrome, live GitHub blob page)

Repeatable benchmark in `tests/live.mjs`: visible synthetic `.react-file-line`
rows on the live `.fl` blob page, each line `let vNNNNNN = 1` (four tokens:
keyword, function, operator, constant), five refreshes after one warm-up,
timed in-page from the DOM mutation that schedules the extension scan to the
replaced highlight registry, so each timing includes the 150 ms debounce.
Medians in milliseconds:

| Target | Bytes | Rows | Ranges | v0.1.0 median | v0.1.1 median |
| - | - | - | - | - | - |
| 20 KB | 20,479 | 1,280 | 5,120 | 196.4 ms | 194.3 ms |
| 60 KB | 61,439 | 3,840 | 15,360 | 315.0 ms | 258.1 ms |
| 120 KB | 122,879 | 7,680 | 30,720 | 604.2 ms | 371.4 ms |
| 240 KB | 245,759 | 15,360 | 61,440 | 1,960.8 ms | 631.2 ms |

Subtracting the fixed 150 ms debounce, the v0.1.0 scan cost grew from about
46 ms at 20 KB to 1,811 ms at 240 KB (roughly quadratic); v0.1.1 grows from
about 44 ms to 481 ms (linear within measurement noise). Both extensions
produced the same exact range counts and final-row token offsets in every
size, so the speed-up is not from skipped work. Individual samples and the
warm-up are recorded in `store/verification.md`.

### Regression coverage added

- **Deleted `/*` diff regression** using rows cloned from the live React
  commit diff DOM: a deleted `/*` opener/closer around an added
  `let greeting = "Hello"`, shared context, same-hunk multiline continuation,
  a new hunk resetting the same side, adjacent text nodes, interpolation and
  non-BMP UTF-16 offsets. The v0.1.0 extension fails these checks (the added
  `let` is swallowed into a comment); v0.1.1 passes them with exact keyword
  node/offset and pixel-color evidence.
- **Re-scan idempotency:** dispatch `turbo:load` on a stable highlighted blob,
  wait for actual replacement of a non-empty `Highlight` object, and compare
  registry names, counts, unique node identities, offsets, decoded row pixels
  and duplicate entries. v0.1.1 keeps 210 ranges, 10 names, identical nodes
  and a byte-identical pixel digest, with zero duplicates.
- **Selection/copy preservation:** real mouse drag over a highlighted blob
  row, copy with real `Ctrl+C`, trigger another proven rescan, and compare
  selection endpoints, selected text and fresh clipboard contents against the
  source. The selection (`start=122`, `end=158` on GitHub's focused read-only
  textarea) and copied `module Examples.Demo exposing (main)` text are
  unchanged after the rescan, with distinct clipboard sentinels before each
  copy.

### Verification

- `flick test`: **19/19** lexer tests pass.
- `flick fmt --check`: all files formatted.
- `flick check --warnings-as-errors`: passes.
- `python3 scripts/check.py`: package, manifest, ZIP and forbidden-code checks
  pass; `python3 scripts/package.py` rebuilds the ZIP byte-identically.
- Real Chrome end-to-end (`tests/live.mjs`, Chrome for Testing
  159.0.8154.112, headed under Xvfb, 1280 × 800): **118/118** checks pass on
  live github.com `.fl` blob, Markdown, PR, commit and compare pages, including
  pixel verification of painted highlights in light, dark and dark
  high-contrast themes, DOM/text unchanged, SPA away/back, rescan after node
  replacement, lazy-loaded diff rendering, exclusions, no extension-context
  errors and no extension-initiated network requests.
- Before/after regression: the same suite against the unpacked v0.1.0 ZIP
  reports **109/118** (the v0.1.0 version expectation and the eight new
  deleted-comment diff-regression checks fail), while the benchmark range and
  offset assertions still pass.
- Full evidence and commands: `store/verification.md` and `store/listing.md`.

### Package

- `flick-github-highlight-0.1.1.zip` (18,866 bytes) — Chrome Web Store
  package with `manifest.json` at the archive root (10 files, deterministic
  build). SHA-256:
  `6fd68762d54e75bd3f84d3d3028dafb23fe5b40635f7df246d798c9ecbef27fa`.
- Manifest version `0.1.1`; still no `permissions`, `host_permissions`,
  background worker, popup, options page, storage or remote code. The single
  content script matches `https://github.com/*`.
- Screenshots (1280 × 800, regenerated by the v0.1.1 E2E run):
  `blob-light.png`, `blob-dark.png`, `markdown-light.png`,
  `diff-pr-light.png`, `diff-commit-dark.png`.
- Icons: 16/32/48/128 px from the official Flick icon (MIT, see
  `THIRD_PARTY_NOTICES.md` and `assets/LICENSE`).

### Install

- **Chrome Web Store:** listing copy and submission steps are prepared in
  `store/`, but the owner has not submitted v0.1.1; no store URL exists yet.
- **Unpacked:** unzip `flick-github-highlight-0.1.1.zip`, open
  `chrome://extensions`, enable Developer mode, choose **Load unpacked** and
  select the unzipped folder. Alternatively build locally with
  `python3 scripts/package.py` and load `dist/extension/`.

### Privacy and permissions

No data collection, no storage, no network requests, no remote code. The
manifest declares no `permissions` or `host_permissions`; the single content
script matches `https://github.com/*`. The extension reads only the Flick code
already shown on the page and colors it locally. See `PRIVACY.md`. v0.1.1
adds no permissions or data practices; it changes only how highlight ranges
are computed.

### Known limitations

- Lexical highlighter, not a parser; contextual keywords are recognized in
  common positions only.
- Diff hunks are highlighted from the rendered fragments; a multi-line
  construct crossing an add/delete boundary or an omitted hunk line may differ
  from the full-file view. React diffs are now isolated per hunk and side;
  the legacy diff path is preserved.
- Inputs are capped (300,000 characters per surface, 600,000 per page); very
  large virtualized blobs only include rendered lines.
- Highlight colors depend on GitHub's current DOM structure; selectors cover
  the legacy and current React diff layouts observed in December 2026.
- No UI, palette selector, popup, storage or background worker in v0.1.1;
  those are planned for v0.1.2.
- Automated verification used Chrome for Testing 159 because the installed
  branded Chrome 159 ignores `--load-extension`; the extension package itself
  is the same one loaded through `chrome://extensions` → **Load unpacked**.

### Credits and license

- Project code: MIT (see `LICENSE`).
- Official Flick icon (MIT, Copyright (c) 2026 bondiano) and the Flick runtime
  embedded in the compiled bundle: see `THIRD_PARTY_NOTICES.md` and
  `assets/LICENSE`.
- Independent project, not affiliated with GitHub, Inc. or the Flick language
  maintainers.

## Release assets

| Asset | Description |
| - | - |
| `flick-github-highlight-0.1.1.zip` | Chrome Web Store-ready extension package (SHA-256 `6fd68762d54e75bd3f84d3d3028dafb23fe5b40635f7df246d798c9ecbef27fa`) |
| `blob-light.png` | `.fl` blob highlighting, light theme |
| `blob-dark.png` | `.fl` blob highlighting, dark theme |
| `markdown-light.png` | README `flick` fence, light theme |
| `diff-pr-light.png` | PR diff with `.fl` and non-`.fl` files, light theme |
| `diff-commit-dark.png` | Commit diff (React UI), dark theme |

The v0.1.0 tag and release remain available unchanged in history. v0.1.1
supersedes v0.1.0 for installation and submission.
