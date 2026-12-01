-- Migration 0003: Managed official LLM configuration, per-user AI quota tiers, and reminder scan indexes.

ALTER TABLE users ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'pro', 'unlimited'));

ALTER TABLE instance_settings ADD COLUMN llm_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN llm_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN llm_planning_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN llm_negotiation_model TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN llm_api_key_encrypted TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN allow_user_byok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE instance_settings ADD COLUMN free_daily_ai_limit INTEGER NOT NULL DEFAULT 20;
ALTER TABLE instance_settings ADD COLUMN pro_daily_ai_limit INTEGER NOT NULL DEFAULT 200;

CREATE TABLE IF NOT EXISTS ai_usage_daily (
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    usage_date TEXT NOT NULL,
    call_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_tasks_due_soon_scan ON tasks(state, time_mode, due_at);
CREATE INDEX IF NOT EXISTS idx_pending_notif_task_kind ON pending_notifications(task_id, trigger_kind, created_at);
