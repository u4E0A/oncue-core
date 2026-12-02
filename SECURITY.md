# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` (`main`) | Yes |

## Reporting a Vulnerability

Please **do not open public GitHub issues** for security vulnerabilities, authentication bypasses, cross-scope data leaks, or secret exposure bugs.

Report all security issues privately through **GitHub Private Vulnerability Reporting**:

- [Open a Private Security Advisory](https://github.com/u4E0A/oncue-core/security/advisories/new) (`Security -> Advisories -> Report a vulnerability`)

Include the following details so maintainers can reproduce and fix the issue quickly:

- Affected component (`core/backend/oncue/{domain,api,infra,orchestrator,adapters}/`, `core/clients/web/`).
- Minimal reproduction steps or sanitized HTTP trace (redact all tokens, passwords, and API keys).
- Expected privacy/isolation behavior versus observed behavior.

We aim to acknowledge reports within **48 hours** and coordinate disclosure once a fix is verified.

---

## Security Architecture Summary

OnCue treats cross-team privacy isolation and credential hygiene as core invariants:

- **Password Storage**: Account passwords are hashed using Python `hashlib.scrypt` with per-user salts (`core/backend/oncue/infra/security.py`).
- **Encryption at Rest**: User BYOK LLM API keys, outbound webhook HMAC secrets, and admin SMTP credentials stored in SQLite, PostgreSQL, or MySQL are encrypted with symmetric **Fernet** (`ONCUE_SECRET_KEY`, or auto-generated `.data/.secret_key` with `0600` permissions on first startup).
- **Scoped Token Model (`Principal`)**:
  - `oc_pat_*`: User-scoped personal access token stored as a SHA-256 hash (plaintext shown once on creation).
  - `oc_bot_*`: Scope-restricted integration token; blocked from `personal/{user_id}` scopes (`ForbiddenScopeError`).
  - `oc_brg_*`: Single-card contract token isolated to `FederationBridge`.
- **Availability Radar Redaction**: `ScheduleService.get_member_radar` strips source `scope_id`, team names, and task titles, returning only `(start_at, end_at, rigidity)` and free slot windows. Cross-team `RebalanceTransaction` requests conceal Team B details from Team A.
- **Webhook & Bridge Signature Verification**:
  - Outbound webhooks send `X-OnCue-Timestamp` and `X-OnCue-Signature-256` (`sha256=<hmac_hex>` over `f"{ts}." + raw_body`).
  - Federation bridge inbound endpoints verify constant-time HMAC (`hmac.compare_digest`) within a **±300 second** replay window.
- **Attachment Download Safety**: Attachment downloads set `X-Content-Type-Options: nosniff` and RFC 5987 `Content-Disposition`; `?inline=true` only permits raster images (`png`/`jpeg`/`webp`/`gif`) and forces `attachment` for `.svg`/`.html` and other types.
- **Credential Hygiene**: Never commit `.env`, `.data/`, certificates, or test API keys into version control.
