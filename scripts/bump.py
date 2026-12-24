#!/usr/bin/env python3
"""Bump the extension semantic version across manifest.json, package.json and PRIVACY.md.

Usage:
  python3 scripts/bump.py patch
  python3 scripts/bump.py minor
  python3 scripts/bump.py major
  python3 scripts/bump.py 0.2.0
  python3 scripts/bump.py patch --dry-run
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT / "extension" / "manifest.json"
PACKAGE_PATH = ROOT / "package.json"
PRIVACY_PATH = ROOT / "PRIVACY.md"

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def parse_semver(value: str) -> tuple[int, int, int]:
    match = SEMVER_RE.fullmatch(value)
    if not match:
        raise ValueError(f"invalid semver: {value!r}")
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def compute_next(current: str, spec: str) -> str:
    major, minor, patch = parse_semver(current)
    if spec == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if spec == "minor":
        return f"{major}.{minor + 1}.0"
    if spec == "major":
        return f"{major + 1}.0.0"
    target = parse_semver(spec)
    if target <= (major, minor, patch):
        raise ValueError(f"target version {spec} must be greater than current {current}")
    return spec


def replace_json_version(path: Path, old_version: str, new_version: str) -> None:
    text = path.read_text(encoding="utf-8")
    pattern = re.compile(rf'("version"\s*:\s*"){re.escape(old_version)}(")')
    updated, count = pattern.subn(rf"\g<1>{new_version}\g<2>", text, count=1)
    if count != 1:
        raise RuntimeError(f"could not replace version in {path}")
    # Confirm resulting JSON parses cleanly and matches new_version.
    parsed = json.loads(updated)
    if parsed.get("version") != new_version:
        raise RuntimeError(f"version replacement verification failed for {path}")
    path.write_text(updated, encoding="utf-8")


def update_privacy_version(path: Path, new_version: str) -> None:
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    updated, count = re.subn(
        r"(\*\*Extension version:\*\*\s*)\d+\.\d+\.\d+",
        rf"\g<1>{new_version}",
        text,
        count=1,
    )
    if count != 1:
        raise RuntimeError(f"could not update extension version in {path}")
    path.write_text(updated, encoding="utf-8")


def main(argv: list[str]) -> int:
    args = [arg for arg in argv if arg != "--dry-run"]
    dry_run = "--dry-run" in argv
    if len(args) != 1:
        print("Usage: python3 scripts/bump.py <patch|minor|major|X.Y.Z> [--dry-run]", file=sys.stderr)
        return 2

    manifest_ver = json.loads(MANIFEST_PATH.read_text(encoding="utf-8")).get("version")
    package_ver = json.loads(PACKAGE_PATH.read_text(encoding="utf-8")).get("version")
    if not isinstance(manifest_ver, str) or manifest_ver != package_ver:
        print(
            f"version mismatch: extension/manifest.json={manifest_ver!r}, package.json={package_ver!r}",
            file=sys.stderr,
        )
        return 1

    try:
        next_version = compute_next(manifest_ver, args[0])
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1

    if not dry_run:
        replace_json_version(MANIFEST_PATH, manifest_ver, next_version)
        replace_json_version(PACKAGE_PATH, package_ver, next_version)
        update_privacy_version(PRIVACY_PATH, next_version)

    print(next_version)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
