import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  dateLocal: text("date_local").notNull(),
  phase: text("phase", { enum: ["lobby", "playing", "finished"] })
    .notNull()
    .default("lobby"),
  songsPerPlayer: integer("songs_per_player").notNull().default(3),
  // Shared-device mode: only when the host turns this on can everyone
  // see and pick other people's profiles (or add new ones) on a device.
  // Off (default): one profile per device, the one created/opened there.
  sharedDevice: integer("shared_device").notNull().default(0),
  // Auto-sync: host flag; sync runs every 2 minutes only while the
  // session is also active. Activity stamps lastActivityAt; a session
  // auto-marks inactive after 3 hours without activity.
  autoSync: integer("auto_sync").notNull().default(1),
  isActive: integer("is_active").notNull().default(1),
  lastActivityAt: ts("last_activity_at"),
  spotifyEnabled: integer("spotify_enabled").notNull().default(1),
  spotifyPlaylistUri: text("spotify_playlist_uri"),
  spotifyPlaylistUrl: text("spotify_playlist_url"),
  syncStatus: text("sync_status", { enum: ["idle", "syncing", "error", "off"] })
    .notNull()
    .default("idle"),
  syncError: text("sync_error"),
  syncStartedAt: ts("sync_started_at"),
  lastSyncedAt: ts("last_synced_at"),
  syncToken: text("sync_token"),
  joinQrKey: text("join_qr_key"),
  playlistQrKey: text("playlist_qr_key"),
  createdAt: ts("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
  endedAt: ts("ended_at"),
});

export const players = sqliteTable("players", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id").notNull(),
  identityKey: text("identity_key").notNull(),
  name: text("name").notNull(),
  isAdmin: integer("is_admin").notNull().default(0),
  // Extra song slots the host granted this person beyond the session cap.
  extraSongs: integer("extra_songs").notNull().default(0),
  // Direct profile link: the host hands this code/QR to the person so
  // their device can open exactly this profile, shared mode or not.
  directToken: text("direct_token"),
  profileQrKey: text("profile_qr_key"),
  score: integer("score").notNull().default(0),
  createdAt: ts("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
}, (t) => [
  index("idx_players_session_identity").on(t.sessionId, t.identityKey),
  index("idx_players_direct_token").on(t.directToken),
]);

export const submissions = sqliteTable("submissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id").notNull(),
  playerId: integer("player_id").notNull(),
  itunesTrackId: integer("itunes_track_id").notNull(),
  title: text("title").notNull(),
  artist: text("artist").notNull(),
  album: text("album").notNull().default(""),
  artworkKey: text("artwork_key"),
  previewUrl: text("preview_url"),
  durationMs: integer("duration_ms"),
  explicit: integer("explicit").notNull().default(0),
  spotifyUri: text("spotify_uri"),
  syncState: text("sync_state", {
    enum: ["pending", "synced", "not_found", "error", "off", "remove_pending", "removed"],
  })
    .notNull()
    .default("pending"),
  syncNote: text("sync_note"),
  played: integer("played").notNull().default(0),
  removed: integer("removed").notNull().default(0),
  createdAt: ts("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
}, (t) => [index("idx_submissions_session").on(t.sessionId, t.removed)]);

export const rounds = sqliteTable("rounds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id").notNull(),
  submissionId: integer("submission_id").notNull(),
  status: text("status", { enum: ["guessing", "revealed"] })
    .notNull()
    .default("guessing"),
  createdAt: ts("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
  revealedAt: ts("revealed_at"),
}, (t) => [index("idx_rounds_session_status").on(t.sessionId, t.status)]);

export const guesses = sqliteTable("guesses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  roundId: integer("round_id").notNull(),
  playerId: integer("player_id").notNull(),
  guessedPlayerId: integer("guessed_player_id").notNull(),
  correct: integer("correct"),
  createdAt: ts("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
}, (t) => [index("idx_guesses_round_player").on(t.roundId, t.playerId)]);
