-- OnCue MySQL 8.0+ / MariaDB 10.6+ Schema Baseline (InnoDB + utf8mb4, aligned with SQLite 0001-0008 + Checkpointer)

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(128) NOT NULL PRIMARY KEY,
    applied_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
    user_id VARCHAR(128) NOT NULL PRIMARY KEY,
    username VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    email VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL UNIQUE,
    display_name VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    platform_uids_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    is_instance_admin TINYINT(1) NOT NULL DEFAULT 0,
    is_disabled TINYINT(1) NOT NULL DEFAULT 0,
    email_verified_at VARCHAR(64) NULL,
    plan_tier VARCHAR(32) NOT NULL DEFAULT 'free',
    CHECK (plan_tier IN ('free', 'pro', 'unlimited'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_users_disabled ON users(is_disabled);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id VARCHAR(128) NOT NULL PRIMARY KEY,
    work_preset VARCHAR(32) NOT NULL DEFAULT 'STANDARD_9_18',
    work_start_min INT NOT NULL DEFAULT 540,
    work_end_min INT NOT NULL DEFAULT 1080,
    timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
    quiet_start_min INT NULL,
    quiet_end_min INT NULL,
    cooldown_minutes INT NOT NULL DEFAULT 240,
    due_soon_minutes INT NOT NULL DEFAULT 120,
    llm_config_encrypted LONGTEXT NULL,
    CONSTRAINT fk_prefs_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_sessions (
    session_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    token_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_tokens (
    token_id VARCHAR(128) NOT NULL PRIMARY KEY,
    token_type VARCHAR(32) NOT NULL,
    user_id VARCHAR(128) NULL,
    name VARCHAR(255) NOT NULL,
    token_prefix VARCHAR(64) NOT NULL,
    token_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    permissions_json LONGTEXT NOT NULL,
    allowed_scope_ids_json LONGTEXT NULL,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NULL,
    revoked_at VARCHAR(64) NULL,
    last_used_at VARCHAR(64) NULL,
    CONSTRAINT fk_api_tokens_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scopes (
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
    parent_scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    name VARCHAR(255) NOT NULL,
    accent_color VARCHAR(32) NOT NULL DEFAULT '#4F46E5',
    liaison_user_id VARCHAR(128) NOT NULL,
    default_work_preset VARCHAR(32) NOT NULL DEFAULT 'STANDARD_9_18',
    default_work_start_min INT NOT NULL DEFAULT 540,
    default_work_end_min INT NOT NULL DEFAULT 1080,
    governance_mode VARCHAR(32) NOT NULL DEFAULT 'FLAT',
    allow_subordinate_direct_decline TINYINT(1) NOT NULL DEFAULT 1,
    allow_member_assign_others TINYINT(1) NOT NULL DEFAULT 1,
    allow_subordinate_cancel_superior_task TINYINT(1) NOT NULL DEFAULT 1,
    version INT NOT NULL DEFAULT 1,
    extensions_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CHECK (governance_mode IN ('FLAT', 'HIERARCHICAL'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scope_members (
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    user_id VARCHAR(128) NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    unique_aliases_json LONGTEXT NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    role VARCHAR(32) NOT NULL DEFAULT 'MEMBER',
    PRIMARY KEY (scope_id, user_id),
    CONSTRAINT fk_scope_members_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scope_invites (
    invite_code_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    created_by VARCHAR(128) NOT NULL,
    shadow_user_id VARCHAR(128) NULL,
    expires_at VARCHAR(64) NOT NULL,
    accepted_by_user_id VARCHAR(128) NULL,
    accepted_at VARCHAR(64) NULL,
    CONSTRAINT fk_scope_invites_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scope_links (
    source_scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    target_scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    tier VARCHAR(32) NOT NULL,
    PRIMARY KEY (source_scope_id, target_scope_id),
    CONSTRAINT fk_scope_links_src FOREIGN KEY (source_scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE,
    CONSTRAINT fk_scope_links_dst FOREIGN KEY (target_scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS canonical_facts (
    fact_id VARCHAR(128) NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    label VARCHAR(255) NOT NULL,
    definition LONGTEXT NOT NULL,
    value LONGTEXT NOT NULL,
    version INT NOT NULL DEFAULT 1,
    semantic_version INT NOT NULL DEFAULT 1,
    extensions_json LONGTEXT NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_canonical_facts_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tasks (
    task_id VARCHAR(128) NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    creator_id VARCHAR(128) NOT NULL,
    assignee_id VARCHAR(128) NOT NULL,
    pending_handoff_to VARCHAR(128) NULL,
    state VARCHAR(32) NOT NULL,
    title VARCHAR(255) NOT NULL,
    checklist_json LONGTEXT NOT NULL,
    deliverable TEXT NULL,
    due_at VARCHAR(64) NULL,
    duration_minutes INT NOT NULL DEFAULT 60,
    time_mode VARCHAR(32) NOT NULL DEFAULT 'TBD',
    flex_window_end VARCHAR(64) NULL,
    rigidity VARCHAR(32) NOT NULL DEFAULT 'NEGOTIABLE',
    locked_fields_json LONGTEXT NOT NULL,
    pending_diff_json LONGTEXT NOT NULL,
    source_spans_json LONGTEXT NOT NULL,
    source_text LONGTEXT NULL,
    missing_slots_json LONGTEXT NOT NULL,
    contract_bridge_id VARCHAR(128) NULL,
    upstream_cancelled TINYINT(1) NOT NULL DEFAULT 0,
    last_notified_at VARCHAR(64) NULL,
    external_refs_json LONGTEXT NOT NULL,
    extensions_json LONGTEXT NOT NULL,
    version INT NOT NULL DEFAULT 1,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_tasks_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_tasks_scope_state ON tasks(scope_id, state);
CREATE INDEX idx_tasks_assignee_state ON tasks(assignee_id, state);
CREATE INDEX idx_tasks_due_soon_scan ON tasks(state, time_mode, due_at);

CREATE TABLE IF NOT EXISTS task_dependencies (
    task_id VARCHAR(128) NOT NULL,
    depends_on_task_id VARCHAR(128) NOT NULL,
    PRIMARY KEY (task_id, depends_on_task_id),
    CONSTRAINT fk_task_deps_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_deps_upstream FOREIGN KEY (depends_on_task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_task_deps_upstream ON task_dependencies(depends_on_task_id);

CREATE TABLE IF NOT EXISTS task_fact_refs (
    task_id VARCHAR(128) NOT NULL,
    fact_id VARCHAR(128) NOT NULL,
    ack_semantic_version INT NOT NULL DEFAULT 0,
    PRIMARY KEY (task_id, fact_id),
    CONSTRAINT fk_task_fact_refs_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_fact_refs_fact FOREIGN KEY (fact_id) REFERENCES canonical_facts(fact_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_task_fact_refs_fact ON task_fact_refs(fact_id);

CREATE TABLE IF NOT EXISTS task_external_refs (
    system_name VARCHAR(64) NOT NULL,
    external_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    task_id VARCHAR(128) NOT NULL,
    PRIMARY KEY (system_name, external_id, scope_id),
    CONSTRAINT fk_task_ext_refs_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_events_audit (
    audit_id VARCHAR(128) NOT NULL PRIMARY KEY,
    task_id VARCHAR(128) NOT NULL,
    actor_id VARCHAR(128) NULL,
    action VARCHAR(64) NOT NULL,
    diff_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_task_audit_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_task_audit_task ON task_events_audit(task_id, created_at);

CREATE TABLE IF NOT EXISTS global_time_blocks (
    block_id VARCHAR(191) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    source_type VARCHAR(64) NOT NULL,
    source_id VARCHAR(191) NOT NULL,
    start_at VARCHAR(64) NOT NULL,
    end_at VARCHAR(64) NOT NULL,
    rigidity VARCHAR(32) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_blocks_user_range ON global_time_blocks(user_id, start_at, end_at);
CREATE INDEX idx_blocks_source ON global_time_blocks(source_type, source_id);

CREATE TABLE IF NOT EXISTS rebalance_transactions (
    rebalance_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    team_a_task_id VARCHAR(128) NOT NULL,
    team_b_scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    team_b_creator_id VARCHAR(128) NOT NULL,
    team_b_title VARCHAR(255) NOT NULL,
    team_b_checklist_json LONGTEXT NOT NULL,
    team_b_start_at VARCHAR(64) NOT NULL,
    team_b_duration_minutes INT NOT NULL,
    proposed_new_start_at VARCHAR(64) NOT NULL,
    proposed_new_end_at VARCHAR(64) NOT NULL,
    slack_summary TEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    attempt_count INT NOT NULL DEFAULT 1,
    last_rejection_reason TEXT NULL,
    version INT NOT NULL DEFAULT 1,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS domain_events (
    event_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    event_uid VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    event_type VARCHAR(128) NOT NULL,
    schema_version INT NOT NULL DEFAULT 1,
    occurred_at VARCHAR(64) NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    actor_id VARCHAR(128) NULL,
    target_user_ids_json LONGTEXT NOT NULL,
    payload_json LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
    webhook_id VARCHAR(128) NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    url VARCHAR(1024) NOT NULL,
    secret_encrypted VARCHAR(1024) NOT NULL,
    events_json LONGTEXT NOT NULL,
    created_by VARCHAR(128) NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    delivery_id VARCHAR(128) NOT NULL PRIMARY KEY,
    webhook_id VARCHAR(128) NOT NULL,
    event_id BIGINT NOT NULL,
    event_uid VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL,
    attempt_count INT NOT NULL DEFAULT 0,
    next_retry_at VARCHAR(64) NULL,
    last_status_code INT NULL,
    last_error TEXT NULL,
    payload_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_wh_deliv_sub FOREIGN KEY (webhook_id) REFERENCES webhook_subscriptions(webhook_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_wh_deliv_due ON webhook_deliveries(status, next_retry_at);

CREATE TABLE IF NOT EXISTS federation_bridges (
    bridge_id VARCHAR(128) NOT NULL PRIMARY KEY,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    contract_task_id VARCHAR(128) NOT NULL,
    bridge_token_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    peer_endpoint_url VARCHAR(1024) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    created_by VARCHAR(128) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_fed_bridges_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS idempotency_keys (
    principal_key VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    method VARCHAR(16) NOT NULL,
    path VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    idempotency_key VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    request_sha256 VARCHAR(128) NOT NULL,
    response_status INT NOT NULL,
    response_body LONGTEXT NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (principal_key, method, path, idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pending_notifications (
    notif_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    task_id VARCHAR(128) NOT NULL,
    trigger_kind VARCHAR(32) NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    scheduled_after VARCHAR(64) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    cancelled_at VARCHAR(64) NULL,
    dispatched_at VARCHAR(64) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_notif_due ON pending_notifications(dispatched_at, cancelled_at, scheduled_after);
CREATE INDEX idx_pending_notif_task_kind ON pending_notifications(task_id, trigger_kind, created_at);

CREATE TABLE IF NOT EXISTS instance_settings (
    singleton_id INT NOT NULL PRIMARY KEY,
    registration_mode VARCHAR(32) NOT NULL DEFAULT 'open',
    email_verification_required TINYINT(1) NOT NULL DEFAULT 0,
    smtp_host VARCHAR(255) NOT NULL DEFAULT '',
    smtp_port INT NOT NULL DEFAULT 587,
    smtp_username VARCHAR(255) NOT NULL DEFAULT '',
    smtp_password_encrypted VARCHAR(1024) NOT NULL DEFAULT '',
    smtp_from VARCHAR(255) NOT NULL DEFAULT '',
    smtp_use_tls TINYINT(1) NOT NULL DEFAULT 1,
    public_base_url VARCHAR(512) NOT NULL DEFAULT '',
    site_name VARCHAR(255) NOT NULL DEFAULT 'OnCue',
    site_subtitle VARCHAR(255) NOT NULL DEFAULT '团队协作与日程协调系统',
    announcement_banner VARCHAR(1024) NOT NULL DEFAULT '',
    footer_text VARCHAR(1024) NOT NULL DEFAULT '',
    icp_number VARCHAR(255) NOT NULL DEFAULT '',
    icp_url VARCHAR(1024) NOT NULL DEFAULT '',
    default_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
    llm_base_url VARCHAR(512) NOT NULL DEFAULT '',
    llm_model VARCHAR(255) NOT NULL DEFAULT '',
    llm_planning_model VARCHAR(255) NOT NULL DEFAULT '',
    llm_negotiation_model VARCHAR(255) NOT NULL DEFAULT '',
    llm_api_key_encrypted VARCHAR(1024) NOT NULL DEFAULT '',
    allow_user_byok TINYINT(1) NOT NULL DEFAULT 0,
    free_daily_ai_limit INT NOT NULL DEFAULT 20,
    pro_daily_ai_limit INT NOT NULL DEFAULT 200,
    updated_at VARCHAR(64) NOT NULL,
    CHECK (singleton_id = 1),
    CHECK (registration_mode IN ('open', 'invite_only', 'closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO instance_settings (singleton_id, updated_at)
VALUES (1, DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s+00:00'));

CREATE TABLE IF NOT EXISTS admin_sessions (
    admin_session_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    token_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_admin_sessions_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_admin_sessions_user ON admin_sessions(user_id);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    token_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    email VARCHAR(191) NOT NULL,
    token_hash VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    consumed_at VARCHAR(64) NULL,
    CONSTRAINT fk_email_verif_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_email_verif_user ON email_verification_tokens(user_id);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    log_id VARCHAR(128) NOT NULL PRIMARY KEY,
    actor_user_id VARCHAR(128) NOT NULL,
    actor_label VARCHAR(255) NOT NULL,
    action VARCHAR(128) NOT NULL,
    target_type VARCHAR(64) NOT NULL,
    target_id VARCHAR(191) NULL,
    summary VARCHAR(512) NOT NULL,
    meta_json LONGTEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_admin_audit_created ON admin_audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS ai_usage_daily (
    user_id VARCHAR(128) NOT NULL,
    usage_date VARCHAR(32) NOT NULL,
    call_count INT NOT NULL DEFAULT 0,
    updated_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (user_id, usage_date),
    CONSTRAINT fk_ai_usage_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS prompt_templates (
    prompt_key VARCHAR(64) NOT NULL,
    version INT NOT NULL,
    content LONGTEXT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 0,
    change_note VARCHAR(512) NOT NULL DEFAULT '',
    updated_by VARCHAR(128) NULL,
    created_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (prompt_key, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_prompt_templates_active ON prompt_templates(prompt_key, is_active);

CREATE TABLE IF NOT EXISTS user_notifications (
    notif_id VARCHAR(128) NOT NULL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    category VARCHAR(32) NOT NULL DEFAULT 'schedule',
    kind VARCHAR(64) NOT NULL,
    title VARCHAR(255) NOT NULL,
    body LONGTEXT NOT NULL,
    detail_json LONGTEXT NOT NULL,
    action_type VARCHAR(64) NULL,
    action_target_id VARCHAR(191) NULL,
    read_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    CHECK (category IN ('schedule', 'platform', 'security')),
    CONSTRAINT fk_user_notif_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_user_notifications_user_created ON user_notifications(user_id, created_at DESC);
CREATE INDEX idx_user_notifications_user_unread ON user_notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS task_negotiations (
    negotiation_id VARCHAR(128) NOT NULL PRIMARY KEY,
    task_id VARCHAR(128) NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    initiator_id VARCHAR(128) NOT NULL,
    recipient_id VARCHAR(128) NOT NULL,
    kind VARCHAR(32) NOT NULL DEFAULT 'counter_proposal',
    status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    stance VARCHAR(32) NOT NULL DEFAULT 'PROPOSE_CHANGES',
    raw_message LONGTEXT NOT NULL,
    summary_for_recipient VARCHAR(1024) NOT NULL DEFAULT '',
    proposed_changes_json LONGTEXT NOT NULL,
    impact_summary_json LONGTEXT NOT NULL,
    parse_source VARCHAR(32) NOT NULL DEFAULT 'manual',
    leader_decision VARCHAR(32) NULL,
    leader_reply LONGTEXT NOT NULL,
    decided_by VARCHAR(128) NULL,
    decided_at VARCHAR(64) NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CHECK (kind IN ('counter_proposal', 'direct_decline')),
    CHECK (status IN ('OPEN', 'ACCEPTED', 'COUNTERED', 'REJECTED', 'WITHDRAWN')),
    CHECK (stance IN ('COUNTER_TERMS', 'PROPOSE_CHANGES', 'REQUEST_REASSIGN', 'SUGGEST_CANCEL', 'DIRECT_DECLINE')),
    CHECK (parse_source IN ('llm', 'manual', 'direct_action')),
    CHECK (leader_decision IS NULL OR leader_decision IN ('accept', 'counter', 'reject', 'reassign', 'release_unassigned', 'cancel_task')),
    CONSTRAINT fk_task_neg_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_neg_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_neg_init FOREIGN KEY (initiator_id) REFERENCES users(user_id),
    CONSTRAINT fk_task_neg_rcpt FOREIGN KEY (recipient_id) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_task_negotiations_task_created ON task_negotiations(task_id, created_at DESC);
CREATE INDEX idx_task_negotiations_recipient_status ON task_negotiations(recipient_id, status, updated_at DESC);
CREATE INDEX idx_task_negotiations_initiator_status ON task_negotiations(initiator_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS lg_checkpoints (
    thread_id VARCHAR(191) NOT NULL,
    checkpoint_ns VARCHAR(191) NOT NULL DEFAULT '',
    checkpoint_id VARCHAR(191) NOT NULL,
    parent_checkpoint_id VARCHAR(191) NULL,
    type VARCHAR(128) NULL,
    checkpoint LONGBLOB NULL,
    metadata LONGBLOB NULL,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
    thread_id VARCHAR(191) NOT NULL,
    checkpoint_ns VARCHAR(191) NOT NULL DEFAULT '',
    checkpoint_id VARCHAR(191) NOT NULL,
    task_id VARCHAR(128) NOT NULL,
    task_path VARCHAR(255) NOT NULL DEFAULT '',
    idx INT NOT NULL,
    channel VARCHAR(191) NOT NULL,
    type VARCHAR(128) NULL,
    value LONGBLOB NULL,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
