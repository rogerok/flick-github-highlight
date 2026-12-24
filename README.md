# Flick Syntax for GitHub

Syntax highlighting for the [Flick](https://flick-lang.dev/) programming
language on `github.com`. The extension is written in Flick 0.4.0 and colors
the Flick code GitHub shows as plain text using the browser's CSS Custom
Highlight API — without rewriting, wrapping or replacing GitHub's DOM. It
ships for Chrome 111+ and Firefox desktop 140+.

![Flick Syntax for GitHub on a .fl file in light theme](store/screenshots/blob-light.png)

## What it highlights

- **`.fl` files** in GitHub's blob (file) view.
- **`.fl` lines in diffs** on pull request *Files changed*, commit and compare
  pages.
- **Markdown fenced code blocks tagged `flick`** in READMEs, issues, pull
  request descriptions and comments, which GitHub renders as
  `<pre lang="flick">`.

Colors come from GitHub's own syntax palette
(`--color-prettylights-syntax-*`), so highlighting follows GitHub's light,
dark, dimmed and high-contrast themes. The extension only colors text GitHub
left plain: blocks that already contain syntax markup and files other than
`.fl` are skipped.

## v0.1.1 bug-fix release

Version 0.1.1 fixes two release-blocking defects found after v0.1.0 was
published:

- **Performance:** the old token-to-text mapping searched every text piece
  for every token and filtered all highlight pairs once per name (quadratic).
  It now binary-searches ordered text pieces and groups ranges by highlight
  name in one pass. In the repeatable 20/60/120/240 KB real-Chrome benchmark
  on the live `.fl` blob page, median refresh timings (including the 150 ms
  debounce) went from 196/315/604/1961 ms to 194/258/371/631 ms.
- **Diff isolation:** React diff surfaces were concatenated across hunk and
  old/new-side boundaries, so a deleted `/*` could turn added Flick code into
  a comment. Each React diff is now scanned per file, hunk and side, with
  shared context included once; the legacy diff path is unchanged.

The live regression suite now covers idempotent rescans, selection/copy
preservation across rescans, the 20–240 KB benchmark, and a deleted-comment
diff fixture cloned from live React diff rows. v0.1.1 changes no permissions,
manifest scope or user-visible features.

## Install

The extension is not yet published on the Chrome Web Store or on
addons.mozilla.org; version 0.1.1 is prepared for manual submission.
`python3 scripts/package.py` (see [Build](#build)) produces two unpacked
folders and matching ZIPs:

| Browser | Unpacked folder | ZIP |
| - | - | - |
| Chrome | `dist/extension/` | `dist/flick-github-highlight-0.1.1.zip` |
| Firefox | `dist/firefox/` | `dist/flick-github-highlight-0.1.1-firefox.zip` |

Every package has `manifest.json` at its root. The Firefox package contains
the same extension plus `browser_specific_settings.gecko` in the manifest:
stable ID `{7563c8c2-0e8f-443e-9119-3bcf8436e7de}`,
`strict_min_version: "140.0"`, and
`data_collection_permissions.required: ["none"]`.

### Chrome

1. Download the latest release ZIP from
   <https://github.com/rogerok/flick-github-highlight/releases> (or build it
   yourself, see [Build](#build)).
2. Unzip it; the folder must contain `manifest.json` at its root.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load
   unpacked** and select the unzipped folder (or `dist/extension` after a
   local build).
4. Open any `.fl` file, `.fl` diff, or a Markdown `flick` block on
   `https://github.com` and reload the page if it was already open.

Requires Chrome 111+ (a Chromium browser with the CSS Custom Highlight API).
Chrome's branded builds ignore `--load-extension`; use Developer mode or
Chrome for Testing for automated tests.

### Firefox

Requires Firefox desktop 140+ (the CSS Custom Highlight API is available from
Firefox 140; the bundle targets `firefox140`). The Firefox package is
unsigned and is loaded as a temporary add-on:

1. Build or unzip the Firefox package (or use `dist/firefox` after a local
   build).
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.
4. Allow the extension's site access for `https://github.com` if it is not
   granted automatically: open `about:addons`, select **Flick Syntax for
   GitHub**, open **Permissions** and enable the `github.com` host permission.
   Temporary installs do not show installation-time permission prompts. Then
   open or reload a `github.com` tab.
5. Temporary add-ons are removed when Firefox exits; repeat these steps after
   a restart.

For a permanent install or distribution, Mozilla must sign the extension
through addons.mozilla.org (AMO). Signing and AMO submission are not part of
this repository build; submit the Firefox ZIP to AMO for signing. The
extension itself makes no network requests.

## Usage

There is no UI, popup, options page or keyboard shortcut in v0.1.1. Once
installed, highlights appear automatically on supported GitHub surfaces and
update as GitHub's single-page navigation and lazy-loaded diff chunks render
new content. Toggling GitHub's theme changes the colors automatically.

To stop it, disable or remove the extension in `chrome://extensions` (Chrome)
or remove the temporary add-on in `about:debugging#/runtime/this-firefox`
(Firefox).

For example, a fenced block like this in any README, issue or pull request on
GitHub is highlighted:

```flick
module Greeting exposing (main)

import Host

/// Greets the reader.
greet : String -> String
let greet name = "Hello, \{name}!"

main : Unit ->{Host.Console} Unit
let main () = Host.Console.stdout_line (greet "Flick")
```

## Build

Prerequisites: Flick CLI 0.4.0 on `PATH`, Node.js 24, pnpm 12, Python 3.

```sh
pnpm install --frozen-lockfile   # pinned runtime, esbuild and test tools
flick install --locked           # pinned std and js packages
flick test                       # lexer unit tests
python3 scripts/package.py       # release build + dist/extension + dist/firefox + ZIPs
python3 scripts/check.py         # manifest/package/bundle/hygiene checks for both
```

`scripts/package.py` runs the official Flick 0.4.0 JS backend
(`flick build --profile release`), producing ES modules in `dist/`, then
bundles them with the pinned `@flick-lang/runtime` into one browser IIFE with
the pinned esbuild dev dependency, targeting `chrome111,firefox140`. The
result is staged twice: `dist/extension/` for Chrome (**Load unpacked**) and
`dist/firefox/` for Firefox with the Gecko metadata added to the manifest.
Each stage is zipped deterministically with `manifest.json` at the archive
root: `dist/flick-github-highlight-<version>.zip` for Chrome and
`dist/flick-github-highlight-<version>-firefox.zip` for Firefox. Binary ZIPs
are not committed to git (`store/*.zip` is gitignored); published packages live
in [GitHub Releases](https://github.com/rogerok/flick-github-highlight/releases)
and CI workflow artifacts. `flick.lock` pins Flick dependencies;
`pnpm-lock.yaml` pins the JavaScript toolchain.

Icons: `node scripts/make-icons.mjs` (or
`CHROME_PATH=/path/to/chrome node scripts/make-icons.mjs`) rasterizes the
official Flick icon into `extension/icons/` and `store/icon.png`.

The Chrome Web Store listing text, permission justifications, manual submission
steps, icon and screenshots live in [`store/`](store/).

### Automated builds and one-click GitHub Releases

- [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `flick run ci`,
  `scripts/package.py`, `scripts/check.py` and `node tests/dom.mjs` on every
  push to `main` and pull request, uploading both Chrome and Firefox ZIPs as
  the `extension-packages` workflow artifact.
- [`.github/workflows/release.yml`](.github/workflows/release.yml) cuts and
  publishes a release in one click from **Actions → Release → Run workflow**
  on `main` (`patch` / `minor` / `major`): it bumps the version via
  `scripts/bump.py` (`extension/manifest.json`, `package.json`, `PRIVACY.md`),
  runs the full verify chain, commits and pushes the `vX.Y.Z` tag, generates
  `SHA256SUMS.txt`, and publishes the GitHub Release with both browser ZIPs,
  checksums and store screenshots attached. It also runs on manual `vX.Y.Z` tag
  pushes or with `bump: existing-tag`.

## Test

```sh
flick test                         # 19 lexer tests
python3 scripts/check.py           # package / static checks for both browsers
CHROME_PATH=/path/to/chrome-for-testing/chrome xvfb-run -a -s '-screen 0 1600x1000x24' \
  node tests/live.mjs              # real-Chrome end-to-end verification
FIREFOX_PATH=/path/to/firefox \
  node tests/firefox.mjs           # real-Firefox end-to-end verification
```

`tests/live.mjs` loads `dist/extension` into Chrome for Testing, visits live
GitHub `.fl` blob, Markdown, PR, commit and compare pages, and verifies
visible paint (pixel colors against GitHub's palette), DOM unchanged, no
console errors, no extension network requests, theme switching, SPA
navigation, rescan after mutations, idempotent rescan after `turbo:load`,
selection and `Ctrl+C` copy preservation, the 20–240 KB refresh benchmark,
and the deleted-`/*` React diff regression. It also writes the store
screenshots. The current suite has **118** checks; the latest measured
evidence is recorded in
[`store/verification.md`](store/verification.md).

`tests/firefox.mjs` starts `FIREFOX_PATH` headless with a disposable profile,
installs `dist/firefox/` as a temporary add-on through raw WebDriver BiDi
(`webExtension.install`), checks that the returned ID equals the manifest's
stable Gecko ID, and verifies the installed content script on live github.com
pages: the `.fl` blob, README `flick` fence, PR files, fixture commit and
compare diffs, native `CSS.highlights` ranges, painted pixels, unchanged text
and markup, selection across a rescan, fresh ranges after DOM replacement, and
the `.fln`, `.flick`, raw.githubusercontent.com and search negative controls.
It uses the same live URLs as `tests/live.mjs` and needs network access to
github.com. It was verified on Firefox 140.0, 146.0.1 and 151.0 (52 checks).
Signing and AMO submission are not covered; unsigned temporary installs are
removed on restart.

## Code review with Sych

Pull requests are reviewed by [Sych](https://github.com/bondiano/sych) 0.3.0
using the repository policy in [`.sych/config.yaml`](.sych/config.yaml),
[`.sych/rules.yaml`](.sych/rules.yaml) and
[`.sych/contracts/highlight-invariants.md`](.sych/contracts/highlight-invariants.md).
The CI workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is
independent of the review and never needs the provider key.

### Triggers

- `pull_request_target` (`opened`, `synchronize`, `reopened`,
  `ready_for_review`) reviews open, non-draft, same-repository pull requests
  targeting `main`; Dependabot pull requests are skipped.
- An issue comment triggers a review only when its exact body is `/sych`,
  `/sych review` or `/sych rerun`, its author is an OWNER, MEMBER or
  COLLABORATOR, and the thread belongs to an open, non-draft, same-repository
  pull request targeting `main`.
- Both paths verify the pull request through the GitHub API before running.
  Without the `SYCH_OPENCODE_GO_KEY` secret the job warns and skips.

### What runs where

The job checks out the trusted `main` branch (never PR code), installs the
pinned Sych 0.3.0 release after checking its SHA-256, and reviews with
[`scripts/sych-ci.yaml`](scripts/sych-ci.yaml) and the `cheap_go` profile.
Repository policy comes from Sych's target tip, not from the pull request.
Execution profiles are disabled, repository dependencies are not installed,
and the SQLite state lives only in the temporary runner directory. The review
bundle is uploaded as an artifact.

The external
[`scripts/sych-pr-review.py`](https://github.com/rogerok/flick-void/blob/70f0bc97e77cc7207317e5e3a70f40b9cb78666d/scripts/sych-pr-review.py)
handler handles publication: it upserts one summary comment and deduplicates
inline comments by finding fingerprint. CI downloads that file at commit
`70f0bc97e77cc7207317e5e3a70f40b9cb78666d` and verifies its SHA-256 before the
review step receives the provider key. The workflow runs `sych review` itself
so it can re-check that the pull request is still open and that its head is the
commit Sych reviewed; a moved head skips publication and the new head's own run
takes over. It then calls the handler with `--from-json` to publish the
already-reviewed report.

Sych sends the pull request diff, changed files and repository policy to the
configured OpenCode Go provider (model `deepseek-v4.1-flash`). CI does not
execute PR code, install its dependencies, or store raw prompts and responses.

Set the key once per repository in **Settings → Secrets and variables →
Actions → New repository secret**: name `SYCH_OPENCODE_GO_KEY`, value from the
OpenCode Go console. Do not commit it.

### Local review

Install Sych 0.3.0 and export the key plus a temporary SQLite path:

```sh
export SYCH_OPENCODE_GO_KEY=...
export SYCH_DATABASE_URL="sqlite:///tmp/sych-local.db"
sych config validate --repo .
sych db migrate --config scripts/sych-ci.yaml
sych review --config scripts/sych-ci.yaml --models cheap_go
```

The review command uses the policy at the target tip (`main`). While preparing
a policy change that is not on `main` yet, review the committed policy under
test with `--policy-ref HEAD`; use `--worktree` (and the same flags) to include
uncommitted edits. Semantic analysis is on by default and downloads its pinned
linters on first use; pass `--semantic off` for a quick model-only run.

## Architecture

All extension logic is written in Flick 0.4.0 (`.fl`); JavaScript is limited
to inline-FFI bindings for primitive browser APIs and a two-line bootstrap.

| File | Role |
| - | - |
| `src/Lexer.fl` | Original lexical scanner (no third-party highlighting engine): comments (line, doc, nested block), strings (normal, raw, triple, escapes, `\{...}` interpolation holes), char literals vs loop labels, decimal/float/hex/oct/bin/bigint/underscored numbers, reserved and contextual keywords, capitalized names, function/member/value classification, operators, punctuation, attributes, placeholders. A single pass over UTF-16 code units, stack-safe through a trampoline. |
| `src/Browser.fl` | Thin inline-FFI primitives: `querySelectorAll`, node traversal, `Range`, `CSS.highlights`, timer and `MutationObserver`/SPA event wiring. Nothing here reads network or storage. |
| `src/Surfaces.fl` | Finds the three surfaces, joins rendered lines with mapped synthetic newlines, groups diff lines per hunk and side in both the legacy and current React diff DOM, skips already-highlighted or non-`.fl` content, caps huge inputs. |
| `src/Highlight.fl` | Binary-searches ordered text pieces for each token's UTF-16 `Range` boundaries, groups ranges by highlight name in one pass and registers 12 namespaced `Highlight` objects. |
| `src/Main.fl` | Entry point: first scan, debounced rescan on DOM/SPA changes. |
| `extension/highlight.css` | `::highlight(...)` paints using GitHub's syntax palette variables. |
| `extension/start.js` | Minimal bootstrap that calls the compiled `main` once. |
| `extension/manifest.json` | Chrome `manifest.json`: MV3, content script only on `https://github.com/*`, no permissions, no background, no UI. `scripts/package.py` adds the Firefox-only `browser_specific_settings.gecko` metadata for `dist/firefox/`. |

At runtime the content script keeps no DOM references between scans: every
rescan recomputes surfaces and ranges from the live DOM, so React re-renders,
lazy-loaded diff chunks and SPA navigation never leave stale highlights. It
only deletes its own `flick-gh-*` entries from `CSS.highlights`.

## Limitations

- **Lexical, not semantic.** Highlighting is token-based; it is not a parser
  and has no type information. Some contextual keywords are recognized only in
  common positions (for example `loop {`, `private module`, test DSL heads,
  foreign metadata lines).
- **Diffs are fragments.** Each hunk is lexed from the rendered lines, split
  between the old and new side where additions and deletions meet. Multi-line
  constructs that span such a split (or omitted hunk lines) may highlight
  differently from the full file.
- **Large inputs are bounded.** A single surface over 300,000 UTF-16 code
  units is skipped, and a page is capped at 600,000 units. Very large
  virtualized blob views only include the rendered lines.
- **Scope.** Only `.fl` files and fences tagged exactly `flick`; `.flick`,
  `.fln`, GitHub Enterprise hosts, raw.githubusercontent.com and GitHub search
  pages are excluded. Markdown blocks that GitHub has already turned into
  syntax-marked DOM are left untouched.
- **GitHub DOM dependency.** GitHub changes its code-view markup from time to
  time; the selectors cover the legacy diff DOM and the current React diff DOM
  as observed in December 2026. A GitHub redesign may require a selector
  update.
- **No user interface in v0.1.1.** No popup, options, palette choice, storage
  or background worker.
- **Firefox is temporary unless signed.** Firefox desktop 140+ is supported;
  unsigned temporary installs are removed when Firefox exits. Permanent
  installation and distribution require Mozilla signing through AMO, which is
  not part of this build. Firefox below 140 is unsupported because it lacks the
  CSS Custom Highlight API.
- **Color coverage.** Only token classes with a CSS rule are painted;
  punctuation and whitespace stay GitHub's default color.

## Privacy

No data collection, no network requests, no storage, no analytics. The
extension reads only Flick code already rendered on the GitHub page and
computes highlights locally. See [PRIVACY.md](PRIVACY.md).

## Permissions

The manifest declares no `permissions` or `host_permissions`. The single
content script matches `https://github.com/*`, which Chrome shows as permission
to read and change data on github.com. The script reads displayed code and
registers CSS highlights; it does not modify site data or page DOM. Firefox
treats the content-script match as a host permission request, so its host
access for `github.com` may need to be allowed in `about:addons` after a
temporary install.

## Roadmap

- **v0.1.2 (planned, not in this release):** additional syntax palettes and a
  small popup for choosing the palette, stored locally. v0.1.1 is the
  bug-fix release described above.

## Credits and license

- The extension is an independent project, not affiliated with GitHub, Inc.
  or the Flick language maintainers.
- Icons are derived from the official Flick icon (MIT, Copyright (c) 2026
  bondiano) from
  <https://github.com/bondiano/flick-lang/tree/main/editors/vscode/icons>;
  see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and
  [`assets/LICENSE`](assets/LICENSE).
- The compiled bundle embeds Flick's generated runtime (MIT).
- Project code is released under the [MIT License](LICENSE).
