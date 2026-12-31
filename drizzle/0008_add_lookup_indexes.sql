CREATE INDEX IF NOT EXISTS idx_players_session_identity ON players (session_id, identity_key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_players_direct_token ON players (direct_token);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_submissions_session ON submissions (session_id, removed);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_rounds_session_status ON rounds (session_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_guesses_round_player ON guesses (round_id, player_id);
