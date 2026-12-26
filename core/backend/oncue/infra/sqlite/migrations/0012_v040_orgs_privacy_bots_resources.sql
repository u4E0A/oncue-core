-- OnCue v0.4.0 SQLite migration: privacy preferences, lightweight organizations,
-- invite_id lifecycle, resource ownership & AI usage ledger, Bot grants & audit,
-- durable ai_runs, and multi-instance worker claims/leases.

-- 1. User privacy preferences (external discovery & direct-add controls)
ALTER TABLE user_preferences
    ADD COLUMN search_visibility TEXT NOT NULL DEFAULT 'exact_username'
    CHECK (search_visibility IN ('public', 'exact_username', 'shared_scope_only', 'hidden'));

ALTER TABLE user_preferences
    ADD COLUMN direct_add_policy TEXT NOT NULL DEFAULT 'confirm_always'
    CHECK (direct_add_policy IN ('anyone', 'shared_scope_only', 'confirm_always', 'self_join_only'));

-- 2. Lightweight organizations
CREATE TABLE IF NOT EXISTS organizations (
    org_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_by TEXT NOT NULL,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_members (
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    joined_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (org_id, user_id),
    FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_org_members_user ON organization_members(user_id, status);

CREATE TABLE IF NOT EXISTS organization_invites (
    invite_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('ADMIN', 'MEMBER')),
    invited_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
    expires_at TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE,
    FOREIGN KEY (target_user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_org_invites_org_status ON organization_invites(org_id, status);
CREATE INDEX IF NOT EXISTS idx_org_invites_target_status ON organization_invites(target_user_id, status);

CREATE TABLE IF NOT EXISTS organization_scope_transfers (
    transfer_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL,
    org_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('adopt', 'detach')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
    from_org_id TEXT,
    to_org_id TEXT,
    transfer_existing_attachments INTEGER NOT NULL DEFAULT 0,
    attachment_policy TEXT NOT NULL DEFAULT 'keep_existing',
    requested_by TEXT NOT NULL,
    approved_by TEXT,
    reason TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    expires_at TEXT NOT NULL,
    effective_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE,
    FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_org_transfers_scope_status ON organization_scope_transfers(scope_id, status);
CREATE INDEX IF NOT EXISTS idx_org_transfers_org_status ON organization_scope_transfers(org_id, status);

CREATE TABLE IF NOT EXISTS organization_audit_logs (
    log_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    actor_user_id TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    summary TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_org_audit_org_created ON organization_audit_logs(org_id, created_at DESC);

-- 3. Optional organization ownership on scopes
ALTER TABLE scopes ADD COLUMN organization_id TEXT;
CREATE INDEX IF NOT EXISTS idx_scopes_org ON scopes(organization_id);

-- 4. Rebuild scope_invites with non-secret invite_id PK and full lifecycle columns
CREATE TABLE scope_invites_new (
    invite_id TEXT PRIMARY KEY,
    invite_kind TEXT NOT NULL DEFAULT 'link' CHECK (invite_kind IN ('link', 'targeted')),
    invite_code_hash TEXT UNIQUE,
    scope_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    target_user_id TEXT,
    bound_user_id TEXT,
    shadow_user_id TEXT,
    unique_aliases_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
    expires_at TEXT NOT NULL,
    accepted_by_user_id TEXT,
    accepted_at TEXT,
    decided_by TEXT,
    decided_at TEXT,
    revoked_by TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
);

INSERT INTO scope_invites_new (
    invite_id, invite_kind, invite_code_hash, scope_id, created_by,
    target_user_id, bound_user_id, shadow_user_id, unique_aliases_json,
    status, expires_at, accepted_by_user_id, accepted_at,
    decided_by, decided_at, revoked_by, revoked_at, created_at
)
SELECT
    'inv_' || SUBSTR(invite_code_hash, 1, 24),
    'link',
    invite_code_hash,
    scope_id,
    created_by,
    NULL,
    NULL,
    shadow_user_id,
    '[]',
    CASE WHEN accepted_at IS NOT NULL THEN 'accepted' ELSE 'expired' END,
    expires_at,
    accepted_by_user_id,
    accepted_at,
    accepted_by_user_id,
    accepted_at,
    NULL,
    NULL,
    COALESCE(accepted_at, expires_at)
FROM scope_invites;

DROP TABLE scope_invites;
ALTER TABLE scope_invites_new RENAME TO scope_invites;

CREATE INDEX IF NOT EXISTS idx_scope_invites_scope_status ON scope_invites(scope_id, status);
CREATE INDEX IF NOT EXISTS idx_scope_invites_target_status ON scope_invites(target_user_id, status);

-- 5. Bot ownership metadata, explicit scope grants, and audit logs
ALTER TABLE api_tokens
    ADD COLUMN bot_kind TEXT CHECK (bot_kind IS NULL OR bot_kind IN ('personal', 'workspace', 'organization'));
ALTER TABLE api_tokens ADD COLUMN organization_id TEXT;
ALTER TABLE api_tokens ADD COLUMN responsible_user_id TEXT;
ALTER TABLE api_tokens ADD COLUMN allow_direct_write INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_tokens ADD COLUMN grant_version INTEGER NOT NULL DEFAULT 1;

UPDATE api_tokens SET responsible_user_id = user_id WHERE responsible_user_id IS NULL;

-- Revoke pre-v0.4.0 Bot tokens lacking explicit v0.4.0 grant records
UPDATE api_tokens
SET revoked_at = strftime('%Y-%m-%dT%H:%M:%f+00:00', 'now')
WHERE token_type = 'bot' AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS bot_scope_grants (
    grant_id TEXT PRIMARY KEY,
    token_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'revoked')),
    permissions_json TEXT NOT NULL DEFAULT '[]',
    resource_owner_type TEXT NOT NULL CHECK (resource_owner_type IN ('user', 'organization')),
    resource_owner_id TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    approved_by TEXT,
    expires_at TEXT,
    grant_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revoked_at TEXT,
    UNIQUE (token_id, scope_id),
    FOREIGN KEY (token_id) REFERENCES api_tokens(token_id) ON DELETE CASCADE,
    FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bot_grants_scope_status ON bot_scope_grants(scope_id, status);
CREATE INDEX IF NOT EXISTS idx_bot_grants_token_status ON bot_scope_grants(token_id, status);

CREATE TABLE IF NOT EXISTS bot_audit_logs (
    log_id TEXT PRIMARY KEY,
    token_id TEXT NOT NULL,
    bot_kind TEXT NOT NULL,
    org_id TEXT,
    scope_id TEXT,
    actor_user_id TEXT,
    action TEXT NOT NULL,
    target_id TEXT,
    grant_version INTEGER NOT NULL DEFAULT 1,
    decision TEXT NOT NULL CHECK (decision IN ('allowed', 'denied')),
    summary TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bot_audit_token_created ON bot_audit_logs(token_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_audit_org_created ON bot_audit_logs(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_audit_scope_created ON bot_audit_logs(scope_id, created_at DESC);

-- 6. Attachment single resource owner & transfer audit backfill
ALTER TABLE task_attachments
    ADD COLUMN resource_owner_type TEXT NOT NULL DEFAULT 'user'
    CHECK (resource_owner_type IN ('user', 'organization'));
ALTER TABLE task_attachments ADD COLUMN resource_owner_id TEXT NOT NULL DEFAULT '';

UPDATE task_attachments
SET
    resource_owner_type = 'user',
    resource_owner_id = CASE
        WHEN scope_id LIKE 'personal/%' THEN SUBSTR(scope_id, 10)
        WHEN EXISTS (
            SELECT 1 FROM scope_members m
            WHERE m.scope_id = task_attachments.scope_id
              AND m.user_id = task_attachments.uploader_id
              AND m.status = 'ACTIVE'
        ) AND EXISTS (
            SELECT 1 FROM users u WHERE u.user_id = task_attachments.uploader_id
        ) THEN task_attachments.uploader_id
        ELSE COALESCE(
            (SELECT m2.user_id FROM scope_members m2
             WHERE m2.scope_id = task_attachments.scope_id
               AND m2.role = 'OWNER'
               AND m2.status = 'ACTIVE'
             ORDER BY m2.user_id ASC LIMIT 1),
            (SELECT s.liaison_user_id FROM scopes s WHERE s.scope_id = task_attachments.scope_id),
            task_attachments.uploader_id
        )
    END
WHERE resource_owner_id = '';

CREATE INDEX IF NOT EXISTS idx_task_attachments_owner
    ON task_attachments(resource_owner_type, resource_owner_id);
CREATE INDEX IF NOT EXISTS idx_task_attachments_scope_owner
    ON task_attachments(scope_id, resource_owner_type, resource_owner_id);

CREATE TABLE IF NOT EXISTS attachment_transfer_audits (
    transfer_audit_id TEXT PRIMARY KEY,
    attachment_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    from_owner_type TEXT NOT NULL,
    from_owner_id TEXT NOT NULL,
    to_owner_type TEXT NOT NULL,
    to_owner_id TEXT NOT NULL,
    actor_user_id TEXT,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_att_transfer_audit_att ON attachment_transfer_audits(attachment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_att_transfer_audit_scope ON attachment_transfer_audits(scope_id, created_at DESC);

-- 7. Rebuild ai_usage_daily keyed by (owner_type, owner_id, usage_date) & add idempotent ledger
CREATE TABLE ai_usage_daily_new (
    owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'organization')),
    owner_id TEXT NOT NULL,
    usage_date TEXT NOT NULL,
    call_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (owner_type, owner_id, usage_date)
);

INSERT INTO ai_usage_daily_new (owner_type, owner_id, usage_date, call_count, updated_at)
SELECT 'user', user_id, usage_date, call_count, updated_at FROM ai_usage_daily;

DROP TABLE ai_usage_daily;
ALTER TABLE ai_usage_daily_new RENAME TO ai_usage_daily;

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
    request_id TEXT PRIMARY KEY,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'organization')),
    owner_id TEXT NOT NULL,
    usage_date TEXT NOT NULL,
    units INTEGER NOT NULL,
    scope_id TEXT,
    actor_user_id TEXT,
    token_id TEXT,
    created_at TEXT NOT NULL,
    refunded_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_ledger_owner_date
    ON ai_usage_ledger(owner_type, owner_id, usage_date);

-- 8. Durable AI runs for cross-node query/resume/cancel & timeout refund
CREATE TABLE IF NOT EXISTS ai_runs (
    run_id TEXT PRIMARY KEY,
    graph_name TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    initiator_principal_type TEXT NOT NULL DEFAULT 'user',
    initiator_token_id TEXT,
    initiator_bot_kind TEXT,
    scope_id TEXT,
    quota_request_id TEXT,
    charged_units INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('RUNNING', 'WAITING_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED')),
    stage TEXT NOT NULL,
    interrupt_payload_json TEXT,
    draft_hash TEXT,
    result_json TEXT NOT NULL DEFAULT '{}',
    error_code TEXT,
    error_detail TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_runs_owner_status ON ai_runs(owner_user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_runs_status_updated ON ai_runs(status, updated_at);

-- 9. Multi-instance worker claims, webhook event dedupe, and leases
ALTER TABLE webhook_deliveries ADD COLUMN claimed_by TEXT;
ALTER TABLE webhook_deliveries ADD COLUMN claim_expires_at TEXT;

DELETE FROM webhook_deliveries
WHERE delivery_id NOT IN (
    SELECT MIN(delivery_id) FROM webhook_deliveries GROUP BY webhook_id, event_uid
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_wh_deliv_webhook_event
    ON webhook_deliveries(webhook_id, event_uid);

ALTER TABLE pending_notifications ADD COLUMN claimed_by TEXT;
ALTER TABLE pending_notifications ADD COLUMN claim_expires_at TEXT;

CREATE TABLE IF NOT EXISTS worker_leases (
    lease_name TEXT PRIMARY KEY,
    holder_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
