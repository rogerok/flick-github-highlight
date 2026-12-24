# Submitting Flick Syntax for GitHub v0.1.1 to the Chrome Web Store

The owner (`rogerok`) performs the upload and clicks **Submit**. Nothing in
this repository uploads to the Chrome Web Store automatically, and v0.1.1 has
not been submitted yet. v0.1.1 is the bug-fix release that supersedes v0.1.0
for submission; the v0.1.0 tag and release remain unchanged in history.

## Before starting

- Chrome Web Store developer account: registered (owner's account).
- Package: `flick-github-highlight-<version>.zip` downloaded from the
  corresponding GitHub Release (or built locally into `dist/` via
  `python3 scripts/package.py`, verified with `python3 scripts/check.py` →
  `OK: package checks passed`).
  - Manifest at the archive root; 10 files: `manifest.json`,
    `flick-github-highlight.js`, `start.js`, `highlight.css`,
    `icons/icon-{16,32,48,128}.png`, `LICENSE`, `THIRD_PARTY_NOTICES.md`.
  - Verify the download against `SHA256SUMS.txt` attached to the release
    (run from the directory containing both downloaded files):
    `sha256sum -c --ignore-missing SHA256SUMS.txt`.
- Listing copy, permission justifications, privacy answers, review notes:
  [`listing.md`](listing.md).
- Icon: `store/icon.png` (128 × 128).
- Screenshots: `store/screenshots/blob-light.png`, `blob-dark.png`,
  `markdown-light.png`, `diff-pr-light.png`, `diff-commit-dark.png`
  (1280 × 800 each).
- Privacy policy: [`../PRIVACY.md`](../PRIVACY.md) at
  <https://github.com/rogerok/flick-github-highlight/blob/main/PRIVACY.md>.

## Steps

1. **Confirm the release is public.** Open
   <https://github.com/rogerok/flick-github-highlight/releases/tag/v0.1.1>
   and check that the ZIP, screenshots and tag are present. Confirm the ZIP
   hash if you downloaded it from the release:
   `sha256sum flick-github-highlight-0.1.1.zip`.
2. **Open the Developer Dashboard** at
   <https://chrome.google.com/webstore/devconsole> with the owner's account,
   and choose **Add new item**.
3. **Upload** `flick-github-highlight-<version>.zip` (downloaded from the
   GitHub Release or built into `dist/`). The dashboard should read
   `Flick Syntax for GitHub` and the release version from the manifest. Do not
   add any permission that is not already in the manifest.
4. **Store listing tab.** Fill:
   - Name, summary and detailed description from `listing.md`.
   - Category: **Developer Tools**; language: **English**; price: **Free**.
   - Homepage URL, Support URL and Privacy policy URL from `listing.md`.
   - Upload `store/icon.png` as the store icon.
   - Upload the five screenshots in the order listed in `listing.md`.
   - Promotional images are optional and none are provided.
5. **Privacy practices tab.** Use the answers in `listing.md`:
   - Single purpose statement.
   - Host permission justification for `https://github.com/*`.
   - No user data collected (leave every category unchecked); no remote code.
   - Privacy policy URL.
   - Tick all three certification statements.
6. **Distribution tab.** Public, all regions, free. No deferred payments.
7. **Save draft** and re-read the preview. Check that the name is exactly
   `Flick Syntax for GitHub`, the summary is exactly
   `Syntax highlighting for Flick (.fl) files and code blocks on GitHub.` and
   the screenshots show highlighted Flick code.
8. **Add the reviewer notes** from `listing.md` (they mention the public `.fl`
   blob, README, fixture PR and compare pages; no login is needed).
9. **Click Submit for review** yourself. Automated agents must not press it.
   Submission is manual; ask for a review only after the owner has confirmed
   the listing.
10. **After approval:** add the public store URL to `README.md`, the GitHub
    release description and this repository's About section. Until approval,
    keep saying that the extension is not yet on the store and that v0.1.1 is
    installed by loading `dist/extension/` (or the unzipped release) with
    **Load unpacked**.

## Common review questions

- **Why does it request access to github.com?** It is a content script that
  must read the plain Flick code GitHub renders in order to color it. There is
  no background worker, no server, no network request and no data collection.
  Host access is limited to `https://github.com/*`.
- **Does it work without an account?** Yes. It has no login, storage or
  settings and behaves the same signed out.
- **Does it change GitHub's code?** No. It only registers CSS Custom Highlight
  API ranges in `CSS.highlights`; the code lines remain plain text nodes.
- **Remote code?** No. Everything is bundled in the package.
- **Can it be tested on diffs?** Yes: the fixture PR and compare URL are
  public and closed/kept without merging. See `listing.md` review notes.

## Test locally before uploading (optional)

```sh
python3 scripts/package.py
python3 scripts/check.py
CHROME_PATH=/path/to/chrome-for-testing/chrome xvfb-run -a -s '-screen 0 1600x1000x24' \
  node tests/live.mjs
```

`tests/live.mjs` writes fresh screenshots and `dist/live-report.json`, and must
end with `118/118 checks passed`. If you regenerate the screenshots after a
GitHub visual change, inspect them and commit the updated
`store/screenshots/*.png` before uploading a new package.
