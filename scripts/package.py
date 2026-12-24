#!/usr/bin/env python3
"""Build the release extension directory and the Chrome Web Store ZIP.

Steps:
  1. `flick build --profile release` (the official Flick JS backend), then
     bundle the generated ES modules and the Flick runtime into one browser
     IIFE with the pinned esbuild dev dependency.
  2. Stage an allowlisted copy of the extension in dist/extension/:
     manifest.json, the compiled Flick bundle, start.js, highlight.css,
     icons and the license notices.
  3. Write a deterministic ZIP (fixed timestamps, sorted entries, manifest
     at the archive root) to dist/flick-github-highlight-<version>.zip and
     copy it to store/ for the owner's manual upload.

Run from the repository root: python3 scripts/package.py
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
EXT_SRC = ROOT / "extension"
STAGE = DIST / "extension"
ZIP_STAMP = (2000, 1, 1, 0, 0, 0)

# The exact files that ship in the store package (paths relative to dist/extension).
INCLUDE = [
    "manifest.json",
    "flick-github-highlight.js",
    "start.js",
    "highlight.css",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
]


def run(cmd: list[str]) -> None:
    print("+", " ".join(cmd))
    subprocess.run(cmd, cwd=ROOT, check=True)


def main() -> int:
    run(["flick", "build", "--profile", "release"])
    run(
        [
            "pnpm",
            "exec",
            "esbuild",
            "dist/index.js",
            "--bundle",
            "--format=iife",
            "--global-name=FlickGitHubHighlight",
            "--target=chrome111",
            "--minify",
            "--legal-comments=none",
            "--outfile=dist/flick-github-highlight.js",
        ]
    )

    manifest = json.loads((EXT_SRC / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    package_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version")
    if package_version != version:
        print(
            f"version mismatch: extension/manifest.json is {version}, package.json is {package_version}",
            file=sys.stderr,
        )
        return 1

    if STAGE.exists():
        shutil.rmtree(STAGE)
    STAGE.mkdir(parents=True)

    # The compiled Flick library (bundled with its runtime) becomes the content script.
    shutil.copyfile(DIST / "flick-github-highlight.js", STAGE / "flick-github-highlight.js")
    shutil.copyfile(EXT_SRC / "start.js", STAGE / "start.js")
    shutil.copyfile(EXT_SRC / "highlight.css", STAGE / "highlight.css")
    shutil.copyfile(EXT_SRC / "manifest.json", STAGE / "manifest.json")
    shutil.copytree(EXT_SRC / "icons", STAGE / "icons")
    shutil.copyfile(ROOT / "LICENSE", STAGE / "LICENSE")
    shutil.copyfile(ROOT / "THIRD_PARTY_NOTICES.md", STAGE / "THIRD_PARTY_NOTICES.md")

    staged = sorted(p.relative_to(STAGE).as_posix() for p in STAGE.rglob("*") if p.is_file())
    missing = [name for name in INCLUDE if name not in staged]
    extra = [name for name in staged if name not in INCLUDE]
    if missing or extra:
        print(f"staging mismatch: missing={missing} extra={extra}", file=sys.stderr)
        return 1

    zip_path = DIST / f"flick-github-highlight-{version}.zip"
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in sorted(INCLUDE):
            data = (STAGE / name).read_bytes()
            info = zipfile.ZipInfo(name, date_time=ZIP_STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o100644 << 16)
            info.create_system = 3
            archive.writestr(info, data)

    # Keep the owner-ready copy in store/ in sync with dist/.
    store_zip = ROOT / "store" / zip_path.name
    store_zip.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(zip_path, store_zip)

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    print(f"staged {len(staged)} files in {STAGE}")
    print(f"wrote {zip_path} ({zip_path.stat().st_size} bytes)")
    print(f"wrote {store_zip} (same bytes)")
    print(f"sha256 {digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
