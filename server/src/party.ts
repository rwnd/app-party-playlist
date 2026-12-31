import type { Ctx } from "@hatch/space-sdk";
import { and, eq, ne } from "drizzle-orm";
import type { Identity } from "./identity";
import * as schema from "./schema";

// ---------------------------------------------------------------------------
// Shared party lookups and rules used across actions.
// ---------------------------------------------------------------------------

export type Db = ReturnType<Ctx["db"]>;
export type SessionRow = typeof schema.sessions.$inferSelect;
export type PlayerRow = typeof schema.players.$inferSelect;
export type SubmissionRow = typeof schema.submissions.$inferSelect;

/** Hard cap so a party can't be flooded with profiles. */
export const MAX_PLAYERS_PER_SESSION = 100;

export const CANT_OPEN_MSG =
  "You can't open other people's profiles on this device. Ask the host for your own profile QR/code, or to turn on shared-device mode.";

/**
 * Display names are shown to everyone in the party. Strip control and
 * formatting characters (including bidi overrides that could spoof
 * another name) and collapse whitespace.
 */
export function cleanDisplayName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function sessionByCode(db: Db, code: string): Promise<SessionRow> {
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.code, code.toUpperCase()))
    .limit(1);
  if (!row) throw new Error("No party with that code. Check the code and try again.");
  return row;
}

export async function playersOf(db: Db, sessionId: number): Promise<PlayerRow[]> {
  return db
    .select()
    .from(schema.players)
    .where(eq(schema.players.sessionId, sessionId));
}

export async function playerOf(
  db: Db,
  sessionId: number,
  identity: Identity | null,
): Promise<PlayerRow | null> {
  if (!identity) return null;
  const [row] = await db
    .select()
    .from(schema.players)
    .where(
      and(
        eq(schema.players.sessionId, sessionId),
        eq(schema.players.identityKey, identity.key),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function requirePlayer(
  db: Db,
  session: SessionRow,
  identity: Identity | null,
): Promise<PlayerRow> {
  const player = await playerOf(db, session.id, identity);
  if (!player) throw new Error("Join the party first, then try again.");
  if (identity && !identity.canWrite) throw new Error("You have view-only access.");
  return player;
}

// One identity maps to at most one profile per party: when a profile is
// claimed with an identity another profile currently holds, the other
// profile is detached (its owner can re-claim it by tapping their name
// or using their direct profile code).
export async function detachIdentity(
  db: Db,
  sessionId: number,
  identityKey: string,
  exceptPlayerId: number,
): Promise<void> {
  const holders = await db
    .select()
    .from(schema.players)
    .where(
      and(
        eq(schema.players.sessionId, sessionId),
        eq(schema.players.identityKey, identityKey),
        ne(schema.players.id, exceptPlayerId),
      ),
    );
  for (const holder of holders) {
    await db
      .update(schema.players)
      .set({ identityKey: `detached:${crypto.randomUUID()}` })
      .where(eq(schema.players.id, holder.id));
  }
}

export function allowanceOf(session: SessionRow, player: PlayerRow): number {
  return session.songsPerPlayer + player.extraSongs;
}

// ---------------------------------------------------------------------------
// Session activity: auto-sync only runs while a session is active, and a
// session auto-marks inactive after 3 hours without activity. Any real
// party activity reactivates it and restarts the clock.
// ---------------------------------------------------------------------------

export const INACTIVE_AFTER_MS = 3 * 60 * 60 * 1000;

export function lastActivityOf(session: SessionRow): Date {
  return session.lastActivityAt ?? session.createdAt;
}

export function effectiveActive(session: SessionRow): boolean {
  return (
    session.isActive === 1 &&
    Date.now() - lastActivityOf(session).getTime() < INACTIVE_AFTER_MS
  );
}

export async function touchActivity(db: Db, sessionId: number): Promise<void> {
  await db
    .update(schema.sessions)
    .set({ lastActivityAt: new Date(), isActive: 1 })
    .where(eq(schema.sessions.id, sessionId));
}

// ---------------------------------------------------------------------------
// Song removal, shared by "remove my song" and the host's remove. The
// slot frees immediately (removed songs never count). Spotify cannot
// delete playlist items through the connector, so removing the last
// live copy of a synced track queues a playlist rebuild instead.
// ---------------------------------------------------------------------------

export async function removeSubmission(
  db: Db,
  session: SessionRow,
  song: SubmissionRow,
): Promise<{ spotifyRemovalNeeded: boolean }> {
  const otherCopies = (
    await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.sessionId, session.id))
  ).filter(
    (x) => x.id !== song.id && x.removed === 0 && x.itunesTrackId === song.itunesTrackId,
  );
  const spotifyRemovalNeeded =
    song.syncState === "synced" &&
    !!session.spotifyPlaylistUri &&
    otherCopies.length === 0;
  await db
    .update(schema.submissions)
    .set({
      removed: 1,
      syncState: spotifyRemovalNeeded
        ? "remove_pending"
        : song.syncState === "pending"
          ? "off"
          : song.syncState,
    })
    .where(eq(schema.submissions.id, song.id));
  return { spotifyRemovalNeeded };
}
