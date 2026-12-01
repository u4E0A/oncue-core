-- OnCue Migration 0002: Instance Admin Console, Account Flags, and Optional Email Verification

ALTER TABLE users ADD COLUMN is_instance_admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

CREATE INDEX IF NOT EXISTS idx_users_disabled ON users(is_disabled);

-- Bootstrap existing instances safely: promote earliest created account when no admin exists yet
UPDATE users
SET is_instance_admin = 1
WHERE user_id = (
    SELECT user_id
    FROM users
    ORDER BY created_at ASC, user_id ASC
    LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM users WHERE is_instance_admin = 1);

CREATE TABLE IF NOT EXISTS instance_settings (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    registration_mode TEXT NOT NULL DEFAULT 'open'
        CHECK (registration_mode IN ('open', 'invite_only', 'closed')),
    email_verification_required INTEGER NOT NULL DEFAULT 0,
    smtp_host TEXT NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 587,
    smtp_username TEXT NOT NULL DEFAULT '',
    smtp_password_encrypted TEXT NOT NULL DEFAULT '',
    smtp_from TEXT NOT NULL DEFAULT '',
    smtp_use_tls INTEGER NOT NULL DEFAULT 1,
    public_base_url TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO instance_settings (singleton_id, updated_at)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%f+00:00', 'now'));

CREATE TABLE IF NOT EXISTS admin_sessions (
    admin_session_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(user_id);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    token_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verification_tokens(user_id);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    log_id TEXT PRIMARY KEY,
    actor_user_id TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    summary TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);
