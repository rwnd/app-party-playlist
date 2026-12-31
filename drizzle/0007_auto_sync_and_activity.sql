ALTER TABLE sessions ADD COLUMN auto_sync integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN is_active integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN last_activity_at integer;
