ALTER TABLE sessions ADD COLUMN shared_device integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN direct_token text;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN profile_qr_key text;
--> statement-breakpoint
CREATE UNIQUE INDEX players_direct_token_unique ON players (direct_token);
