# Flick Syntax for GitHub — Highlight Invariants

This contract records the non-negotiable boundaries Sych enforces for the
Chrome and Firefox extension packages (see `README.md`, `PRIVACY.md`,
`AGENTS.md` and `scripts/check.py`). The extension is a Manifest V3 content
script for `github.com` only: it reads Flick code already rendered by GitHub
and paints it with the CSS Custom Highlight API. Nothing here is optional for a
release.

## 1. Manifest V3 and host scope (HL-01)

- `extension/manifest.json` stays Chrome-only (no `browser_specific_settings`),
  Manifest V3 at the current release version matching `package.json`, and
  declares exactly one content script.
- `dist/firefox/manifest.json` is derived by `scripts/package.py` from
  `extension/manifest.json` by adding only the pinned
  `browser_specific_settings.gecko` metadata (`id`, `strict_min_version`, and
  `data_collection_permissions: { required: ["none"] }`).
- The content script's match pattern is only `https://github.com/*`; it has no
  `exclude_matches`, `all_frames`, `match_origin_as_fallback`,
  `match_about_blank`, or non-ISOLATED world.
- Neither manifest declares `permissions`, `host_permissions`,
  `optional_permissions`, `background`, `action`, options page, `storage`,
  `web_accessible_resources`, devtools page or side panel.
- The content script injects `flick-github-highlight.js` then `start.js`, uses
  `highlight.css`, and runs at `document_idle`.
- `scripts/check.py` keeps enforcing both Chrome and Firefox manifest shapes
  against `package.json`'s version, and the package checks run before release.

## 2. No network, storage, telemetry or remote code (HL-02)

- The extension makes no network requests: no `fetch`, `XMLHttpRequest`,
  `WebSocket`, `sendBeacon`, remote import, `importScripts`, `require` of
  remote code, or absolute `http(s)://` URLs.
- It uses no browser storage and no privileged `chrome.*` API. There is no
  background worker, analytics or telemetry.
- It executes no remote or dynamic code: no `eval`, no `new Function`, no
  dynamic `import()`.
- `extension/highlight.css` loads no external resource (`url(`, `@import`,
  `@font-face`).
- It reads only code GitHub already rendered plus surrounding DOM structure; it
  does not read selection, clipboard, typed input, cookies or `localStorage`.
- `scripts/check.py` scans the shipped sources and the compiled bundle for the
  forbidden constructs above.

## 3. CSS Custom Highlights, never DOM mutation (HL-03)

- Highlighting reads the live DOM and registers only the extension's own
  namespaced names: `flick-gh-comment`, `flick-gh-string`,
  `flick-gh-constant`, `flick-gh-keyword`, `flick-gh-operator`,
  `flick-gh-type`, `flick-gh-function`, `flick-gh-variable`,
  `flick-gh-member`, `flick-gh-label`, `flick-gh-placeholder` and
  `flick-gh-attribute`.
- The only DOM-adjacent writes are `CSS.highlights.set` and
  `CSS.highlights.delete` for those names. The extension never adds, removes,
  replaces, wraps, restyles or sets attributes on page nodes, and never writes
  HTML.
- `extension/highlight.css` contains only `::highlight(flick-gh-*)` rules
  painting with GitHub's `--color-prettylights-syntax-*` variables.
- `scripts/check.py` rejects DOM-insertion and HTML-mutation APIs in
  `start.js` and the compiled bundle and parses `extension/highlight.css` to
  ensure every rule is an allowlisted `::highlight(flick-gh-*)` rule painting
  only `color: var(--color-prettylights-syntax-...)`.

## 4. UTF-16 offsets and the `.fl`/`flick` scope (HL-04)

- Token offsets, `Range` boundaries and caps are UTF-16 code-unit counts
  (`String.length`, `String.char_code_at`, DOM offsets), never Unicode
  code-point or byte offsets. Every token maps through the per-text-node
  `Piece` offsets of its surface.
- Surfaces are limited to:
  - plain Markdown `<pre lang="flick">` blocks (not `flick` fences rendered
    with syntax markup),
  - `.fl` blob and blame lines in `/blob/` and `/blame/` paths,
  - `.fl` files in the legacy diff DOM (`data-file-type=".fl"`, or falling back
    to `data-tagsearch-path` ending `.fl` when `data-file-type` is absent),
  - `.fl` files in the current React diff DOM (region label ending `.fl`).
- Lines or containers that already contain GitHub `pl-*` syntax markup are
  skipped, while GitHub word-diff emphasis spans (`<span class="x ...">`)
  inside modified `.fl` diff lines are allowed and highlighted. `.fln`,
  `.flick`, GitHub Enterprise hosts, `raw.githubusercontent.com` and `/search`
  paths stay untouched.
- A single surface over 300000 UTF-16 units is skipped; a page is capped at a
  600000-unit budget. Surfaces are never truncated mid-token.

## 5. Flick-first implementation (HL-05)

- All extension behavior (lexing, surface detection, range mapping, refresh
  scheduling) lives in `src/*.fl`.
- JavaScript is limited to the thin inline-FFI wrappers in `src/Browser.fl` and
  the minimal `extension/start.js` bootstrap, which calls
  `FlickGitHubHighlight.main()` exactly once and contains no extension logic.
- The toolchain stays pinned: Flick 0.4.0 for `std`/`js`, compiler and
  `@flick-lang/runtime`, and pnpm 12.16.1 in `package.json`.

## 6. Autonomous release ZIPs (HL-06)

- `scripts/package.py` stages exactly `manifest.json`,
  `flick-github-highlight.js`, `start.js`, `highlight.css`, the four icons,
  `LICENSE` and `THIRD_PARTY_NOTICES.md` in `dist/extension/` (Chrome) and
  `dist/firefox/` (Firefox, with `browser_specific_settings.gecko` added to
  `manifest.json` and all other assets byte-identical).
- Both ZIPs (`dist/flick-github-highlight-<version>.zip` and
  `dist/flick-github-highlight-<version>-firefox.zip`) are deterministic:
  sorted entries, fixed timestamp `(2000,1,1,0,0,0)`, manifest at the archive
  root, no extra or missing files.
- The build copies only the Chrome ZIP byte-for-byte to `store/` (Firefox ZIPs
  are never copied to `store/`); `scripts/check.py` verifies both staged
  directories and ZIPs (layout, byte equality, timestamps, size, and Chrome-only
  `store/`), CI runs `git diff --exit-code store/` to reject stale committed
  ZIPs, and the packages need no network or runtime download to load.
