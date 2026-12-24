# Privacy Policy — Flick Syntax for GitHub

**Effective date:** 2026-12-24
**Extension version:** 0.1.1

Flick Syntax for GitHub does not collect, store, share, or transmit any
personal data or any other data.

## What the extension reads

The extension runs a content script only on pages under
`https://github.com/*`. It reads the Flick source code that GitHub already
displays on the page — the text of `.fl` files, `.fl` lines in pull request,
commit and compare diffs, and Markdown code blocks tagged `flick` — together
with the surrounding DOM structure (element names, classes and attributes) so
it can find those code surfaces.

## What it does with that data

Everything happens locally in your browser. The extension computes token
ranges in memory and registers them with the browser's CSS Custom Highlight
API so the text is painted with GitHub's own syntax colors. It does not
modify, replace, wrap or remove GitHub's DOM or text, and it does not read
selection, clipboard, typed input, cookies, localStorage, or any other page
data.

## No collection, storage, or transfer

- **No data collection/analytics/telemetry.** None.
- **No network requests.** The extension makes no requests and ships no
  remote code or third-party scripts. Its compiled JavaScript bundle and
  stylesheet are part of the extension package.
- **No storage.** It does not use cookies, localStorage, IndexedDB, or the
  `chrome.storage` API, and it has no background worker.
- **No selling or sharing of data.** Nothing is collected, so nothing can be
  sold or shared.
- **No remote code.** The content script only executes the code included in
  the installed package.

## Permissions and scope

The Manifest V3 manifest declares no `permissions` or `host_permissions`. The
only access is the content script match pattern `https://github.com/*`, which
is needed to read displayed Flick code and color it locally. GitHub
Enterprise hosts, `raw.githubusercontent.com`, GitHub search pages, and files
with extensions other than `.fl` are outside the extension's scope.

## Changes

Any future version that changes these practices (for example the planned
palette selector and popup in v0.1.2) will update this policy and its store
listing before release. Version 0.1.1 is a bug-fix release that changes only
how the extension computes highlight ranges; it adds no permissions, storage,
network access or data collection.

## Contact

Questions or issues: <https://github.com/rogerok/flick-github-highlight/issues>

Flick Syntax for GitHub is an independent project. It is not affiliated with
GitHub, Inc. or with the Flick language maintainers.
