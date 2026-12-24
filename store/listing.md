# Chrome Web Store listing — Flick Syntax for GitHub 0.1.1

The owner uploads the package and clicks **Submit** manually. This file holds
copy-ready values for the Developer Dashboard. Everything is in English.

## Item fields

| Field | Value |
| - | - |
| Name | `Flick Syntax for GitHub` |
| Short description (summary) | `Syntax highlighting for Flick (.fl) files and code blocks on GitHub.` |
| Version | `0.1.1` (read from the uploaded manifest) |
| Category | Developer Tools |
| Language | English |
| Price | Free |
| Visibility | Public |
| Homepage URL | `https://github.com/rogerok/flick-github-highlight` |
| Support URL | `https://github.com/rogerok/flick-github-highlight/issues` |
| Privacy policy URL | `https://github.com/rogerok/flick-github-highlight/blob/main/PRIVACY.md` |
| Icon | `store/icon.png` (128 × 128 PNG) |
| Mature content | No |
| Promotional images | None provided (optional) |

## Screenshots (upload in this order)

1. `store/screenshots/blob-light.png` — `.fl` blob view in light theme
2. `store/screenshots/blob-dark.png` — the same `.fl` blob view in dark theme
3. `store/screenshots/markdown-light.png` — README fenced block tagged `flick`
4. `store/screenshots/diff-pr-light.png` — pull request diff of a `.fl` file (with a non-`.fl` file left untouched)
5. `store/screenshots/diff-commit-dark.png` — commit diff of a `.fl` file in dark theme

All five are 1280 × 800 PNG. The store allows 1–5 screenshots of 1280 × 800 or
640 × 400.

## Detailed description (copy-ready)

```text
Flick Syntax for GitHub adds syntax highlighting for the Flick programming language to github.com, locally in your browser, without changing the page's code.

GitHub currently displays Flick source as plain text. This extension colors it where GitHub shows it:

• .fl files in the repository blob file view
• .fl lines in pull request, commit and compare diffs
• Markdown fenced code blocks tagged `flick` in READMEs, issues, pull request descriptions and comments

Highlights use colors from GitHub's own syntax palette, so they follow the light, dark, dimmed and high-contrast theme selected on GitHub. They are painted with the browser's CSS Custom Highlight API. The extension never rewrites, replaces, wraps or alters GitHub's code DOM or text, skips blocks that GitHub has already syntax-highlighted, and never processes files that are not .fl.

Version 0.1.1 is a small bug-fix release. It adds no popup, options page, background service worker, storage or permission request. The extension runs only on https://github.com/*, reads only the Flick code already displayed on the page, and does all of its work locally. It makes no network requests and collects, stores and transmits no data. Version 0.1.1 corrects highlight performance on large files and isolates diff hunks and sides so a deleted comment cannot affect added code. GitHub Enterprise hosts, raw.githubusercontent.com, GitHub search results, .flick files and .fln files are outside its scope. Additional syntax palettes and a popup are planned for v0.1.2, not this release.

The extension is an independent project and is not affiliated with GitHub, Inc. or with the Flick language maintainers. Its icons are derived from the official Flick icon under the MIT license.

Source code, build instructions and privacy policy:
https://github.com/rogerok/flick-github-highlight

Privacy policy:
https://github.com/rogerok/flick-github-highlight/blob/main/PRIVACY.md
```

## Single purpose statement

```text
Flick Syntax for GitHub has one purpose: to syntax-highlight Flick source code that is already displayed on github.com (.fl blob files, .fl lines in diffs, and Markdown code blocks tagged flick) using the browser's CSS Custom Highlight API, without modifying page content or collecting data.
```

## Permission justifications

**Declared API permissions:** none. There is no `permissions`,
`host_permissions`, `optional_permissions`, `background`, `action`,
`options_page`, `options_ui`, `storage` or `web_accessible_resources` entry in
the manifest.

**Host access (`https://github.com/*`)** — the extension has one content script
declared for `https://github.com/*`:

```text
The content script runs only on github.com to find plain-text Flick code that GitHub already displays in .fl files, .fl diffs and Markdown code blocks tagged `flick`, and to color that text with CSS Custom Highlight API ranges. It reads only that displayed code and the surrounding DOM structure needed to locate it. It does not change site data, has no background worker or network code, and is never injected on any other host.
```

## Privacy practices (Developer Dashboard answers)

| Question | Answer |
| - | - |
| Does the extension collect or use user data? | No |
| What user data does it collect? | None — leave every data category unchecked |
| Is any data sold to third parties? | No |
| Is any data used or transferred for purposes unrelated to the single purpose? | No |
| Is any data used or transferred to determine creditworthiness or for lending? | No |
| Remote code | No. All code is included in the installed package; nothing is fetched or evaluated remotely. |
| Privacy policy | `https://github.com/rogerok/flick-github-highlight/blob/main/PRIVACY.md` |
| Data encryption / retention / deletion | Not applicable: no data is collected, stored or transmitted. |

The extension uses no analytics, telemetry, cookies, local storage, IndexedDB,
`chrome.storage`, accounts or advertising. It has no server component.

## Certification statements

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes unrelated to the extension's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Distribution

| Field | Value |
| - | - |
| Visibility | Public |
| Regions | All regions |
| Pricing | Free |
| In-app purchases | No |
| Deferred payments | No |

## Review notes for the Chrome Web Store reviewer

```text
No login or test account is required. Install the extension, then open either of these public pages on github.com:

• https://github.com/rogerok/flick-github-highlight/blob/main/examples/demo.fl
• https://github.com/rogerok/flick-github-highlight

The Flick code is colored with GitHub's syntax colors in the current GitHub theme. Viewing the page source or inspecting the code lines shows that no markup or text was added or changed: the colors come from CSS Custom Highlight API entries registered by the content script. Diff and SPA behavior can be checked on:
• https://github.com/rogerok/flick-github-highlight/pull/1/files (fixture PR, closed without merging)
• https://github.com/rogerok/flick-github-highlight/compare/main...fixture/fl-diff-demo
```

## What not to claim

- Do not claim the extension is available on the Chrome Web Store until the
  owner's submission has been approved and the listing URL exists.
- Do not add permissions, a popup, options, storage or a background worker to
  this v0.1.1 listing; those belong to the planned v0.1.2.
