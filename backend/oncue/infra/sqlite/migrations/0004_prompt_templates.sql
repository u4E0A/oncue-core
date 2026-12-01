CREATE TABLE IF NOT EXISTS prompt_templates (
    prompt_key TEXT NOT NULL,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    change_note TEXT NOT NULL DEFAULT '',
    updated_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (prompt_key, version)
);

CREATE INDEX IF NOT EXISTS idx_prompt_templates_active
    ON prompt_templates (prompt_key, is_active);
