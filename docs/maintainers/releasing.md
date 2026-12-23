# Releasing & Versioning Guide (Maintainers)

This document defines the release process, versioning discipline, and GitHub Release quality standards for OnCue public open-source repositories (`oncue-core` and `oncue-client`).

---

## 1. Versioning & Tag Discipline

OnCue follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html):

- **Public version names, `CHANGELOG.md` headers, and Git tags** MUST NOT carry a build suffix (always `v0.1.0`, `v0.1.1`, `v0.2.0`).
- **Pre-1.0 releases (`v0.x.y`)**: Published as GitHub Pre-releases (`--prerelease`) while public APIs and client UX settle, graduating to normal releases at `v1.0.0`.
- **Native client build numbers (`oncue-client/pubspec.yaml` -> `version: X.Y.Z+N`)**:
  - `X.Y.Z` matches the release tag `vX.Y.Z` (`CFBundleShortVersionString` / Android `versionName`).
  - `+N` (`versionCode` / `CFBundleVersion`) is strictly for app store and OS upgrade comparison. **Increment `+N` monotonically on every packaged release or re-tag**, even when only patching packaging or CI.
- **Cross-repository compatibility**: Client releases explicitly declare the minimum compatible `oncue-core` server version (for example, `Requires oncue-core >= 0.1.0`).

---

## 2. Maintaining `CHANGELOG.md`

