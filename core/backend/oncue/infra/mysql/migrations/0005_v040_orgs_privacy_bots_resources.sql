-- OnCue v0.4.0 MySQL 8.0+ / MariaDB 10.6+ migration: privacy preferences, lightweight organizations,
-- invite_id lifecycle, resource ownership & AI usage ledger, Bot grants & audit,
-- durable ai_runs, and multi-instance worker claims/leases.

-- 1. User privacy preferences
ALTER TABLE user_preferences
    ADD COLUMN search_visibility VARCHAR(32) NOT NULL DEFAULT 'exact_username'
    CHECK (search_visibility IN ('public', 'exact_username', 'shared_scope_only', 'hidden'));

ALTER TABLE user_preferences
    ADD COLUMN direct_add_policy VARCHAR(32) NOT NULL DEFAULT 'confirm_always'
    CHECK (direct_add_policy IN ('anyone', 'shared_scope_only', 'confirm_always', 'self_join_only'));

-- 2. Lightweight organizations
CREATE TABLE IF NOT EXISTS organizations (
    org_id VARCHAR(128) NOT NULL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL UNIQUE,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    created_by VARCHAR(128) NOT NULL,
    archived_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CHECK (status IN ('active', 'archived'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS organization_members (
    org_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'MEMBER',
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    joined_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (org_id, user_id),
    CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER')),
    CHECK (status IN ('active', 'suspended')),
    CONSTRAINT fk_org_members_org FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE,
    CONSTRAINT fk_org_members_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_org_members_user ON organization_members(user_id, status);

CREATE TABLE IF NOT EXISTS organization_invites (
    invite_id VARCHAR(128) NOT NULL PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    target_user_id VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'MEMBER',
    invited_by VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    expires_at VARCHAR(64) NOT NULL,
    decided_by VARCHAR(128) NULL,
    decided_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    CHECK (role IN ('ADMIN', 'MEMBER')),
    CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
    CONSTRAINT fk_org_invites_org FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE,
    CONSTRAINT fk_org_invites_target FOREIGN KEY (target_user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_org_invites_org_status ON organization_invites(org_id, status);
CREATE INDEX idx_org_invites_target_status ON organization_invites(target_user_id, status);

CREATE TABLE IF NOT EXISTS organization_scope_transfers (
    transfer_id VARCHAR(128) NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    org_id VARCHAR(128) NOT NULL,
    kind VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    from_org_id VARCHAR(128) NULL,
    to_org_id VARCHAR(128) NULL,
    transfer_existing_attachments TINYINT(1) NOT NULL DEFAULT 0,
    attachment_policy VARCHAR(32) NOT NULL DEFAULT 'keep_existing',
    requested_by VARCHAR(128) NOT NULL,
    approved_by VARCHAR(128) NULL,
    reason VARCHAR(512) NOT NULL DEFAULT '',
    snapshot_json LONGTEXT NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    effective_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CHECK (kind IN ('adopt', 'detach')),
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
    CONSTRAINT fk_org_transfers_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE,
    CONSTRAINT fk_org_transfers_org FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_org_transfers_scope_status ON organization_scope_transfers(scope_id, status);
CREATE INDEX idx_org_transfers_org_status ON organization_scope_transfers(org_id, status);

CREATE TABLE IF NOT EXISTS organization_audit_logs (
    log_id VARCHAR(128) NOT NULL PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    actor_user_id VARCHAR(128) NOT NULL,
    actor_label VARCHAR(255) NOT NULL,
    action VARCHAR(128) NOT NULL,
    target_type VARCHAR(64) NOT NULL,
    target_id VARCHAR(191) NULL,
    summary VARCHAR(512) NOT NULL,
    meta_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_org_audit_org FOREIGN KEY (org_id) REFERENCES organizations(org_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_org_audit_org_created ON organization_audit_logs(org_id, created_at DESC);

-- 3. Optional organization ownership on scopes
ALTER TABLE scopes ADD COLUMN organization_id VARCHAR(128) NULL;
CREATE INDEX idx_scopes_org ON scopes(organization_id);

-- 4. Rebuild scope_invites with non-secret invite_id PK
CREATE TABLE scope_invites_new (
    invite_id VARCHAR(128) NOT NULL PRIMARY KEY,
    invite_kind VARCHAR(32) NOT NULL DEFAULT 'link',
    invite_code_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL UNIQUE,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    created_by VARCHAR(128) NOT NULL,
    target_user_id VARCHAR(128) NULL,
    bound_user_id VARCHAR(128) NULL,
    shadow_user_id VARCHAR(128) NULL,
    unique_aliases_json LONGTEXT NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    expires_at VARCHAR(64) NOT NULL,
    accepted_by_user_id VARCHAR(128) NULL,
    accepted_at VARCHAR(64) NULL,
    decided_by VARCHAR(128) NULL,
    decided_at VARCHAR(64) NULL,
    revoked_by VARCHAR(128) NULL,
    revoked_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    CHECK (invite_kind IN ('link', 'targeted')),
    CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
    CONSTRAINT fk_scope_invites_new_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO scope_invites_new (
    invite_id, invite_kind, invite_code_hash, scope_id, created_by,
    target_user_id, bound_user_id, shadow_user_id, unique_aliases_json,
    status, expires_at, accepted_by_user_id, accepted_at,
    decided_by, decided_at, revoked_by, revoked_at, created_at
)
SELECT
    CONCAT('inv_', SUBSTR(invite_code_hash, 1, 24)),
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
RENAME TABLE scope_invites_new TO scope_invites;

CREATE INDEX idx_scope_invites_scope_status ON scope_invites(scope_id, status);
CREATE INDEX idx_scope_invites_target_status ON scope_invites(target_user_id, status);

-- 5. Bot ownership metadata, explicit scope grants, and audit logs
ALTER TABLE api_tokens
    ADD COLUMN bot_kind VARCHAR(32) NULL
    CHECK (bot_kind IS NULL OR bot_kind IN ('personal', 'workspace', 'organization'));

ALTER TABLE api_tokens
    ADD COLUMN organization_id VARCHAR(128) NULL;

ALTER TABLE api_tokens
    ADD COLUMN responsible_user_id VARCHAR(128) NULL;

ALTER TABLE api_tokens
    ADD COLUMN allow_direct_write TINYINT(1) NOT NULL DEFAULT 0;

ALTER TABLE api_tokens
    ADD COLUMN grant_version INT NOT NULL DEFAULT 1;

UPDATE api_tokens SET responsible_user_id = user_id WHERE responsible_user_id IS NULL;

UPDATE api_tokens
SET revoked_at = DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s+00:00')
WHERE token_type = 'bot' AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS bot_scope_grants (
    grant_id VARCHAR(128) NOT NULL PRIMARY KEY,
    token_id VARCHAR(128) NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    permissions_json LONGTEXT NOT NULL,
    resource_owner_type VARCHAR(32) NOT NULL,
    resource_owner_id VARCHAR(128) NOT NULL,
    granted_by VARCHAR(128) NOT NULL,
    approved_by VARCHAR(128) NULL,
    expires_at VARCHAR(64) NULL,
    grant_version INT NOT NULL DEFAULT 1,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    revoked_at VARCHAR(64) NULL,
    UNIQUE KEY uq_bot_grants_token_scope (token_id, scope_id),
    CHECK (status IN ('pending', 'active', 'paused', 'revoked')),
    CHECK (resource_owner_type IN ('user', 'organization')),
    CONSTRAINT fk_bot_grants_token FOREIGN KEY (token_id) REFERENCES api_tokens(token_id) ON DELETE CASCADE,
    CONSTRAINT fk_bot_grants_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_bot_grants_scope_status ON bot_scope_grants(scope_id, status);
CREATE INDEX idx_bot_grants_token_status ON bot_scope_grants(token_id, status);

CREATE TABLE IF NOT EXISTS bot_audit_logs (
    log_id VARCHAR(128) NOT NULL PRIMARY KEY,
    token_id VARCHAR(128) NOT NULL,
    bot_kind VARCHAR(32) NOT NULL,
    org_id VARCHAR(128) NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    actor_user_id VARCHAR(128) NULL,
    action VARCHAR(128) NOT NULL,
    target_id VARCHAR(191) NULL,
    grant_version INT NOT NULL DEFAULT 1,
    decision VARCHAR(16) NOT NULL,
    summary VARCHAR(512) NOT NULL,
    meta_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CHECK (decision IN ('allowed', 'denied'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_bot_audit_token_created ON bot_audit_logs(token_id, created_at DESC);
CREATE INDEX idx_bot_audit_org_created ON bot_audit_logs(org_id, created_at DESC);
CREATE INDEX idx_bot_audit_scope_created ON bot_audit_logs(scope_id, created_at DESC);

-- 6. Attachment single resource owner & transfer audit backfill
ALTER TABLE task_attachments
    ADD COLUMN resource_owner_type VARCHAR(32) NOT NULL DEFAULT 'user'
    CHECK (resource_owner_type IN ('user', 'organization'));

ALTER TABLE task_attachments
    ADD COLUMN resource_owner_id VARCHAR(128) NOT NULL DEFAULT '';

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

CREATE INDEX idx_task_attachments_owner
    ON task_attachments(resource_owner_type, resource_owner_id);
CREATE INDEX idx_task_attachments_scope_owner
    ON task_attachments(scope_id, resource_owner_type, resource_owner_id);

CREATE TABLE IF NOT EXISTS attachment_transfer_audits (
    transfer_audit_id VARCHAR(128) NOT NULL PRIMARY KEY,
    attachment_id VARCHAR(128) NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    from_owner_type VARCHAR(32) NOT NULL,
    from_owner_id VARCHAR(128) NOT NULL,
    to_owner_type VARCHAR(32) NOT NULL,
    to_owner_id VARCHAR(128) NOT NULL,
    actor_user_id VARCHAR(128) NULL,
    reason VARCHAR(512) NOT NULL DEFAULT '',
    created_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_att_transfer_audit_att ON attachment_transfer_audits(attachment_id, created_at DESC);
CREATE INDEX idx_att_transfer_audit_scope ON attachment_transfer_audits(scope_id, created_at DESC);

-- 7. Rebuild ai_usage_daily keyed by (owner_type, owner_id, usage_date) & add idempotent ledger
CREATE TABLE ai_usage_daily_new (
    owner_type VARCHAR(32) NOT NULL,
    owner_id VARCHAR(128) NOT NULL,
    usage_date VARCHAR(32) NOT NULL,
    call_count INT NOT NULL DEFAULT 0,
    updated_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (owner_type, owner_id, usage_date),
    CHECK (owner_type IN ('user', 'organization'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO ai_usage_daily_new (owner_type, owner_id, usage_date, call_count, updated_at)
SELECT 'user', user_id, usage_date, call_count, updated_at FROM ai_usage_daily;

DROP TABLE ai_usage_daily;
RENAME TABLE ai_usage_daily_new TO ai_usage_daily;

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
    request_id VARCHAR(128) NOT NULL PRIMARY KEY,
    owner_type VARCHAR(32) NOT NULL,
    owner_id VARCHAR(128) NOT NULL,
    usage_date VARCHAR(32) NOT NULL,
    units INT NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    actor_user_id VARCHAR(128) NULL,
    token_id VARCHAR(128) NULL,
    created_at VARCHAR(64) NOT NULL,
    refunded_at VARCHAR(64) NULL,
    CHECK (owner_type IN ('user', 'organization'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_ai_usage_ledger_owner_date
    ON ai_usage_ledger(owner_type, owner_id, usage_date);

-- 8. Durable AI runs
CREATE TABLE IF NOT EXISTS ai_runs (
    run_id VARCHAR(128) NOT NULL PRIMARY KEY,
    graph_name VARCHAR(32) NOT NULL,
    owner_user_id VARCHAR(128) NOT NULL,
    initiator_principal_type VARCHAR(32) NOT NULL DEFAULT 'user',
    initiator_token_id VARCHAR(128) NULL,
    initiator_bot_kind VARCHAR(32) NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    quota_request_id VARCHAR(128) NULL,
    charged_units INT NOT NULL DEFAULT 0,
    status VARCHAR(32) NOT NULL,
    stage VARCHAR(64) NOT NULL,
    interrupt_payload_json LONGTEXT NULL,
    draft_hash VARCHAR(128) NULL,
    result_json LONGTEXT NOT NULL,
    error_code VARCHAR(128) NULL,
    error_detail TEXT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CHECK (status IN ('RUNNING', 'WAITING_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_ai_runs_owner_status ON ai_runs(owner_user_id, status, updated_at DESC);
CREATE INDEX idx_ai_runs_status_updated ON ai_runs(status, updated_at);

-- 9. Multi-instance worker claims, webhook event dedupe, and leases
ALTER TABLE webhook_deliveries
    ADD COLUMN claimed_by VARCHAR(128) NULL;

ALTER TABLE webhook_deliveries
    ADD COLUMN claim_expires_at VARCHAR(64) NULL;

DELETE w1 FROM webhook_deliveries w1
INNER JOIN webhook_deliveries w2
    ON w1.webhook_id = w2.webhook_id
   AND w1.event_uid = w2.event_uid
   AND w1.delivery_id > w2.delivery_id;

CREATE UNIQUE INDEX uq_wh_deliv_webhook_event
    ON webhook_deliveries(webhook_id, event_uid);

ALTER TABLE pending_notifications
    ADD COLUMN claimed_by VARCHAR(128) NULL;

ALTER TABLE pending_notifications
    ADD COLUMN claim_expires_at VARCHAR(64) NULL;

CREATE TABLE IF NOT EXISTS worker_leases (
    lease_name VARCHAR(128) NOT NULL PRIMARY KEY,
    holder_id VARCHAR(128) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
