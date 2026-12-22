ALTER TABLE user_preferences ADD COLUMN locale TEXT;
ALTER TABLE instance_settings ADD COLUMN default_locale TEXT NOT NULL DEFAULT 'en';
