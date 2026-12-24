#!/usr/bin/env python3
"""Build the release extension directories and ZIPs for Chrome and Firefox.

Steps:
  1. `flick build --profile release` (the official Flick JS backend), then
     bundle the generated ES modules and the Flick runtime into one browser
     IIFE with the pinned esbuild dev dependency, targeting Chrome 111 and
     Firefox 140.
  2. Stage an allowlisted copy of the extension in dist/extension/ (Chrome)
     and dist/firefox/ (the same files with Gecko metadata added to the
     manifest): manifest.json, the compiled Flick bundle, start.js,
     highlight.css, icons and the license notices.
  3. Write deterministic ZIPs (fixed timestamps, sorted entries, manifest
     at the archive root) to dist/flick-github-highlight-<version>.zip and
     dist/flick-github-highlight-<version>-firefox.zip. Copy only the Chrome
     ZIP to store/ for the owner's manual upload.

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
DIST_FIREFOX = DIST / "firefox"
ZIP_STAMP = (2000, 1, 1, 0, 0, 0)

# Firefox-only manifest metadata. The UUID is the extension's stable Gecko ID.
GECKO = {
    "id": "{7563c8c2-0e8f-443e-9119-3bcf8436e7de}",
    "strict_min_version": "140.0",
    "data_collection_permissions": {"required": ["none"]},
}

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


def stage_package(destination: Path, manifest_text: str | None) -> None:
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir(parents=True)

    # The compiled Flick library (bundled with its runtime) becomes the content script.
    shutil.copyfile(DIST / "flick-github-highlight.js", destination / "flick-github-highlight.js")
    shutil.copyfile(EXT_SRC / "start.js", destination / "start.js")
    shutil.copyfile(EXT_SRC / "highlight.css", destination / "highlight.css")
    if manifest_text is None:
        # Chrome ships the source manifest byte-for-byte; Firefox gets the derived one.
        shutil.copyfile(EXT_SRC / "manifest.json", destination / "manifest.json")
    else:
        (destination / "manifest.json").write_text(manifest_text, encoding="utf-8")
    shutil.copytree(EXT_SRC / "icons", destination / "icons")
    shutil.copyfile(ROOT / "LICENSE", destination / "LICENSE")
    shutil.copyfile(ROOT / "THIRD_PARTY_NOTICES.md", destination / "THIRD_PARTY_NOTICES.md")

    staged = sorted(p.relative_to(destination).as_posix() for p in destination.rglob("*") if p.is_file())
    missing = [name for name in INCLUDE if name not in staged]
    extra = [name for name in staged if name not in INCLUDE]
    if missing or extra:
        raise SystemExit(f"staging mismatch in {destination}: missing={missing} extra={extra}")


def write_zip(zip_path: Path, stage: Path) -> None:
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in sorted(INCLUDE):
            data = (stage / name).read_bytes()
            info = zipfile.ZipInfo(name, date_time=ZIP_STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o100644 << 16)
            info.create_system = 3
            archive.writestr(info, data)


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
            "--target=chrome111,firefox140",
            "--minify",
            "--legal-comments=none",
            "--outfile=dist/flick-github-highlight.js",
        ]
    )

    manifest_text = (EXT_SRC / "manifest.json").read_text(encoding="utf-8")
    manifest = json.loads(manifest_text)
    version = manifest["version"]
    package_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version")
    if package_version != version:
        print(
            f"version mismatch: extension/manifest.json is {version}, package.json is {package_version}",
            file=sys.stderr,
        )
        return 1

    firefox_manifest = dict(manifest)
    firefox_manifest["browser_specific_settings"] = {"gecko": GECKO}
    firefox_manifest_text = json.dumps(firefox_manifest, indent=2, ensure_ascii=False) + "\n"

    stage_package(STAGE, None)
    stage_package(DIST_FIREFOX, firefox_manifest_text)

    zip_path = DIST / f"flick-github-highlight-{version}.zip"
    write_zip(zip_path, STAGE)

    # Keep the owner-ready copy in store/ in sync with dist/.
    store_zip = ROOT / "store" / zip_path.name
    store_zip.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(zip_path, store_zip)

    firefox_zip_path = DIST / f"flick-github-highlight-{version}-firefox.zip"
    write_zip(firefox_zip_path, DIST_FIREFOX)

    print(f"staged {len(INCLUDE)} files in {STAGE}")
    print(f"staged {len(INCLUDE)} files in {DIST_FIREFOX}")
    for path in (zip_path, store_zip, firefox_zip_path):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        print(f"wrote {path} ({path.stat().st_size} bytes, sha256 {digest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
