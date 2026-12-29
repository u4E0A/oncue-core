-- Match API and net_guard 2048-character URL limits (SQLite and PostgreSQL use TEXT).
ALTER TABLE webhook_subscriptions MODIFY COLUMN url VARCHAR(2048) NOT NULL;
ALTER TABLE federation_bridges MODIFY COLUMN peer_endpoint_url VARCHAR(2048) NULL;
