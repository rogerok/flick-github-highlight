#!/usr/bin/env python3
"""Verify the shippable extension package.

Checks the manifest (MV3, version, scope, no permissions/UI/background),
staged files, icon dimensions, byte equality of the compiled bundle, the ZIP
layout and manifest-at-root, forbidden code (eval/new Function/remote
imports/network APIs), CSS-only highlight paints, and a small secret scan.

Run from the repository root: python3 scripts/check.py
"""
from __future__ import annotations

import json
import re
import struct
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
STAGE = DIST / "extension"
EXT_SRC = ROOT / "extension"

EXPECTED = {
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
}
HIGHLIGHT_NAMES = [
    "flick-gh-comment",
    "flick-gh-string",
    "flick-gh-constant",
    "flick-gh-keyword",
    "flick-gh-operator",
    "flick-gh-type",
    "flick-gh-function",
    "flick-gh-variable",
    "flick-gh-member",
    "flick-gh-label",
    "flick-gh-placeholder",
    "flick-gh-attribute",
]
FORBIDDEN_JS = [
    (r"\beval\s*\(", "eval("),
    (r"\bnew\s+Function\b", "new Function"),
    (r"(?<![\w.$])Function\s*\(", "Function("),
    (r"\bimport\s*\(", "dynamic import("),
    (r"\bimportScripts\s*\(", "importScripts("),
    (r"\bfetch\s*\(", "fetch("),
    (r"\bXMLHttpRequest\b", "XMLHttpRequest"),
    (r"\bWebSocket\b", "WebSocket"),
    (r"\bsendBeacon\b", "sendBeacon"),
    (r"\bchrome\.(storage|runtime|tabs|scripting|webRequest)\b", "privileged chrome API"),
    (r"https?://", "absolute URL"),
    (r"(?<![\w.$])require\s*\(", "require("),
    (r"\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b", "HTML mutation"),
    (r"\bappendChild\b|\binsertBefore\b|\breplaceChild\b|\breplaceChildren\b", "DOM insertion"),
    (r"\bsetAttribute\b|\bremoveAttribute\b|\bdocument\.write\b", "DOM attribute/write mutation"),
]
SECRETS = [
    r"gh[pousr]_[A-Za-z0-9]{20,}",
    r"github_pat_[A-Za-z0-9_]{20,}",
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
    r"AKIA[0-9A-Z]{16}",
]

failures: list[str] = []


def fail(message: str) -> None:
    failures.append(message)


def check(condition: bool, message: str) -> None:
    if not condition:
        fail(message)


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"not a PNG: {path}")
    width, height = struct.unpack(">II", data[16:24])
    return width, height


def check_manifest(manifest: dict, label: str) -> None:
    check(manifest.get("manifest_version") == 3, f"{label}: manifest_version must be 3")
    check(manifest.get("name") == "Flick Syntax for GitHub", f"{label}: name")
    check(manifest.get("version") == "0.1.1", f"{label}: version must be 0.1.1")
    check(
        manifest.get("description") == "Syntax highlighting for Flick (.fl) files and code blocks on GitHub.",
        f"{label}: description",
    )
    for forbidden in ("permissions", "host_permissions", "optional_permissions", "background", "action", "options_page", "options_ui", "storage", "web_accessible_resources", "devtools_page", "side_panel"):
        check(forbidden not in manifest, f"{label}: unexpected manifest key {forbidden}")
    scripts = manifest.get("content_scripts", [])
    check(len(scripts) == 1, f"{label}: exactly one content script")
    if scripts:
        script = scripts[0]
        check(script.get("matches") == ["https://github.com/*"], f"{label}: matches must be https://github.com/* only")
        check("exclude_matches" not in script, f"{label}: no exclude_matches expected")
        check(script.get("js") == ["flick-github-highlight.js", "start.js"], f"{label}: js order")
        check(script.get("css") == ["highlight.css"], f"{label}: css")
        check(script.get("run_at") == "document_idle", f"{label}: run_at")
        check("world" not in script or script["world"] == "ISOLATED", f"{label}: isolated world")
        for key in ("all_frames", "match_origin_as_fallback", "match_about_blank"):
            check(key not in script, f"{label}: content script must not use {key}")
    icons = manifest.get("icons", {})
    for size in ("16", "32", "48", "128"):
        check(size in icons, f"{label}: icons.{size} missing")
    check("minimum_chrome_version" not in manifest, f"{label}: no artificial minimum Chrome version")


