-- Task card binary attachment metadata (backed by Local or S3/MinIO BlobStorage)

CREATE TABLE IF NOT EXISTS task_attachments (
    attachment_id VARCHAR(128) NOT NULL PRIMARY KEY,
    task_id VARCHAR(128) NOT NULL,
    scope_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    uploader_id VARCHAR(128) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(191) NOT NULL,
    size_bytes BIGINT NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    storage_backend VARCHAR(32) NOT NULL,
    object_key VARCHAR(512) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT fk_task_att_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE,
    CONSTRAINT fk_task_att_scope FOREIGN KEY (scope_id) REFERENCES scopes(scope_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_task_attachments_task_created
    ON task_attachments (task_id, created_at ASC);
