#!/usr/bin/env python3
"""Generate user-facing GitHub Release notes for oncue-core from CHANGELOG.md."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

SECTION_RE = re.compile(r"^##\s+\[(?P<ver>[^\]]+)\](?:\s*-\s*(?P<date>.+))?\s*$")


def extract_changelog_section(changelog_text: str, version: str) -> str:
    """Return the markdown body for `## [<version>]` from CHANGELOG.md."""
    lines = changelog_text.splitlines()
    collecting = False
    collected: list[str] = []

    for line in lines:
        match = SECTION_RE.match(line)
        if match:
            if collecting:
                break
            if match.group("ver").strip() == version:
                collecting = True
            continue
        if collecting:
            collected.append(line)

    if not collecting:
        raise ValueError(f"Version '[{version}]' was not found in CHANGELOG.md.")

    body = "\n".join(collected).strip()
    if not body:
        raise ValueError(f"Changelog section '[{version}]' is empty.")
    return body


def find_previous_tag(current_tag: str, repo_dir: Path) -> str | None:
    """Find the tag immediately preceding current_tag sorted by version:refname."""
    proc = subprocess.run(
        ["git", "tag", "--list", "v*", "--sort=version:refname"],
        cwd=repo_dir,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return None
    tags = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if not tags:
        return None
    if current_tag in tags:
        idx = tags.index(current_tag)
        return tags[idx - 1] if idx > 0 else None
    return tags[-1]


def build_notes(tag: str, repo: str, changelog_path: Path) -> str:
    """Build structured release notes for oncue-core."""
    version = tag.removeprefix("v")
    body = extract_changelog_section(changelog_path.read_text(encoding="utf-8"), version)
    prev_tag = find_previous_tag(tag, changelog_path.parent)

    parts = [
        "## What's Changed",
        "",
        body,
        "",
        "## Quick Start",
        "",
        "```bash",
        "git clone https://github.com/u4E0A/oncue-core.git",
        f"cd oncue-core && git checkout {tag}",
        "docker compose up -d --build",
        "```",
        "",
        "Desktop and mobile native clients are published in [`u4E0A/oncue-client`](https://github.com/u4E0A/oncue-client/releases).",
        "",
    ]

    if prev_tag:
        parts.append(
            f"**Full Changelog**: https://github.com/{repo}/compare/{prev_tag}...{tag}"
        )
    parts.append(
        f"**Release History**: [`CHANGELOG.md`](https://github.com/{repo}/blob/{tag}/CHANGELOG.md)"
    )
    return "\n".join(parts) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Build GitHub Release notes from CHANGELOG.md")
    parser.add_argument("--tag", required=True, help="Release tag, e.g. v0.1.0")
    parser.add_argument("--repo", default="u4E0A/oncue-core", help="owner/repo slug")
    parser.add_argument("--changelog", type=Path, default=Path("CHANGELOG.md"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    try:
        notes = build_notes(args.tag, args.repo, args.changelog)
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(notes, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