def main() -> int:
    manifest = json.loads((EXT_SRC / "manifest.json").read_text(encoding="utf-8"))
    check_manifest(manifest, "extension/manifest.json")
    version = manifest["version"]

    # Staged extension directory.
    check(STAGE.is_dir(), "dist/extension is missing: run scripts/package.py")
    if STAGE.is_dir():
        staged = {p.relative_to(STAGE).as_posix() for p in STAGE.rglob("*") if p.is_file()}
        check(staged == EXPECTED, f"dist/extension file set differs: missing={sorted(EXPECTED - staged)} extra={sorted(staged - EXPECTED)}")
        staged_manifest = json.loads((STAGE / "manifest.json").read_text(encoding="utf-8"))
        check(staged_manifest == manifest, "dist/extension/manifest.json differs from extension/manifest.json")
        check((STAGE / "flick-github-highlight.js").read_bytes() == (DIST / "flick-github-highlight.js").read_bytes(), "compiled bundle differs from dist/flick-github-highlight.js")
        check((STAGE / "start.js").read_bytes() == (EXT_SRC / "start.js").read_bytes(), "start.js differs from source")
        check((STAGE / "highlight.css").read_bytes() == (EXT_SRC / "highlight.css").read_bytes(), "highlight.css differs from source")
        for size in (16, 32, 48, 128):
            staged_icon = STAGE / f"icons/icon-{size}.png"
            check(staged_icon.exists() and png_size(staged_icon) == (size, size), f"icons/icon-{size}.png must be {size}x{size}")
        for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
            check((STAGE / name).is_file(), f"dist/extension/{name} missing")
            check((ROOT / name).read_bytes() == (STAGE / name).read_bytes(), f"dist/extension/{name} differs from source")

    if (EXT_SRC / "icons").is_dir():
        for size in (16, 32, 48, 128):
            icon = EXT_SRC / "icons" / f"icon-{size}.png"
            check(icon.exists() and png_size(icon) == (size, size), f"extension/icons/icon-{size}.png must be {size}x{size}")
    check((ROOT / "store/icon.png").is_file() and png_size(ROOT / "store/icon.png") == (128, 128), "store/icon.png must be 128x128")

    # Compiled JavaScript: no forbidden constructs or remote code.
    bundle_path = DIST / "flick-github-highlight.js"
    check(bundle_path.is_file(), "dist/flick-github-highlight.js missing: run scripts/package.py")
    if bundle_path.is_file():
        bundle = bundle_path.read_text(encoding="utf-8")
        for pattern, label in FORBIDDEN_JS:
            check(re.search(pattern, bundle) is None, f"compiled bundle contains forbidden {label}")
        check("FlickGitHubHighlight" in bundle, "compiled bundle does not expose FlickGitHubHighlight")
        check(re.search(r"main:\s*\(\)\s*=>", bundle) is not None, "compiled bundle does not export main")
        check(len(bundle) > 5000, "compiled bundle looks empty")
    start = (EXT_SRC / "start.js").read_text(encoding="utf-8")
    for pattern, label in FORBIDDEN_JS:
        check(re.search(pattern, start) is None, f"start.js contains forbidden {label}")
    check(start.count("FlickGitHubHighlight.main()") == 1, "start.js must call the compiled main once")

    # CSS: only highlight paints; no external loads, no DOM mutation.
    css = (EXT_SRC / "highlight.css").read_text(encoding="utf-8")
    for name in HIGHLIGHT_NAMES:
        check(f"::highlight({name})" in css, f"highlight.css misses ::highlight({name})")
        check(f"--color-prettylights-syntax-" in css, "highlight.css must use GitHub syntax palette variables")
    check("url(" not in css.replace(" ", ""), "highlight.css must not load external resources")
    check("@import" not in css and "@font-face" not in css, "highlight.css must not import resources")

    # Formatter/attribute-free bootstrap: the extension has no inline HTML.
    check((EXT_SRC / "manifest.json").suffix == ".json", "manifest path")

    # The store ZIP: manifest at the root, exact file set, deterministic entries, byte equality.
    zip_path = DIST / f"flick-github-highlight-{version}.zip"
    check(zip_path.is_file(), f"{zip_path.name} is missing: run scripts/package.py")
    if zip_path.is_file() and STAGE.is_dir():
        with zipfile.ZipFile(zip_path) as archive:
            names = archive.namelist()
            check(sorted(names) == sorted(EXPECTED), f"ZIP entries differ: {names}")
            check("manifest.json" in names, "manifest.json must be at the ZIP root")
            check(all(not name.startswith("/") and ".." not in name.split("/") for name in names), "ZIP contains an unsafe path")
            for name in names:
                check(archive.read(name) == (STAGE / name).read_bytes(), f"ZIP entry {name} differs from dist/extension")
            infos = archive.infolist()
            check(all(info.date_time == (2000, 1, 1, 0, 0, 0) for info in infos), "ZIP timestamps are not the fixed deterministic stamp")
        size = zip_path.stat().st_size
        check(size < 5 * 1024 * 1024, f"ZIP is unexpectedly large ({size} bytes)")
        store_zip = ROOT / "store" / zip_path.name
        check(store_zip.is_file(), f"store/{zip_path.name} is missing: run scripts/package.py")
        if store_zip.is_file():
            check(store_zip.read_bytes() == zip_path.read_bytes(), f"store/{zip_path.name} differs from dist/{zip_path.name}")

    # Secret scan over shipped and authored text files.
    scanned = [
        EXT_SRC / "manifest.json",
        EXT_SRC / "highlight.css",
        EXT_SRC / "start.js",
        ROOT / "scripts/package.py",
        ROOT / "scripts/check.py",
        ROOT / "scripts/make-icons.mjs",
        *sorted((ROOT / "src").glob("*.fl")),
        *sorted((ROOT / "tests").glob("*.fl")),
    ]
    if STAGE.is_dir():
        scanned += [STAGE / name for name in EXPECTED if name.endswith((".js", ".json", ".css", ".md"))]
    for path in scanned:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for pattern in SECRETS:
            check(re.search(pattern, text) is None, f"possible secret in {path}")

    if failures:
        print(f"FAILED ({len(failures)}):")
        for failure in failures:
            print(" -", failure)
        return 1
    print("OK: package checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
