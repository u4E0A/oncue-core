ALTER TABLE user_preferences ADD COLUMN locale VARCHAR(16) NULL;
ALTER TABLE instance_settings ADD COLUMN default_locale VARCHAR(16) NOT NULL DEFAULT 'en';