Both repositories follow [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

### Rules

1. **Maintain `## [Unreleased]` continuously**: Feature and bugfix PRs should update `## [Unreleased]` rather than reconstructing changes from memory at tag time.
2. **Group changes cleanly**: `### Breaking Changes` (when applicable), `### Added`, `### Changed`, `### Fixed`, `### Security`, `### Removed`.
3. **Write for users first, contributors second**:
   - Lead each bullet with the **user-visible symptom, capability, or outcome**, followed concisely by the technical cause or scope if helpful.
   - Avoid internal architecture jargon dumps without user context.
4. **Never copy internal specs verbatim**: Summarize impact crisply; link to `docs/` if deep migration guidance is needed.

---

## 3. GitHub Release Notes Standard

Every GitHub Release MUST tell users **what changed, who should upgrade, how to verify downloads, and what changed in code**.

### Non-Negotiable Rules

- **Never publish a static download-only template** that omits what was added, changed, or fixed.
- **Never dump raw internal module/FSM checklists** without explaining user impact.
- **Always derive the release body from `CHANGELOG.md`** (via `.github/scripts/build_release_notes.py`) plus generated compare links (`Full Changelog`).
- **Maintain `.github/release.yml`** in each repository so GitHub auto-generated PR summaries categorize cleanly alongside curated changelog notes.

### Standard Release Notes Structure

```markdown
## Highlights

One to three concise sentences summarizing why this release matters (for example,
"Fixes a startup crash on Android release builds and hardens Keystore persistence across backups.").

> [!NOTE]
> Compatibility: Requires `oncue-core >= 0.1.0` (upgrade or breaking-change notice if any).

### Fixed / Added / Changed
- **User-facing summary**: Clear explanation of the symptom fixed or capability added.

### Downloads (for client / binary releases)

| Platform / File | Architecture / Mode | Notes |
| --------------- | ------------------- | ----- |
| `OnCue-X.Y.Z-windows-x64-setup.exe` | Windows x64 Installer | Installs per-user by default; registers `oncue://` deep links |
| `OnCue-X.Y.Z-windows-x64-portable.zip` | Windows x64 Portable | Self-contained (`portable_data/` beside `OnCue.exe`) |
| `OnCue-X.Y.Z-macos-universal.dmg` | macOS Universal | Apple Silicon & Intel DMG |
| `OnCue-X.Y.Z-android-arm64-v8a.apk` | Android ARM64 | Recommended for modern Android devices; release-signed |
| `OnCue-X.Y.Z-android-universal.apk` | Android Multi-ABI | Covers `arm64-v8a`, `armeabi-v7a`, and `x86_64` |
| `SHA256SUMS.txt` | Checksums | SHA-256 digests for all artifacts |

### Verification (SHA-256)
...collapsible PowerShell / shell commands...

**Full Changelog**: https://github.com/u4E0A/<repo>/compare/vPrev...vCurr
```

### Bad vs. Good Examples

| Quality | Example | Why |
| ------- | ------- | --- |
| Bad (Static boilerplate) | `Cross-platform Flutter client. Downloads: ... See CHANGELOG.md for details.` | Fails to show bug fixes or new features; users cannot tell why a patch release exists. |
| Bad (Internal spec dump) | `6-state / 12-action FSM with pointer-referenced CanonicalFact and SQLCheckpointer` | Reads like an internal engineering checklist; hides practical user value. |
| Good (User-first + factual) | `Fixed an Android release startup crash where R8 optimization stripped WorkManager's internal RoomDatabase constructor and notification icons.` | Immediately tells affected users what broke, that it is fixed, and concisely notes why. |

---

## 4. Automated Release Workflows & Container Publishing

Both public repositories wire `.github/workflows/release.yml` to `.github/scripts/build_release_notes.py`:

- Pushing a `v*` tag (or triggering `workflow_dispatch`) checks out the exact tag with `fetch-depth: 0`, extracts `## [<version>]` from `CHANGELOG.md` (failing fast if the section is missing or empty), computes `compare/<prev_tag>...<curr_tag>`, and creates or updates the GitHub Release.
- Tags matching `v0.*` or containing `-` (e.g. `-rc.1`) automatically set `--prerelease` on the GitHub Release.

### `oncue-core` Container Image Pipeline (Docker Hub + GHCR)

`oncue-core/.github/workflows/release.yml` validates release readiness, builds multi-architecture images (`linux/amd64` and `linux/arm64`), publishes them **only on tagged releases** (`v*` / `workflow_dispatch`), and then publishes the GitHub Release:

1. **`verify` job**:
   - Runs `.github/scripts/verify_release_version.py` to enforce exact SemVer alignment between the Git tag (`vX.Y.Z` / `vX.Y.Z-prerelease`), `core/backend/pyproject.toml`, `core/backend/oncue/__init__.py` (`__version__`), `core/clients/web/package.json`, and `CHANGELOG.md`.
   - Smoke-checks release note generation and executes the full backend (`ruff`, strict `mypy`, offline `pytest`) and frontend (`tsc`, `vitest`, `vite build`, `verify:bundle`) CI checks.
2. **`publish-docker` job**:
   - Publishes simultaneously to **Docker Hub (`u4e0a/oncue`)** and **GitHub Container Registry (`ghcr.io/u4e0a/oncue`)**.
   - Tag mapping stays strictly aligned with GitHub Releases:
     - Every release pushes `:<version>` (e.g. `0.2.1`) and `:<tag>` (e.g. `v0.2.1`).
     - Non-prerelease tags (`vX.Y.Z` without `-`) also update `:X.Y` (highest patch in `X.Y`), `:X` (highest in major `X >= 1`), and `:latest` (when highest overall stable release).
     - SemVer pre-releases (e.g. `v0.2.0-rc.1`) push only exact version tags and never overwrite `:latest`.
3. **`publish-release` job**:
   - Generates release notes (including `docker pull` / Compose snippets pinned to `u4e0a/oncue:<tag>`) and creates or updates the GitHub Release.

> [!IMPORTANT]
> **Required GitHub Actions Secrets (`u4E0A/oncue-core`)**:
> Configure `DOCKERHUB_USERNAME` (`u4e0a`) and a Docker Hub Read & Write Personal Access Token in `DOCKERHUB_TOKEN` under **Settings -> Secrets and variables -> Actions** (or via `gh secret set`). GHCR authenticates automatically with `GITHUB_TOKEN` (`packages: write`).

Meanwhile, `.github/workflows/ci.yml` runs a push-disabled (`push: false`) `docker` build verification job on `main` and pull requests so `Dockerfile` regressions are caught before tagging.

---

## 5. Pre-Release Checklist

Before tagging `vX.Y.Z`:

### Common (`oncue-core` & `oncue-client`)
1. Align version strings before tagging `vX.Y.Z`:
   - `oncue-core`: keep `core/backend/pyproject.toml` (`version`), `core/backend/oncue/__init__.py` (`__version__`), `core/clients/web/package.json` (`version`), and `CHANGELOG.md` (`## [X.Y.Z] - YYYY-MM-DD`) in sync (`verify_release_version.py` rejects mismatches).
   - `oncue-client`: move changes into `## [X.Y.Z] - YYYY-MM-DD` and update `pubspec.yaml` (`version: X.Y.Z+N`).
2. Verify CI passes on `main` with zero warnings/skips:
   - `oncue-core`: `ruff check`, strict `mypy`, offline `pytest`, frontend `typecheck`, `vitest`, Vite build (`0` warnings, every chunk `< 500 kB`), `verify:bundle`, and `ci.yml` Docker build check.
   - `oncue-client`: `dart run build_runner` up to date, `flutter gen-l10n` (`build/l10n_untranslated.txt` is `{}`), `flutter analyze` (`0` issues), `flutter test`.
3. Confirm Docker Hub secrets (`DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`) exist on `u4E0A/oncue-core` before pushing a `v*` tag.
4. Run pre-push hygiene checks: no machine-specific paths, credentials, test emails, or broken markdown links.

### Additional Client Checks (`oncue-client`)
1. Bump `pubspec.yaml` `version: X.Y.Z+N` with strictly increasing `+N`.
2. Confirm release signing secrets remain configured in GitHub Actions Secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`); never commit `*.jks`, `*.keystore`, or `key.properties`.
3. Verify the release workflow runs `apksigner verify --print-certs` and fails on debug signatures.
4. On native Android / R8 or desktop packaging changes, validate cold start in Release mode (including `minifyEnabled` + `shrinkResources`) and verify Windows Installer vs Portable data boundaries (`portable_data/` vs `%APPDATA%`).
