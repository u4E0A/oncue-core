-- Widen global_time_blocks key columns and use binary collation to match SQLite/PostgreSQL.
ALTER TABLE global_time_blocks
    MODIFY COLUMN block_id VARCHAR(300) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    MODIFY COLUMN source_id VARCHAR(300) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
