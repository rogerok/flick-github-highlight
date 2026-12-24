#!/usr/bin/env python3
"""Verify the shippable Chrome and Firefox extension packages.

Checks the manifest (MV3, version, scope, no permissions/UI/background),
the Firefox Gecko metadata, staged files, identical shared assets, icon
dimensions, byte equality of the compiled bundle, ZIP layout, ordering and
manifest-at-root, forbidden code (eval/new Function/remote imports/network
APIs), CSS-only highlight paints, and a small secret scan.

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
FIREFOX_STAGE = DIST / "firefox"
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
EXPECTED_GECKO = {
    "id": "{7563c8c2-0e8f-443e-9119-3bcf8436e7de}",
    "strict_min_version": "140.0",
    "data_collection_permissions": {"required": ["none"]},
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


def check_manifest(manifest: dict, label: str, expected_version: str) -> None:
    check(manifest.get("manifest_version") == 3, f"{label}: manifest_version must be 3")
    check(manifest.get("name") == "Flick Syntax for GitHub", f"{label}: name")
    check(
        manifest.get("version") == expected_version,
        f"{label}: version must match package.json ({expected_version!r}), got {manifest.get('version')!r}",
    )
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


def check_firefox_manifest(chrome: dict, firefox: dict, expected_version: str) -> None:
    label = "dist/firefox/manifest.json"
    check_manifest(firefox, label, expected_version)
    check(
        firefox.get("browser_specific_settings") == {"gecko": EXPECTED_GECKO},
        f"{label}: browser_specific_settings must be exactly {EXPECTED_GECKO}",
    )
    without_gecko = {key: value for key, value in firefox.items() if key != "browser_specific_settings"}
    check(without_gecko == chrome, f"{label}: must equal extension/manifest.json plus Gecko metadata only")


def check_highlight_css(css: str) -> None:
    check("url(" not in re.sub(r"\s+", "", css).lower(), "highlight.css must not load external resources")
    check("@import" not in css.lower() and "@font-face" not in css.lower(), "highlight.css must not import resources")
    stripped = re.sub(r"/\*[\s\S]*?\*/", "", css)
    check("/*" not in stripped and "*/" not in stripped, "highlight.css contains unclosed or stray comment delimiter")
    stripped = stripped.strip()
    check("@" not in stripped, "highlight.css must not contain at-rules")

    rule_re = re.compile(r"\s*([^{};]+?)\s*\{([^{}]*)\}\s*")
    selector_re = re.compile(r"^::highlight\((flick-gh-[a-z]+)\)$")
    value_re = re.compile(
        r"^var\(\s*--color-prettylights-syntax-[a-z0-9-]+(?:\s*,\s*[^;{}()]+)?\s*\)(?:\s*!important)?$"
    )
    seen_names: list[str] = []
    pos = 0
    length = len(stripped)
    while pos < length:
        match = rule_re.match(stripped, pos)
        if match is None:
            snippet = stripped[pos:].strip()[:60]
            fail(f"highlight.css contains unexpected CSS syntax near {snippet!r}")
            break
        pos = match.end()
        selector = match.group(1).strip()
        body = match.group(2).strip()
        sel_match = selector_re.fullmatch(selector)
        if sel_match is None:
            fail(f"highlight.css has disallowed selector {selector!r}; only ::highlight(flick-gh-*) is allowed")
            continue
        name = sel_match.group(1)
        seen_names.append(name)
        decls = [part.strip() for part in body.split(";") if part.strip()]
        check(len(decls) == 1, f"highlight.css rule ::highlight({name}) must have exactly one declaration")
        for decl in decls:
            if ":" not in decl:
                fail(f"highlight.css rule ::highlight({name}) has malformed declaration {decl!r}")
                continue
            prop, val = (piece.strip() for piece in decl.split(":", 1))
            check(
                prop.lower() == "color",
                f"highlight.css rule ::highlight({name}) may only set 'color', got {prop!r}",
            )
            check(
                value_re.fullmatch(val) is not None,
                f"highlight.css rule ::highlight({name}) color must use var(--color-prettylights-syntax-...), got {val!r}",
            )

    duplicates = sorted({n for n in seen_names if seen_names.count(n) > 1})
    check(not duplicates, f"highlight.css has duplicate highlight rules: {duplicates}")
    missing = sorted(set(HIGHLIGHT_NAMES) - set(seen_names))
    extra = sorted(set(seen_names) - set(HIGHLIGHT_NAMES))
    check(
        not missing and not extra,
        f"highlight.css rule set mismatch: missing={missing} extra={extra}",
    )


def check_zip(zip_file: Path, stage: Path, label: str) -> None:
    check(zip_file.is_file(), f"{label}: {zip_file.name} is missing: run scripts/package.py")
    if not (zip_file.is_file() and stage.is_dir()):
        return
    with zipfile.ZipFile(zip_file) as archive:
        names = archive.namelist()
        check(
            names == sorted(EXPECTED),
            f"{label}: ZIP entries must be the exact allowlist in sorted order, got {names}",
        )
        check("manifest.json" in names, f"{label}: manifest.json must be at the ZIP root")
        check(all(not name.startswith("/") and ".." not in name.split("/") for name in names), f"{label}: ZIP contains an unsafe path")
        for name in names:
            if name in EXPECTED:
                check(archive.read(name) == (stage / name).read_bytes(), f"{label}: ZIP entry {name} differs from {stage.name}/")
        infos = archive.infolist()
        check(all(info.date_time == (2000, 1, 1, 0, 0, 0) for info in infos), f"{label}: ZIP timestamps are not the fixed deterministic stamp")
    size = zip_file.stat().st_size
    check(size < 5 * 1024 * 1024, f"{label}: ZIP is unexpectedly large ({size} bytes)")


def main() -> int:
    package_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version")
    check(
        isinstance(package_version, str) and re.fullmatch(r"\d+\.\d+\.\d+", package_version) is not None,
        f"package.json: version must match X.Y.Z, got {package_version!r}",
    )
    expected_version = package_version if isinstance(package_version, str) else ""

    manifest = json.loads((EXT_SRC / "manifest.json").read_text(encoding="utf-8"))
    check_manifest(manifest, "extension/manifest.json", expected_version)
    check("browser_specific_settings" not in manifest, "extension/manifest.json must stay Chrome-only")
    version = manifest.get("version", "")
    bundle_path = DIST / "flick-github-highlight.js"

    # Staged extension directories.
    for stage, label in ((STAGE, "dist/extension"), (FIREFOX_STAGE, "dist/firefox")):
        check(stage.is_dir(), f"{label} is missing: run scripts/package.py")
        if not stage.is_dir():
            continue
        staged = {p.relative_to(stage).as_posix() for p in stage.rglob("*") if p.is_file()}
        check(staged == EXPECTED, f"{label} file set differs: missing={sorted(EXPECTED - staged)} extra={sorted(staged - EXPECTED)}")
        staged_manifest = json.loads((stage / "manifest.json").read_text(encoding="utf-8"))
        if stage == STAGE:
            check(staged_manifest == manifest, "dist/extension/manifest.json differs from extension/manifest.json")
        else:
            check_firefox_manifest(manifest, staged_manifest, expected_version)
        if bundle_path.is_file():
            check((stage / "flick-github-highlight.js").read_bytes() == bundle_path.read_bytes(), f"{label}: compiled bundle differs from dist/flick-github-highlight.js")
        check((stage / "start.js").read_bytes() == (EXT_SRC / "start.js").read_bytes(), f"{label}: start.js differs from source")
        check((stage / "highlight.css").read_bytes() == (EXT_SRC / "highlight.css").read_bytes(), f"{label}: highlight.css differs from source")
        for size in (16, 32, 48, 128):
            staged_icon = stage / f"icons/icon-{size}.png"
            check(staged_icon.exists() and png_size(staged_icon) == (size, size), f"{label}: icons/icon-{size}.png must be {size}x{size}")
        for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
            check((stage / name).is_file(), f"{label}/{name} missing")
            check((ROOT / name).read_bytes() == (stage / name).read_bytes(), f"{label}/{name} differs from source")

    if STAGE.is_dir() and FIREFOX_STAGE.is_dir():
        for name in sorted(EXPECTED - {"manifest.json"}):
            check((STAGE / name).read_bytes() == (FIREFOX_STAGE / name).read_bytes(), f"dist/firefox/{name} differs from dist/extension/{name}")

    if (EXT_SRC / "icons").is_dir():
        for size in (16, 32, 48, 128):
            icon = EXT_SRC / "icons" / f"icon-{size}.png"
            check(icon.exists() and png_size(icon) == (size, size), f"extension/icons/icon-{size}.png must be {size}x{size}")
    check((ROOT / "store/icon.png").is_file() and png_size(ROOT / "store/icon.png") == (128, 128), "store/icon.png must be 128x128")

    # Compiled JavaScript: no forbidden constructs or remote code.
    check(bundle_path.is_file(), "dist/flick-github-highlight.js missing: run scripts/package.py")
    if bundle_path.is_file():
        bundle = bundle_path.read_text(encoding="utf-8")
        for pattern, label in FORBIDDEN_JS:
            check(re.search(pattern, bundle) is None, f"compiled bundle contains forbidden {label}")
        check("FlickGitHubHighlight" in bundle, "compiled bundle does not expose FlickGitHubHighlight")
        check(re.search(r"\bmain\s*:", bundle) is not None, "compiled bundle does not export main")
        check(len(bundle) > 5000, "compiled bundle looks empty")
    start = (EXT_SRC / "start.js").read_text(encoding="utf-8")
    for pattern, label in FORBIDDEN_JS:
        check(re.search(pattern, start) is None, f"start.js contains forbidden {label}")
    check(start.count("FlickGitHubHighlight.main()") == 1, "start.js must call the compiled main once")

    # CSS: strict allowlist of ::highlight(flick-gh-*) color rules using GitHub syntax palette variables.
    css = (EXT_SRC / "highlight.css").read_text(encoding="utf-8")
    check_highlight_css(css)

    # The ZIPs: manifest at the root, exact file set/order, deterministic entries, byte equality.
    zip_path = DIST / f"flick-github-highlight-{version}.zip"
    firefox_zip_path = DIST / f"flick-github-highlight-{version}-firefox.zip"
    check_zip(zip_path, STAGE, "Chrome ZIP")
    check_zip(firefox_zip_path, FIREFOX_STAGE, "Firefox ZIP")
    if zip_path.is_file():
        store_zip = ROOT / "store" / zip_path.name
        check(store_zip.is_file(), f"store/{zip_path.name} is missing: run scripts/package.py")
        if store_zip.is_file():
            check(store_zip.read_bytes() == zip_path.read_bytes(), f"store/{zip_path.name} differs from dist/{zip_path.name}")
    check(not (ROOT / "store" / firefox_zip_path.name).exists(), f"store/{firefox_zip_path.name} must not exist: the store copy stays Chrome-only")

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
    if FIREFOX_STAGE.is_dir():
        scanned += [FIREFOX_STAGE / name for name in EXPECTED if name.endswith((".js", ".json", ".css", ".md"))]
    for rel in ("tests/firefox.mjs", "tests/live.mjs", "tests/dom.mjs"):
        test_path = ROOT / rel
        if test_path.is_file():
            scanned.append(test_path)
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
