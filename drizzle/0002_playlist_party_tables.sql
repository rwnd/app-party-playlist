DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  date_local TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'lobby',
  songs_per_player INTEGER NOT NULL DEFAULT 3,
  spotify_enabled INTEGER NOT NULL DEFAULT 1,
  spotify_playlist_uri TEXT,
  spotify_playlist_url TEXT,
  sync_status TEXT NOT NULL DEFAULT 'idle',
  sync_error TEXT,
  sync_started_at INTEGER,
  last_synced_at INTEGER,
  join_qr_key TEXT,
  playlist_qr_key TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
--> statement-breakpoint
CREATE TABLE players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  identity_key TEXT NOT NULL,
  name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, identity_key)
);
--> statement-breakpoint
CREATE TABLE submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  player_id INTEGER NOT NULL REFERENCES players(id),
  itunes_track_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT NOT NULL DEFAULT '',
  artwork_key TEXT,
  preview_url TEXT,
  duration_ms INTEGER,
  explicit INTEGER NOT NULL DEFAULT 0,
  spotify_uri TEXT,
  sync_state TEXT NOT NULL DEFAULT 'pending',
  sync_note TEXT,
  played INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  status TEXT NOT NULL DEFAULT 'guessing',
  created_at INTEGER NOT NULL,
  revealed_at INTEGER
);
--> statement-breakpoint
CREATE TABLE guesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES rounds(id),
  player_id INTEGER NOT NULL REFERENCES players(id),
  guessed_player_id INTEGER NOT NULL REFERENCES players(id),
  correct INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(round_id, player_id)
);
