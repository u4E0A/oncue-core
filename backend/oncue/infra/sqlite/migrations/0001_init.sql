-- OnCue Phase 1 SQLite Schema (WAL + Foreign Keys + FTS5)

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    is_local_owner INTEGER NOT NULL DEFAULT 0,
    platform_uids_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
    work_preset TEXT NOT NULL DEFAULT 'STANDARD_9_18',
    work_start_min INTEGER NOT NULL DEFAULT 540,
    work_end_min INTEGER NOT NULL DEFAULT 1080,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    quiet_start_min INTEGER,
    quiet_end_min INTEGER,
    cooldown_minutes INTEGER NOT NULL DEFAULT 240,
    due_soon_minutes INTEGER NOT NULL DEFAULT 120,
    llm_config_encrypted TEXT
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    session_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
    token_id TEXT PRIMARY KEY,
    token_type TEXT NOT NULL,
    user_id TEXT REFERENCES users(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    permissions_json TEXT NOT NULL,
    allowed_scope_ids_json TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS scopes (
    scope_id TEXT PRIMARY KEY,
    parent_scope_id TEXT,
    name TEXT NOT NULL,
    accent_color TEXT NOT NULL DEFAULT '#4F46E5',
    liaison_user_id TEXT NOT NULL,
    default_work_preset TEXT NOT NULL DEFAULT 'STANDARD_9_18',
    default_work_start_min INTEGER NOT NULL DEFAULT 540,
    default_work_end_min INTEGER NOT NULL DEFAULT 1080,
    version INTEGER NOT NULL DEFAULT 1,
    extensions_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scope_members (
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    unique_aliases_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    role TEXT NOT NULL DEFAULT 'MEMBER',
    PRIMARY KEY (scope_id, user_id)
);

CREATE TABLE IF NOT EXISTS scope_invites (
    invite_code_hash TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    created_by TEXT NOT NULL,
    shadow_user_id TEXT,
    expires_at TEXT NOT NULL,
    accepted_by_user_id TEXT,
    accepted_at TEXT
);

CREATE TABLE IF NOT EXISTS scope_links (
    source_scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    target_scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    tier TEXT NOT NULL,
    PRIMARY KEY (source_scope_id, target_scope_id)
);

CREATE TABLE IF NOT EXISTS canonical_facts (
    fact_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    definition TEXT NOT NULL,
    value TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    semantic_version INTEGER NOT NULL DEFAULT 1,
    extensions_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    creator_id TEXT NOT NULL,
    assignee_id TEXT NOT NULL,
    pending_handoff_to TEXT,
    state TEXT NOT NULL,
    title TEXT NOT NULL,
    checklist_json TEXT NOT NULL DEFAULT '[]',
    deliverable TEXT,
    due_at TEXT,
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    time_mode TEXT NOT NULL DEFAULT 'TBD',
    flex_window_end TEXT,
    rigidity TEXT NOT NULL DEFAULT 'NEGOTIABLE',
    locked_fields_json TEXT NOT NULL DEFAULT '[]',
    pending_diff_json TEXT NOT NULL DEFAULT '[]',
    source_spans_json TEXT NOT NULL DEFAULT '[]',
    source_text TEXT,
    missing_slots_json TEXT NOT NULL DEFAULT '[]',
    contract_bridge_id TEXT,
    upstream_cancelled INTEGER NOT NULL DEFAULT 0,
    last_notified_at TEXT,
    external_refs_json TEXT NOT NULL DEFAULT '{}',
    extensions_json TEXT NOT NULL DEFAULT '{}',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_scope_state ON tasks(scope_id, state);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee_state ON tasks(assignee_id, state);

CREATE TABLE IF NOT EXISTS task_dependencies (
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    depends_on_task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, depends_on_task_id)
);
CREATE INDEX IF NOT EXISTS idx_task_deps_upstream ON task_dependencies(depends_on_task_id);

CREATE TABLE IF NOT EXISTS task_fact_refs (
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    fact_id TEXT NOT NULL REFERENCES canonical_facts(fact_id) ON DELETE CASCADE,
    ack_semantic_version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (task_id, fact_id)
);
CREATE INDEX IF NOT EXISTS idx_task_fact_refs_fact ON task_fact_refs(fact_id);

CREATE TABLE IF NOT EXISTS task_external_refs (
    system_name TEXT NOT NULL,
    external_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    PRIMARY KEY (system_name, external_id, scope_id)
);

CREATE TABLE IF NOT EXISTS task_events_audit (
    audit_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    actor_id TEXT,
    action TEXT NOT NULL,
    diff_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_audit_task ON task_events_audit(task_id, created_at);

CREATE TABLE IF NOT EXISTS global_time_blocks (
    block_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    rigidity TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blocks_user_range ON global_time_blocks(user_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_blocks_source ON global_time_blocks(source_type, source_id);

CREATE TABLE IF NOT EXISTS rebalance_transactions (
    rebalance_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    team_a_task_id TEXT NOT NULL,
    team_b_scope_id TEXT NOT NULL,
    team_b_creator_id TEXT NOT NULL,
    team_b_title TEXT NOT NULL,
    team_b_checklist_json TEXT NOT NULL DEFAULT '[]',
    team_b_start_at TEXT NOT NULL,
    team_b_duration_minutes INTEGER NOT NULL,
    proposed_new_start_at TEXT NOT NULL,
    proposed_new_end_at TEXT NOT NULL,
    slack_summary TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 1,
    last_rejection_reason TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS domain_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_uid TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    occurred_at TEXT NOT NULL,
    scope_id TEXT,
    actor_id TEXT,
    target_user_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
    webhook_id TEXT PRIMARY KEY,
    scope_id TEXT,
    url TEXT NOT NULL,
    secret_encrypted TEXT NOT NULL,
    events_json TEXT NOT NULL,
    created_by TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    delivery_id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL REFERENCES webhook_subscriptions(webhook_id) ON DELETE CASCADE,
    event_id INTEGER NOT NULL,
    event_uid TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    last_status_code INTEGER,
    last_error TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wh_deliv_due ON webhook_deliveries(status, next_retry_at);

CREATE TABLE IF NOT EXISTS federation_bridges (
    bridge_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    contract_task_id TEXT NOT NULL,
    bridge_token_hash TEXT NOT NULL,
    peer_endpoint_url TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    principal_key TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_sha256 TEXT NOT NULL,
    response_status INTEGER NOT NULL,
    response_body TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (principal_key, method, path, idempotency_key)
);

CREATE TABLE IF NOT EXISTS pending_notifications (
    notif_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    trigger_kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    scheduled_after TEXT NOT NULL,
    created_at TEXT NOT NULL,
    cancelled_at TEXT,
    dispatched_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notif_due ON pending_notifications(dispatched_at, cancelled_at, scheduled_after);

CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
    task_id UNINDEXED,
    scope_id UNINDEXED,
    title,
    checklist_text,
    deliverable,
    source_text
);
