# GitHub Release notes — v0.1.0

**Title:** Flick Syntax for GitHub v0.1.0

**Tag:** `v0.1.0`

## Release notes

Flick Syntax for GitHub v0.1.0 is the first release of a Manifest V3 Chrome
extension that adds Flick syntax highlighting to GitHub while leaving GitHub's
DOM and code text untouched. All extension logic is written in Flick 0.4.0 and
compiled with the official Flick JS backend; JavaScript is limited to inline-FFI
browser primitives, a two-line bootstrap and the esbuild bundling step.

### Highlights

- Colors `.fl` files in GitHub's blob file view.
- Colors `.fl` lines in pull request, commit and compare diffs (legacy diff DOM
  and the current React diff DOM).
- Colors Markdown fenced code blocks tagged `flick` (`<pre lang="flick">`) in
  READMEs, issues, pull request descriptions and comments.
- Uses the CSS Custom Highlight API only; no innerHTML, span wrapping or text
  replacement.
- Follows GitHub's light, dark, dimmed and high-contrast syntax palette via
  `--color-prettylights-syntax-*` variables.
- Rescans after DOM mutations and same-document SPA navigation, so React
  re-renders and lazy-loaded diffs do not leave stale highlights or duplicates.
- No popup, options page, background worker, storage, network access or
  permissions. The only match is `https://github.com/*`.
- Excludes `.flick`, `.fln`, raw.githubusercontent.com, GitHub Enterprise hosts
  and GitHub search pages, and skips code blocks GitHub already highlighted.
- Own lexer in Flick: line/doc/nested block comments, normal/raw/triple strings,
  escapes and `\{...}` interpolation holes, char literals vs labels, decimal,
  float, hex, octal, binary, bigint and underscored numbers, reserved and
  contextual keywords, types, functions, members, labels, placeholders,
  operators, attributes and punctuation.

### Surfaces verified on live GitHub

| Surface | Example | Highlight ranges |
| - | - | - |
| `.fl` blob | [examples/demo.fl](https://github.com/rogerok/flick-github-highlight/blob/main/examples/demo.fl) | 210 ranges, 10 token families |
| Markdown `flick` fence | [README](https://github.com/rogerok/flick-github-highlight) | 32 ranges, 8 token families |
| PR files diff | [fixture PR #1](https://github.com/rogerok/flick-github-highlight/pull/1/files) | 45 ranges, 9 token families |
| Commit diff (React UI) | [commit c481fdc](https://github.com/rogerok/flick-github-highlight/commit/c481fdcb07d58a7a309871b1fbc8dea1456bb4d3) | 45 ranges, 9 token families |
| Compare diff | [main...fixture/fl-diff-demo](https://github.com/rogerok/flick-github-highlight/compare/main...fixture/fl-diff-demo) | 45 ranges, 9 token families |

The fixture PR was created only to provide live `.fl` diffs for testing and
was closed without merging; the branch remains for reproducible URLs.

### Verification

- `flick test`: **19/19** lexer tests pass.
- `python3 scripts/check.py`: package, manifest, ZIP and forbidden-code checks
  pass.
- Real Chrome end-to-end (`tests/live.mjs`, Chrome for Testing 159.0.8154.112,
  headed under Xvfb, 1280 × 800): **77/77** checks pass, including pixel
  verification of painted highlights in light, dark and dark high-contrast
  themes, DOM/text unchanged, SPA away/back, rescan after node replacement,
  lazy-loaded diff rendering, exclusion cases, no extension-context errors and
  no extension-initiated network requests.
- Full evidence and commands: [`store/verification.md`](verification.md) and
  [`store/listing.md`](listing.md).

### Package

- `flick-github-highlight-0.1.0.zip` — Chrome Web Store package with
  `manifest.json` at the archive root (10 files, deterministic build).
  SHA-256: `fa609cc5fd5c554beee5e5832938afbf7bb13d61a8c36c4ce4a3271982fa0d1b`.
- Screenshots (1280 × 800): `blob-light.png`, `blob-dark.png`,
  `markdown-light.png`, `diff-pr-light.png`, `diff-commit-dark.png`.
- Icons: 16/32/48/128 px from the official Flick icon (MIT, see
  `THIRD_PARTY_NOTICES.md` and `assets/LICENSE`).

### Install

- **Chrome Web Store:** listing prepared, not yet submitted by the owner. Check
  the repository's README for the store URL after approval.
- **Unpacked:** unzip `flick-github-highlight-0.1.0.zip`, open
  `chrome://extensions`, enable Developer mode, choose **Load unpacked** and
  select the unzipped folder. Alternatively build locally with
  `python3 scripts/package.py` and load `dist/extension/`.

### Privacy and permissions

No data collection, no storage, no network requests, no remote code. The
manifest declares no `permissions` or `host_permissions`; the single content
script matches `https://github.com/*`. The extension reads only the Flick code
already shown on the page and colors it locally. See `PRIVACY.md`.

### Known limitations

- Lexical highlighter, not a parser; contextual keywords are recognized in
  common positions only.
- Diff hunks are highlighted from the rendered fragments; a multi-line
  construct crossing an add/delete boundary or an omitted hunk line may differ
  from the full-file view.
- Inputs are capped (300,000 characters per surface, 600,000 per page); very
  large virtualized blobs only include rendered lines.
- Highlight colors depend on GitHub's current DOM structure; selectors cover
  the legacy and current React diff layouts observed in December 2026.
- No UI, palette selector, storage or background worker until the planned
  v0.1.1.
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
| `flick-github-highlight-0.1.0.zip` | Chrome Web Store-ready extension package |
| `blob-light.png` | `.fl` blob highlighting, light theme |
| `blob-dark.png` | `.fl` blob highlighting, dark theme |
| `markdown-light.png` | README `flick` fence, light theme |
| `diff-pr-light.png` | PR diff with `.fl` and non-`.fl` files, light theme |
| `diff-commit-dark.png` | Commit diff (React UI), dark theme |
