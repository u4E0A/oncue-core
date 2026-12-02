ALTER TABLE scopes ADD COLUMN governance_mode TEXT NOT NULL DEFAULT 'FLAT'
    CHECK (governance_mode IN ('FLAT', 'HIERARCHICAL'));
ALTER TABLE scopes ADD COLUMN allow_subordinate_direct_decline INTEGER NOT NULL DEFAULT 1;
ALTER TABLE scopes ADD COLUMN allow_member_assign_others INTEGER NOT NULL DEFAULT 1;
ALTER TABLE scopes ADD COLUMN allow_subordinate_cancel_superior_task INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS task_negotiations (
    negotiation_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE CASCADE,
    initiator_id TEXT NOT NULL REFERENCES users(user_id),
    recipient_id TEXT NOT NULL REFERENCES users(user_id),
    kind TEXT NOT NULL DEFAULT 'counter_proposal'
        CHECK (kind IN ('counter_proposal', 'direct_decline')),
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'ACCEPTED', 'COUNTERED', 'REJECTED', 'WITHDRAWN')),
    stance TEXT NOT NULL DEFAULT 'PROPOSE_CHANGES'
        CHECK (stance IN ('COUNTER_TERMS', 'PROPOSE_CHANGES', 'REQUEST_REASSIGN', 'SUGGEST_CANCEL', 'DIRECT_DECLINE')),
    raw_message TEXT NOT NULL DEFAULT '',
    summary_for_recipient TEXT NOT NULL DEFAULT '',
    proposed_changes_json TEXT NOT NULL DEFAULT '{}',
    impact_summary_json TEXT NOT NULL DEFAULT '{}',
    parse_source TEXT NOT NULL DEFAULT 'manual'
        CHECK (parse_source IN ('llm', 'manual', 'direct_action')),
    leader_decision TEXT
        CHECK (leader_decision IS NULL OR leader_decision IN ('accept', 'counter', 'reject', 'reassign', 'release_unassigned', 'cancel_task')),
    leader_reply TEXT NOT NULL DEFAULT '',
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_negotiations_task_created
    ON task_negotiations (task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_negotiations_recipient_status
    ON task_negotiations (recipient_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_negotiations_initiator_status
    ON task_negotiations (initiator_id, status, updated_at DESC);
