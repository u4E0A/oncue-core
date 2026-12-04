"""Verify release SemVer alignment across OnCue manifests and compute Docker tags."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path

SEMVER_TAG_RE = re.compile(
    r"^v(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)"
    r"(?:-(?P<prerelease>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
STABLE_TAG_RE = re.compile(r"^v(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)$")
INIT_VERSION_RE = re.compile(r'^__version__\s*=\s*"(?P<ver>[^"]+)"\s*$', re.MULTILINE)
CHANGELOG_SECTION_RE = re.compile(r"^##\s+\[(?P<ver>[^\]]+)\](?:\s*-\s*(?P<date>.+))?\s*$")

SemVerTuple = tuple[int, int, int]


@dataclass(frozen=True, slots=True)
class ParsedTag:
    """Parsed SemVer release tag components."""

    tag: str
    version: str
    major: int
    minor: int
    patch: int
    prerelease: str | None


@dataclass(frozen=True, slots=True)
class ReleaseMetadata:
    """Verified release metadata and computed container image tags."""

    parsed: ParsedTag
    minor_tag: str
    major_tag: str
    is_prerelease: bool
    is_latest: bool
    docker_tags: tuple[str, ...]


def parse_release_tag(tag: str) -> ParsedTag:
    """Validate and parse a public release tag (vX.Y.Z or vX.Y.Z-prerelease)."""
    cleaned = tag.strip()
    match = SEMVER_TAG_RE.match(cleaned)
    if not match:
        raise ValueError(
            f"Invalid release tag {tag!r}. Expected SemVer tag with 'v' prefix and no '+' suffix "
            "(for example 'v0.1.0' or 'v0.2.0-rc.1')."
        )
    return ParsedTag(
        tag=cleaned,
        version=cleaned.removeprefix("v"),
        major=int(match.group("major")),
        minor=int(match.group("minor")),
        patch=int(match.group("patch")),
        prerelease=match.group("prerelease"),
    )


def _accepted_python_versions(parsed: ParsedTag) -> set[str]:
    """Return SemVer and optional PEP 440 normalized equivalents for pyproject.toml."""
    base = f"{parsed.major}.{parsed.minor}.{parsed.patch}"
    accepted = {parsed.version}
    if parsed.prerelease is None:
        return accepted

    lower = parsed.prerelease.lower()
    pep440_re = re.compile(r"^(alpha|a|beta|b|rc|dev)\.?(\d+)$")
    match = pep440_re.match(lower)
    if match:
        label, num = match.group(1), match.group(2)
        mapping = {
            "alpha": f"{base}a{num}",
            "a": f"{base}a{num}",
            "beta": f"{base}b{num}",
            "b": f"{base}b{num}",
            "rc": f"{base}rc{num}",
            "dev": f"{base}.dev{num}",
        }
        accepted.add(mapping[label])
    return accepted


def _has_non_empty_changelog_section(changelog_text: str, version: str) -> tuple[bool, str]:
    """Return whether CHANGELOG.md has a non-empty `## [<version>]` section."""
    collecting = False
    collected: list[str] = []

    for line in changelog_text.splitlines():
        match = CHANGELOG_SECTION_RE.match(line)
        if match:
            if collecting:
                break
            if match.group("ver").strip() == version:
                collecting = True
            continue
        if collecting:
            collected.append(line)

    if not collecting:
        return False, f"section '[{version}]' not found"
    if not "\n".join(collected).strip():
        return False, f"section '[{version}]' is empty"
    return True, "ok"


def verify_version_alignment(parsed: ParsedTag, repo_root: Path) -> list[str]:
    """Check all repository version sources against the parsed release tag."""
    mismatches: list[str] = []

    pyproject_path = repo_root / "core" / "backend" / "pyproject.toml"
    if not pyproject_path.is_file():
        mismatches.append(f"{pyproject_path}: file missing")
    else:
        with pyproject_path.open("rb") as fh:
            pyproject_data = tomllib.load(fh)
        pkg_ver = str(pyproject_data.get("project", {}).get("version", ""))
        accepted = _accepted_python_versions(parsed)
        if pkg_ver not in accepted:
            mismatches.append(
                f"core/backend/pyproject.toml: found {pkg_ver!r}, expected {parsed.version!r}"
            )

    init_path = repo_root / "core" / "backend" / "oncue" / "__init__.py"
    if not init_path.is_file():
        mismatches.append(f"{init_path}: file missing")
    else:
        init_match = INIT_VERSION_RE.search(init_path.read_text(encoding="utf-8"))
        init_ver = init_match.group("ver") if init_match else "<missing __version__>"
        if init_ver != parsed.version:
            mismatches.append(
                f"core/backend/oncue/__init__.py: found {init_ver!r}, expected {parsed.version!r}"
            )

    package_json_path = repo_root / "core" / "clients" / "web" / "package.json"
    if not package_json_path.is_file():
        mismatches.append(f"{package_json_path}: file missing")
    else:
        pkg_json = json.loads(package_json_path.read_text(encoding="utf-8"))
        web_ver = str(pkg_json.get("version", ""))
        if web_ver != parsed.version:
            mismatches.append(
                f"core/clients/web/package.json: found {web_ver!r}, expected {parsed.version!r}"
            )

    changelog_path = repo_root / "CHANGELOG.md"
    if not changelog_path.is_file():
        mismatches.append(f"{changelog_path}: file missing")
    else:
        ok, reason = _has_non_empty_changelog_section(
            changelog_path.read_text(encoding="utf-8"), parsed.version
        )
        if not ok:
            mismatches.append(f"CHANGELOG.md: {reason}")

    return mismatches


def _list_existing_stable_versions(repo_root: Path) -> set[SemVerTuple]:
    """Collect existing non-prerelease SemVer tags (vX.Y.Z) from Git."""
    proc = subprocess.run(
        ["git", "tag", "--list", "v*"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return set()

    versions: set[SemVerTuple] = set()
    for line in proc.stdout.splitlines():
        match = STABLE_TAG_RE.match(line.strip())
        if match:
            versions.add(
                (int(match.group("major")), int(match.group("minor")), int(match.group("patch")))
            )
    return versions


def compute_release_metadata(
    parsed: ParsedTag,
    repo_root: Path,
    images: list[str],
) -> ReleaseMetadata:
    """Compute GitHub Release prerelease flag and multi-registry Docker tags."""
    is_prerelease = parsed.major == 0 or parsed.prerelease is not None
    is_semver_prerelease = parsed.prerelease is not None

    stable_versions = _list_existing_stable_versions(repo_root)
    current: SemVerTuple = (parsed.major, parsed.minor, parsed.patch)
    if not is_semver_prerelease:
        stable_versions.add(current)

    is_latest_overall = (not is_semver_prerelease) and bool(stable_versions) and (
        current == max(stable_versions)
    )
    same_minor = [v for v in stable_versions if v[0] == parsed.major and v[1] == parsed.minor]
    is_latest_in_minor = (not is_semver_prerelease) and bool(same_minor) and (
        parsed.patch == max(v[2] for v in same_minor)
    )
    same_major = [v for v in stable_versions if v[0] == parsed.major]
    is_latest_in_major = (
        (not is_semver_prerelease)
        and (parsed.major >= 1)
        and bool(same_major)
        and ((parsed.minor, parsed.patch) == max((v[1], v[2]) for v in same_major))
    )

    normalized_images: list[str] = []
    for raw in images:
        candidate = raw.strip().lower().rstrip("/")
        if candidate and candidate not in normalized_images:
            normalized_images.append(candidate)

    minor_tag = f"{parsed.major}.{parsed.minor}" if is_latest_in_minor else ""
    major_tag = f"{parsed.major}" if is_latest_in_major else ""

    suffixes: list[str] = [parsed.version, parsed.tag]
    if minor_tag:
        suffixes.append(minor_tag)
    if major_tag:
        suffixes.append(major_tag)
    if is_latest_overall:
        suffixes.append("latest")

    docker_tags = tuple(f"{image}:{suffix}" for image in normalized_images for suffix in suffixes)
    return ReleaseMetadata(
        parsed=parsed,
        minor_tag=minor_tag,
        major_tag=major_tag,
        is_prerelease=is_prerelease,
        is_latest=is_latest_overall,
        docker_tags=docker_tags,
    )


def write_github_outputs(output_path: Path, meta: ReleaseMetadata) -> None:
    """Append secret-free step outputs to GITHUB_OUTPUT."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        f"tag={meta.parsed.tag}",
        f"version={meta.parsed.version}",
        f"minor_tag={meta.minor_tag}",
        f"major_tag={meta.major_tag}",
        f"is_prerelease={'true' if meta.is_prerelease else 'false'}",
        f"is_latest={'true' if meta.is_latest else 'false'}",
    ]
    with output_path.open("a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Verify SemVer alignment across OnCue manifests and compute Docker tags"
    )
    parser.add_argument("--tag", required=True, help="Release tag, e.g. v0.1.0")
    parser.add_argument("--repo-root", type=Path, default=Path("."))
    parser.add_argument("--dockerhub-image", default="u4e0a/oncue")
    parser.add_argument("--ghcr-image", default="ghcr.io/u4e0a/oncue")
    parser.add_argument("--github-output", type=Path, default=None)
    args = parser.parse_args()

    try:
        parsed = parse_release_tag(args.tag)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    mismatches = verify_version_alignment(parsed, args.repo_root)
    if mismatches:
        print(
            f"Version alignment check failed for release tag {parsed.tag!r}:",
            file=sys.stderr,
        )
        for item in mismatches:
            print(f"  - {item}", file=sys.stderr)
        return 1

    meta = compute_release_metadata(
        parsed,
        args.repo_root,
        [args.dockerhub_image, args.ghcr_image],
    )

    if args.github_output is not None:
        write_github_outputs(args.github_output, meta)

    print(f"Verified version alignment for {meta.parsed.tag} ({meta.parsed.version}).")
    print(f"GitHub pre-release: {'true' if meta.is_prerelease else 'false'}")
    print(f"Update :latest tag: {'true' if meta.is_latest else 'false'}")
    print("Container tags:")
    for tag_ref in meta.docker_tags:
        print(f"  - {tag_ref}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
