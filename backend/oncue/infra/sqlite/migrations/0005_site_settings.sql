ALTER TABLE instance_settings ADD COLUMN site_name TEXT NOT NULL DEFAULT 'OnCue';
ALTER TABLE instance_settings ADD COLUMN site_subtitle TEXT NOT NULL DEFAULT '单人 / 团队统一排期工作台';
ALTER TABLE instance_settings ADD COLUMN announcement_banner TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN footer_text TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN icp_number TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN icp_url TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN default_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai';
