# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` (`main`) | Yes |

## Reporting a Vulnerability

Please **do not open public GitHub issues** for security vulnerabilities, authentication bypasses, cross-scope data leaks, or secret exposure bugs.

Instead:

1. Use **GitHub Private Vulnerability Reporting** (Security -> Advisories -> Report a vulnerability) if enabled on the repository fork/upstream.
2. Include the following details so maintainers can reproduce and patch quickly:
   - Affected component (`domain/`, `api/`, `infra/`, `orchestrator/`, `clients/web/`).
   - Minimal reproduction steps or HTTP request trace (redact all credentials).
   - Expected privacy/isolation invariant vs. observed behavior.

We aim to acknowledge reports within **48 hours** and coordinate disclosure once a tested fix is ready.

---

## Security Architecture Summary

OnCue treats cross-team privacy isolation and credential hygiene as first-class invariants:

- **Password Storage**: Account passwords are hashed using Python `hashlib.scrypt` with per-user cryptographic salts (`backend/oncue/infra/security.py`).
- **Encryption at Rest**: User BYOK LLM API keys and Outbound Webhook HMAC secrets stored in `.data/oncue.db` are encrypted with symmetric **Fernet** (`ONCUE_SECRET_KEY`, or auto-generated `.data/.secret_key` with `0600` permissions on first startup).
- **Scoped Token Model (`Principal`)**:
  - `oc_pat_*`: User-scoped personal access token (never logged in plaintext; stored as SHA-256 hash; plaintext shown once at creation).
  - `oc_bot_*`: Space-restricted automation token; strictly prohibited from accessing `personal/{user_id}` scopes (`ForbiddenScopeError`).
  - `oc_brg_*`: Single-card contract token isolated to `FederationBridge`.
- **Availability Radar Redaction**: `ScheduleService.get_member_radar` strips source `scope_id`, team names, and task titles, returning only `(start_at, end_at, rigidity)` and free slot windows. Two-phase cross-team `RebalanceTransaction` requests conceal Team B details from Team A.
- **Webhook & Bridge Signature Verification**:
  - Outbound webhooks include `X-OnCue-Timestamp` and `X-OnCue-Signature-256` (`sha256=<hmac_hex>` over `f"{ts}." + raw_body`).
  - Federation bridge inbound endpoints enforce constant-time HMAC comparison (`hmac.compare_digest`) and a **±300 second** timestamp anti-replay window.
- **No Unsolicited Mock Data**: Never commit `.env`, `.data/`, or test API keys into version control.
