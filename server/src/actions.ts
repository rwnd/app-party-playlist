import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  identifyFromLyrics,
  itunesLookup,
  itunesSearch,
  ownArtwork,
  type FoundTrack,
} from "./catalog";
import { DIRECT_TOKEN_LENGTH, formatDirectCode, newPartyCode } from "./codes";
import {
  GUEST_TOKEN_PATTERN,
  identityOf,
  isOwnerViewer,
  requireOwner,
  requireSyncAccess,
} from "./identity";
import {
  CANT_OPEN_MSG,
  MAX_PLAYERS_PER_SESSION,
  allowanceOf,
  cleanDisplayName,
  detachIdentity,
  effectiveActive,
  lastActivityOf,
  playerOf,
  playersOf,
  removeSubmission,
  requirePlayer,
  sessionByCode,
  touchActivity,
  type SessionRow,
} from "./party";
import { blobUrl, ensureProfileLink, makeQr } from "./qr";
import * as schema from "./schema";
import {
  canonicalPlaylistUrl,
  isSpotifyTrackUri,
  playlistIdFromUri,
  playlistIdFromUrl,
  playlistName,
  queueSync,
} from "./spotify-sync";

// ---------------------------------------------------------------------------
// Playlist Party actions.
//
// Authorization model (see identity.ts for the full rules):
// - Host actions require the verified owner viewer. Guest tokens,
//   view-only collaborators, and viewer-less spawned tasks never pass.
// - Player actions require a profile in the party, bound to the
//   caller's verified identity or device guest token.
// - Spotify sync callbacks require the owner or the per-session sync
//   token, and everything they report is validated before storage.
// - Submitter identity is never returned for unrevealed songs; direct
//   profile codes/QRs and sync details are host-only fields.
// ---------------------------------------------------------------------------

const songShape = z.object({
  submissionId: z.number(),
  title: z.string(),
  artist: z.string(),
  album: z.string(),
  artworkUrl: z.string().nullable(),
  previewUrl: z.string().nullable(),
  durationMs: z.number().nullable(),
  explicit: z.boolean(),
});

// Device profile tokens are client-generated UUIDs; the schema rejects
// anything short or oddly shaped before it reaches identity checks.
const guestTokenField = z.string().regex(new RegExp(GUEST_TOKEN_PATTERN)).optional();
const codeField = z.string().trim().min(4).max(10);
const nameField = z.string().trim().min(1).max(40);

export const Actions = {
  getHome: defineAction({
    description:
      "Lists the viewer's playlist party sessions, whether they can host, and the currently active party to land in directly.",
    request: z.object({ guestToken: guestTokenField }),
    response: z.object({
      isOwner: z.boolean(),
      activeCode: z.string().nullable(),
      sessions: z.array(
        z.object({
          code: z.string(),
          phase: z.enum(["lobby", "playing", "finished"]),
          dateLocal: z.string(),
          isAdmin: z.boolean(),
          myName: z.string(),
          playerCount: z.number(),
          songCount: z.number(),
          spotifyPlaylistUrl: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const identity = identityOf(ctx, args.guestToken);
      const db = ctx.db<typeof schema>();
      // Direct entry: opening the space lands in the newest party that
      // is still collecting or guessing — no code to enter. Access to
      // the shared space is the gate; picking a profile is honor code.
      const [active] = await db
        .select()
        .from(schema.sessions)
        .where(inArray(schema.sessions.phase, ["lobby", "playing"]))
        .orderBy(desc(schema.sessions.id))
        .limit(1);
      const activeCode = active?.code ?? null;
      if (!identity) return { isOwner: false, activeCode, sessions: [] };
      const mine = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.identityKey, identity.key))
        .orderBy(desc(schema.players.id));
      if (mine.length === 0) return { isOwner: identity.isOwner, activeCode, sessions: [] };
      const sessionIds = mine.map((p) => p.sessionId);
      const sessionRows = await db
        .select()
        .from(schema.sessions)
        .where(inArray(schema.sessions.id, sessionIds))
        .orderBy(desc(schema.sessions.id));
      const allPlayers = await db
        .select()
        .from(schema.players)
        .where(inArray(schema.players.sessionId, sessionIds));
      const allSongs = await db
        .select()
        .from(schema.submissions)
        .where(inArray(schema.submissions.sessionId, sessionIds));
      return {
        isOwner: identity.isOwner,
        activeCode,
        sessions: sessionRows.map((s) => {
          const me = mine.find((p) => p.sessionId === s.id);
          return {
            code: s.code,
            phase: s.phase,
            dateLocal: s.dateLocal,
            isAdmin: (me?.isAdmin ?? 0) === 1,
            myName: me?.name ?? "",
            playerCount: allPlayers.filter((p) => p.sessionId === s.id).length,
            songCount: allSongs.filter((x) => x.sessionId === s.id && x.removed === 0).length,
            spotifyPlaylistUrl: s.spotifyPlaylistUrl,
          };
        }),
      };
    },
  }),

  createSession: defineAction({
    description:
      "Host creates a new playlist party session with a join code, join QR, and a Spotify playlist that submissions sync into.",
    request: z.object({
      name: nameField,
      songsPerPlayer: z.number().int().min(1).max(20).default(3),
      spotifyEnabled: z.boolean().default(true),
      dateLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    response: z.object({ code: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const name = cleanDisplayName(args.name);
      if (!name) throw new Error("Put your name first — that's who people will guess.");
      const db = ctx.db<typeof schema>();
      let code = newPartyCode();
      for (let i = 0; i < 8; i++) {
        const [clash] = await db
          .select()
          .from(schema.sessions)
          .where(eq(schema.sessions.code, code))
          .limit(1);
        if (!clash) break;
        if (i === 7) throw new Error("Couldn't create the party. Try again.");
        code = newPartyCode();
      }
      const [session] = await db
        .insert(schema.sessions)
        .values({
          code,
          dateLocal: args.dateLocal,
          songsPerPlayer: args.songsPerPlayer,
          spotifyEnabled: args.spotifyEnabled ? 1 : 0,
          syncToken: crypto.randomUUID(),
          syncStatus: args.spotifyEnabled ? "syncing" : "off",
          lastActivityAt: new Date(),
        })
        .returning();
      if (!session) throw new Error("Couldn't create the party. Try again.");
      await db.insert(schema.players).values({
        sessionId: session.id,
        identityKey: "owner",
        name,
        isAdmin: 1,
      });
      const joinQrKey = await makeQr(
        ctx,
        `qr/join-${code}-v3.png`,
        `Playlist Party\nOpen the Playlist Party space in Muse — you land straight in party ${code}, no code to enter. Create your profile — or open it with the profile code your host gave you — and add your songs.`,
      );
      if (joinQrKey) {
        await db
          .update(schema.sessions)
          .set({ joinQrKey })
          .where(eq(schema.sessions.id, session.id));
      }
      if (args.spotifyEnabled) {
        await queueSync(ctx, { ...session, joinQrKey }).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return { code };
    },
  }),

  joinSession: defineAction({
    description:
      "Adds a new person to a playlist party session, or claims the existing profile with that name (honor code).",
    request: z.object({
      code: codeField,
      name: nameField,
      guestToken: guestTokenField,
    }),
    response: z.object({
      code: z.string(),
      playerId: z.number(),
      isAdmin: z.boolean(),
      created: z.boolean(),
    }),
    async handler(ctx, args) {
      const identity = identityOf(ctx, args.guestToken);
      if (!identity) throw new Error("Couldn't identify you. Reopen the party and try again.");
      if (!identity.canWrite) throw new Error("You have view-only access to this space.");
      const name = cleanDisplayName(args.name);
      if (!name) throw new Error("Put your name first — that's who people will guess.");
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const shared = session.sharedDevice === 1;
      const playerRows = await playersOf(db, session.id);
      const nameMatch = playerRows.find(
        (x) => x.name.toLowerCase() === name.toLowerCase(),
      );
      if (nameMatch?.isAdmin === 1) {
        if (identity.isOwner) {
          return { code: session.code, playerId: nameMatch.id, isAdmin: true, created: false };
        }
        throw new Error("That's the host's name. Use your own name instead.");
      }
      if (nameMatch) {
        // Same name = same person. Outside shared-device mode that
        // profile only opens on the device that created it, or with
        // its direct profile QR/code from the host.
        if (identity.key === nameMatch.identityKey) {
          return { code: session.code, playerId: nameMatch.id, isAdmin: false, created: false };
        }
        if (!shared) throw new Error(CANT_OPEN_MSG);
        if (!args.guestToken) {
          throw new Error("Tap your name in the list to pick up your profile.");
        }
        if (identity.isOwner) {
          throw new Error("Tap that name in the list to play as them on this device.");
        }
        await detachIdentity(db, session.id, identity.key, nameMatch.id);
        await db
          .update(schema.players)
          .set({ identityKey: identity.key })
          .where(eq(schema.players.id, nameMatch.id));
        ctx.invalidateQueries();
        return { code: session.code, playerId: nameMatch.id, isAdmin: false, created: false };
      }
      const existing = await playerOf(db, session.id, identity);
      if (existing) {
        if (existing.name === name) {
          return {
            code: session.code,
            playerId: existing.id,
            isAdmin: existing.isAdmin === 1,
            created: false,
          };
        }
        if (!shared && !identity.isOwner) {
          throw new Error(
            `This device already has a profile (${existing.name}). One profile per device unless the host turns on shared-device mode.`,
          );
        }
        // Shared device: this identity was another profile; free it
        // for the new person.
        await db
          .update(schema.players)
          .set({ identityKey: `detached:${crypto.randomUUID()}` })
          .where(eq(schema.players.id, existing.id));
      }
      if (session.phase === "finished") {
        throw new Error("This party has finished. Ask the host to reopen it or start a new one.");
      }
      if (playerRows.length >= MAX_PLAYERS_PER_SESSION) {
        throw new Error("This party is full.");
      }
      const [player] = await db
        .insert(schema.players)
        .values({ sessionId: session.id, identityKey: identity.key, name })
        .returning();
      if (!player) throw new Error("Couldn't join. Try again.");
      await ensureProfileLink(ctx, session, player);
      ctx.invalidateQueries();
      return { code: session.code, playerId: player.id, isAdmin: false, created: true };
    },
  }),

  claimProfile: defineAction({
    description:
      "Claims an existing party profile by tapping its name (honor code); the host profile needs the verified owner.",
    request: z.object({
      code: codeField,
      playerId: z.number().int().positive(),
      guestToken: guestTokenField,
    }),
    response: z.object({
      code: z.string(),
      playerId: z.number(),
      name: z.string(),
      isAdmin: z.boolean(),
    }),
    async handler(ctx, args) {
      const identity = identityOf(ctx, args.guestToken);
      if (!identity) throw new Error("Couldn't identify you. Reopen the party and try again.");
      if (!identity.canWrite) throw new Error("You have view-only access to this space.");
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const [player] = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.id, args.playerId))
        .limit(1);
      if (!player || player.sessionId !== session.id) {
        throw new Error("That person isn't in this party.");
      }
      if (player.isAdmin === 1) {
        if (!identity.isOwner) throw new Error("Only the host can play as the host.");
        return { code: session.code, playerId: player.id, name: player.name, isAdmin: true };
      }
      // Profile-opening logic: a direct profile QR/code always opens
      // (openProfileWithCode); a profile created on this device opens
      // (identity already matches); picking someone else's profile
      // from the list only works in shared-device mode. The host
      // opens any profile with its direct link instead.
      const createdOnDevice = identity.key === player.identityKey;
      if (session.sharedDevice !== 1 && !createdOnDevice && !identity.isOwner) {
        throw new Error(CANT_OPEN_MSG);
      }
      if (!args.guestToken) {
        throw new Error("Tap your name again to pick up your profile on this device.");
      }
      await detachIdentity(db, session.id, identity.key, player.id);
      await db
        .update(schema.players)
        .set({ identityKey: identity.key })
        .where(eq(schema.players.id, player.id));
      ctx.invalidateQueries();
      return { code: session.code, playerId: player.id, name: player.name, isAdmin: false };
    },
  }),

  openProfileWithCode: defineAction({
    description:
      "Opens the profile whose direct QR/code the host handed out, binding it to this device; works whether or not shared-device mode is on.",
    request: z.object({
      code: codeField,
      profileCode: z.string().trim().min(4).max(400),
      guestToken: z.string().regex(new RegExp(GUEST_TOKEN_PATTERN)),
    }),
    response: z.object({
      code: z.string(),
      playerId: z.number(),
      name: z.string(),
      isAdmin: z.boolean(),
    }),
    async handler(ctx, args) {
      const identity = identityOf(ctx, args.guestToken);
      if (!identity) throw new Error("Couldn't identify you. Reopen the party and try again.");
      if (!identity.canWrite) throw new Error("You have view-only access to this space.");
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      // Accept the typed profile code or the whole pasted QR text.
      const normalized = args.profileCode.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const playerRows = await playersOf(db, session.id);
      const player = playerRows.find(
        (p) => p.directToken && normalized.includes(p.directToken),
      );
      if (!player || player.isAdmin === 1) {
        throw new Error(
          "That profile code doesn't match anyone in this party. Check it with the host and try again.",
        );
      }
      await detachIdentity(db, session.id, identity.key, player.id);
      await db
        .update(schema.players)
        .set({ identityKey: identity.key })
        .where(eq(schema.players.id, player.id));
      ctx.invalidateQueries();
      return { code: session.code, playerId: player.id, name: player.name, isAdmin: false };
    },
  }),

  setSharedDevice: defineAction({
    description:
      "Host turns shared-device mode on or off: on lets everyone see and pick profiles or add new ones on a device; off locks each device to the profile created or opened there.",
    request: z.object({
      code: codeField,
      sharedDevice: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true), sharedDevice: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; sharedDevice: boolean }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      await db
        .update(schema.sessions)
        .set({ sharedDevice: args.sharedDevice ? 1 : 0 })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true, sharedDevice: args.sharedDevice };
    },
  }),

  ensureProfileLinks: defineAction({
    description:
      "Host backfills direct profile QR/codes for everyone in the party and upgrades short legacy codes.",
    request: z.object({ code: codeField }),
    response: z.object({ ok: z.literal(true), changed: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; changed: boolean }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      const playerRows = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.sessionId, session.id));
      let changed = false;
      for (const player of playerRows) {
        if (player.isAdmin === 1) continue;
        if (
          !player.directToken ||
          player.directToken.length < DIRECT_TOKEN_LENGTH ||
          !player.profileQrKey
        ) {
          await ensureProfileLink(ctx, session, player);
          changed = true;
        }
      }
      if (changed) ctx.invalidateQueries();
      return { ok: true, changed };
    },
  }),

  setAutoSync: defineAction({
    description:
      "Host turns 2-minute Spotify auto-sync on or off for this session (it only runs while the session is active).",
    request: z.object({
      code: codeField,
      autoSync: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true), autoSync: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; autoSync: boolean }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await db
        .update(schema.sessions)
        .set({ autoSync: args.autoSync ? 1 : 0 })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true, autoSync: args.autoSync };
    },
  }),

  setSessionActive: defineAction({
    description:
      "Host marks the session active or inactive; active sessions auto-mark inactive after 3 hours without activity, and auto-sync only runs while active.",
    request: z.object({
      code: codeField,
      isActive: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true), isActive: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; isActive: boolean }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await db
        .update(schema.sessions)
        .set({
          isActive: args.isActive ? 1 : 0,
          ...(args.isActive ? { lastActivityAt: new Date() } : {}),
        })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true, isActive: args.isActive };
    },
  }),

  autoSyncTick: defineAction({
    description:
      "Scheduled every 2 minutes: syncs Spotify for sessions whose auto-sync flag is on and that are still active; sessions idle for 3 hours are marked inactive and skipped.",
    request: z.object({}),
    response: z.object({
      ok: z.literal(true),
      synced: z.array(z.string()),
      markedInactive: z.array(z.string()),
    }),
    async handler(ctx): Promise<{ ok: true; synced: string[]; markedInactive: string[] }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.sessions)
        .where(inArray(schema.sessions.phase, ["lobby", "playing"]));
      const synced: string[] = [];
      const markedInactive: string[] = [];
      for (const session of rows) {
        if (session.isActive === 1 && !effectiveActive(session)) {
          await db
            .update(schema.sessions)
            .set({ isActive: 0 })
            .where(eq(schema.sessions.id, session.id));
          markedInactive.push(session.code);
          continue;
        }
        if (!effectiveActive(session)) continue;
        if (session.autoSync !== 1 || !session.spotifyEnabled) continue;
        const pending = (
          await db
            .select()
            .from(schema.submissions)
            .where(eq(schema.submissions.sessionId, session.id))
        ).filter(
          (x) =>
            (x.syncState === "pending" && x.removed === 0) ||
            x.syncState === "remove_pending",
        );
        if (pending.length === 0 && session.spotifyPlaylistUri) continue;
        await queueSync(ctx, session).catch(() => undefined);
        synced.push(session.code);
      }
      if (synced.length > 0 || markedInactive.length > 0) ctx.invalidateQueries();
      return { ok: true, synced, markedInactive };
    },
  }),

  refreshJoinQr: defineAction({
    description: "Host regenerates the join QR so it points people straight into the active party.",
    request: z.object({ code: codeField }),
    response: z.object({ ok: z.literal(true), changed: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; changed: boolean }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      const key = `qr/join-${session.code}-v3.png`;
      if (session.joinQrKey === key) return { ok: true, changed: false };
      const made = await makeQr(
        ctx,
        key,
        `Playlist Party\nOpen the Playlist Party space in Muse — you land straight in party ${session.code}, no code to enter. Create your profile — or open it with the profile code your host gave you — and add your songs.`,
      );
      if (!made) return { ok: true, changed: false };
      await db
        .update(schema.sessions)
        .set({ joinQrKey: key })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true, changed: true };
    },
  }),

  getSession: defineAction({
    description:
      "Full party state for one session: players, scoreboard, current guessing round, past reveals, and host controls data. Submitters stay secret until reveal.",
    request: z.object({ code: codeField, guestToken: guestTokenField }),
    response: z.object({
      code: z.string(),
      phase: z.enum(["lobby", "playing", "finished"]),
      dateLocal: z.string(),
      songsPerPlayer: z.number(),
      sharedDevice: z.boolean(),
      autoSync: z.boolean(),
      isActive: z.boolean(),
      lastActivityAt: z.number(),
      spotifyEnabled: z.boolean(),
      spotifyPlaylistUrl: z.string().nullable(),
      syncStatus: z.enum(["idle", "syncing", "error", "off"]),
      syncError: z.string().nullable(),
      syncPendingCount: z.number(),
      syncNotFound: z.array(z.string()),
      joinQrUrl: z.string().nullable(),
      playlistQrUrl: z.string().nullable(),
      viewerIsOwner: z.boolean(),
      me: z
        .object({
          playerId: z.number(),
          name: z.string(),
          isAdmin: z.boolean(),
          score: z.number(),
          songsSubmitted: z.number(),
          songAllowance: z.number(),
          extraSongs: z.number(),
        })
        .nullable(),
      players: z.array(
        z.object({
          playerId: z.number(),
          name: z.string(),
          isAdmin: z.boolean(),
          score: z.number(),
          songCount: z.number(),
          songAllowance: z.number(),
          extraSongs: z.number(),
          // Direct profile link — only ever filled in for the host.
          directCode: z.string().nullable(),
          profileQrUrl: z.string().nullable(),
        }),
      ),
      totalSongs: z.number(),
      playerCount: z.number(),
      winner: z.object({ name: z.string(), score: z.number() }).nullable(),
      unplayedCount: z.number(),
      mySongs: z.array(songShape.extend({ played: z.boolean(), syncState: z.string() })),
      adminSongs: z.array(
        songShape.extend({
          syncState: z.string(),
          ownerName: z.string(),
          alsoPickedBy: z.array(z.string()),
          played: z.boolean(),
          removed: z.boolean(),
        }),
      ),
      currentRound: z
        .object({
          roundId: z.number(),
          status: z.enum(["guessing", "revealed"]),
          song: songShape,
          guessCount: z.number(),
          // Names to guess from, only while a round is guessing.
          guessOptions: z.array(
            z.object({ playerId: z.number(), name: z.string() }),
          ),
          myGuessPlayerId: z.number().nullable(),
          canGuess: z.boolean(),
          mySongPlaying: z.boolean(),
          reveal: z
            .object({
              ownerPlayerId: z.number(),
              ownerName: z.string(),
              correctGuesserNames: z.array(z.string()),
              ownerFooledEveryone: z.boolean(),
            })
            .nullable(),
        })
        .nullable(),
      pastRounds: z.array(
        z.object({
          song: songShape,
          ownerName: z.string(),
          correctGuesserNames: z.array(z.string()),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      if (session.isActive === 1 && !effectiveActive(session)) {
        await db
          .update(schema.sessions)
          .set({ isActive: 0 })
          .where(eq(schema.sessions.id, session.id));
        session.isActive = 0;
      }
      const identity = identityOf(ctx, args.guestToken);
      const me = await playerOf(db, session.id, identity);
      const playerRows = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.sessionId, session.id))
        .orderBy(asc(schema.players.id));
      const allSongRows = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.sessionId, session.id))
        .orderBy(asc(schema.submissions.id));
      const songRows = allSongRows.filter((x) => x.removed === 0);
      const roundRows = await db
        .select()
        .from(schema.rounds)
        .where(eq(schema.rounds.sessionId, session.id))
        .orderBy(desc(schema.rounds.id));
      const nameOf = (playerId: number) =>
        playerRows.find((p) => p.id === playerId)?.name ?? "Someone";

      const artworkUrls = new Map<number, string | null>();
      await Promise.all(
        allSongRows.map(async (s) => {
          artworkUrls.set(s.id, await blobUrl(ctx, s.artworkKey));
        }),
      );
      const toSong = (s: (typeof songRows)[number]) => ({
        submissionId: s.id,
        title: s.title,
        artist: s.artist,
        album: s.album,
        artworkUrl: artworkUrls.get(s.id) ?? null,
        previewUrl: s.previewUrl,
        durationMs: s.durationMs,
        explicit: s.explicit === 1,
      });

      const latest = roundRows[0];
      let currentRound = null;
      if (latest) {
        const song = songRows.find((s) => s.id === latest.submissionId);
        const roundGuesses = await db
          .select()
          .from(schema.guesses)
          .where(eq(schema.guesses.roundId, latest.id));
        if (song) {
          const correctNames = roundGuesses
            .filter((g) => g.correct === 1)
            .map((g) => nameOf(g.playerId));
          currentRound = {
            roundId: latest.id,
            status: latest.status,
            song: toSong(song),
            guessCount: roundGuesses.length,
            guessOptions:
              latest.status === "guessing"
                ? playerRows.map((p) => ({ playerId: p.id, name: p.name }))
                : [],
            myGuessPlayerId:
              roundGuesses.find((g) => g.playerId === me?.id)?.guessedPlayerId ?? null,
            canGuess:
              latest.status === "guessing" && !!me && me.id !== song.playerId,
            mySongPlaying: !!me && me.id === song.playerId,
            reveal:
              latest.status === "revealed"
                ? {
                    ownerPlayerId: song.playerId,
                    ownerName: nameOf(song.playerId),
                    correctGuesserNames: correctNames,
                    ownerFooledEveryone:
                      correctNames.length === 0 && roundGuesses.length >= 2,
                  }
                : null,
          };
        }
      }

      const past = roundRows.filter((r) => r.status === "revealed" && r.id !== latest?.id);
      const pastRounds = [];
      for (const r of past) {
        const song = songRows.find((s) => s.id === r.submissionId);
        if (!song) continue;
        const gs = await db
          .select()
          .from(schema.guesses)
          .where(eq(schema.guesses.roundId, r.id));
        pastRounds.push({
          song: toSong(song),
          ownerName: nameOf(song.playerId),
          correctGuesserNames: gs
            .filter((g) => g.correct === 1)
            .map((g) => nameOf(g.playerId)),
        });
      }

      const isAdmin = me?.isAdmin === 1;
      const profileQrUrls = new Map<number, string | null>();
      if (isAdmin) {
        await Promise.all(
          playerRows.map(async (p) => {
            profileQrUrls.set(p.id, await blobUrl(ctx, p.profileQrKey));
          }),
        );
      }
      return {
        code: session.code,
        phase: session.phase,
        dateLocal: session.dateLocal,
        songsPerPlayer: session.songsPerPlayer,
        sharedDevice: session.sharedDevice === 1,
        autoSync: session.autoSync === 1,
        isActive: effectiveActive(session),
        lastActivityAt: lastActivityOf(session).getTime(),
        spotifyEnabled: session.spotifyEnabled === 1,
        // The playlist link reveals the full song list, so it goes to
        // party members and the owner while playing, and to everyone
        // once the party has finished.
        spotifyPlaylistUrl:
          me || isOwnerViewer(ctx) || session.phase === "finished"
            ? session.spotifyPlaylistUrl
            : null,
        // Sync details (including titles not found on Spotify, which
        // would spoil secret picks) are host-only.
        syncStatus: isAdmin ? session.syncStatus : "idle",
        syncError: isAdmin ? session.syncError : null,
        syncPendingCount: isAdmin
          ? songRows.filter((s) => s.syncState === "pending").length
          : 0,
        syncNotFound: isAdmin
          ? songRows
              .filter((s) => s.syncState === "not_found")
              .map((s) => `${s.title} — ${s.artist}`)
          : [],
        joinQrUrl: isAdmin ? await blobUrl(ctx, session.joinQrKey) : null,
        playlistQrUrl: isAdmin ? await blobUrl(ctx, session.playlistQrKey) : null,
        viewerIsOwner: isOwnerViewer(ctx),
        me: me
          ? {
              playerId: me.id,
              name: me.name,
              isAdmin,
              score: me.score,
              songsSubmitted: songRows.filter((s) => s.playerId === me.id).length,
              songAllowance: allowanceOf(session, me),
              extraSongs: me.extraSongs,
            }
          : null,
        // Outside shared-device mode, other people's profiles are not
        // returned at all (host and shared mode see everyone).
        players: (session.sharedDevice === 1 || isAdmin
          ? playerRows
          : playerRows.filter((p) => p.id === me?.id)
        )
          .map((p) => ({
            playerId: p.id,
            name: p.name,
            isAdmin: p.isAdmin === 1,
            score: p.score,
            songCount: songRows.filter((s) => s.playerId === p.id).length,
            songAllowance: allowanceOf(session, p),
            extraSongs: p.extraSongs,
            directCode:
              isAdmin && p.directToken ? formatDirectCode(p.directToken) : null,
            profileQrUrl: isAdmin ? (profileQrUrls.get(p.id) ?? null) : null,
          }))
          .sort((a, b) => b.score - a.score || a.playerId - b.playerId),
        totalSongs: songRows.length,
        playerCount: playerRows.length,
        winner:
          session.phase === "finished" && playerRows.length > 0
            ? (() => {
                const top = [...playerRows].sort(
                  (a, b) => b.score - a.score || a.id - b.id,
                )[0];
                return top ? { name: top.name, score: top.score } : null;
              })()
            : null,
        unplayedCount: songRows.filter((s) => s.played === 0).length,
        mySongs: me
          ? songRows
              .filter((s) => s.playerId === me.id)
              .map((s) => ({ ...toSong(s), played: s.played === 1, syncState: s.syncState }))
          : [],
        adminSongs: isAdmin
          ? allSongRows
              .filter((s) => s.removed === 0 || s.syncState === "remove_pending")
              .map((s) => ({
                ...toSong(s),
                syncState: s.syncState,
                ownerName: nameOf(s.playerId),
                alsoPickedBy: songRows
                  .filter((x) => x.id !== s.id && x.itunesTrackId === s.itunesTrackId)
                  .map((x) => nameOf(x.playerId)),
                played: s.played === 1,
                removed: s.removed === 1,
              }))
          : [],
        currentRound,
        pastRounds,
      };
    },
  }),

  searchSongs: defineAction({
    description:
      "Searches the music catalog by song, artist, album or lyrics so the player can confirm the exact track before adding it.",
    request: z.object({
      code: codeField,
      guestToken: guestTokenField,
      query: z.string().trim().min(2).max(200),
      mode: z.enum(["catalog", "lyrics"]).default("catalog"),
    }),
    response: z.object({
      results: z.array(
        z.object({
          trackId: z.number(),
          title: z.string(),
          artist: z.string(),
          album: z.string(),
          artworkUrl: z.string().nullable(),
          previewUrl: z.string().nullable(),
          durationMs: z.number().nullable(),
          explicit: z.boolean(),
        }),
      ),
      viaLyrics: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await requirePlayer(db, session, identityOf(ctx, args.guestToken));
      let found: FoundTrack[] = [];
      let viaLyrics = false;
      if (args.mode === "lyrics") {
        found = await identifyFromLyrics(ctx, args.query);
        viaLyrics = found.length > 0;
        if (found.length === 0) found = await itunesSearch(args.query, 10);
      } else {
        found = await itunesSearch(args.query, 12);
        if (found.length === 0) {
          found = await identifyFromLyrics(ctx, args.query).catch(() => []);
          viaLyrics = found.length > 0;
        }
      }
      const seen = new Set<number>();
      const unique = found.filter((t) => {
        if (seen.has(t.trackId)) return false;
        seen.add(t.trackId);
        return true;
      });
      const results = await Promise.all(
        unique.slice(0, 10).map(async (t) => ({
          trackId: t.trackId,
          title: t.title,
          artist: t.artist,
          album: t.album,
          artworkUrl: await ownArtwork(ctx, t),
          previewUrl: t.previewUrl,
          durationMs: t.durationMs,
          explicit: t.explicit,
        })),
      );
      return { results, viaLyrics };
    },
  }),

  submitSong: defineAction({
    description:
      "Adds a confirmed song to the party secretly and queues it for the Spotify playlist.",
    // Only the catalog track ID comes from the caller; title, artist,
    // artwork and preview are re-fetched from the catalog server-side.
    request: z.object({
      code: codeField,
      guestToken: guestTokenField,
      trackId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true), songsSubmitted: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; songsSubmitted: number }> {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const me = await requirePlayer(db, session, identityOf(ctx, args.guestToken));
      if (session.phase === "finished") throw new Error("This party has finished.");
      const songs = (
        await db
          .select()
          .from(schema.submissions)
          .where(eq(schema.submissions.sessionId, session.id))
      ).filter((x) => x.removed === 0);
      // Duplicate picks are allowed in the game: every submission is
      // recorded (host sees everyone who chose it), but only ONE copy
      // ever goes to the Spotify playlist.
      const duplicateOf = songs.find((s) => s.itunesTrackId === args.trackId);
      const mine = songs.filter((s) => s.playerId === me.id).length;
      const allowance = allowanceOf(session, me);
      if (mine >= allowance) {
        throw new Error(
          `You've added your ${allowance} song${allowance === 1 ? "" : "s"}. Remove one to swap, or ask the host to allow you more.`,
        );
      }
      // Re-fetch the track from the catalog so stored metadata and the
      // preview URL always come from Apple, never from the caller.
      const verified = await itunesLookup(args.trackId);
      if (!verified) {
        throw new Error("Couldn't verify that song in the catalog. Search again.");
      }
      const artworkKey = `art/${args.trackId}.jpg`;
      const hasArt = await ctx.blobs.head(artworkKey).catch(() => null);
      if (!hasArt) await ownArtwork(ctx, verified);
      const artReady = hasArt ?? (await ctx.blobs.head(artworkKey).catch(() => null));
      await db.insert(schema.submissions).values({
        sessionId: session.id,
        playerId: me.id,
        itunesTrackId: verified.trackId,
        title: verified.title,
        artist: verified.artist,
        album: verified.album,
        artworkKey: artReady ? artworkKey : null,
        previewUrl: verified.previewUrl,
        durationMs: verified.durationMs,
        explicit: verified.explicit ? 1 : 0,
        syncState:
          duplicateOf?.syncState === "synced" && duplicateOf.spotifyUri
            ? "synced"
            : session.spotifyEnabled
              ? "pending"
              : "off",
        spotifyUri:
          duplicateOf?.syncState === "synced" ? duplicateOf.spotifyUri : null,
      });
      if (
        session.spotifyEnabled &&
        !(duplicateOf?.syncState === "synced" && duplicateOf.spotifyUri)
      ) {
        await queueSync(ctx, session).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return { ok: true, songsSubmitted: mine + 1 };
    },
  }),

  removeMySong: defineAction({
    description:
      "Removes one of the player's own unplayed songs, freeing their slot and taking it out of the Spotify playlist.",
    request: z.object({
      code: codeField,
      guestToken: guestTokenField,
      submissionId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true), spotifyRemovalNeeded: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; spotifyRemovalNeeded: boolean }> {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const me = await requirePlayer(db, session, identityOf(ctx, args.guestToken));
      const [song] = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, args.submissionId))
        .limit(1);
      if (
        !song ||
        song.sessionId !== session.id ||
        song.playerId !== me.id ||
        song.removed === 1
      ) {
        throw new Error("That song isn't yours to remove.");
      }
      if (song.played) throw new Error("That song already played.");
      const [active] = await db
        .select()
        .from(schema.rounds)
        .where(
          and(
            eq(schema.rounds.submissionId, song.id),
            eq(schema.rounds.status, "guessing"),
          ),
        )
        .limit(1);
      if (active) throw new Error("That song is playing right now.");
      const { spotifyRemovalNeeded } = await removeSubmission(db, session, song);
      if (spotifyRemovalNeeded) {
        await queueSync(ctx, session).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return { ok: true, spotifyRemovalNeeded };
    },
  }),

  setPhase: defineAction({
    description: "Host moves the party between collecting songs, playing/guessing, and finished.",
    request: z.object({
      code: codeField,
      phase: z.enum(["lobby", "playing", "finished"]),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      if (args.phase === "finished") {
        const [active] = await db
          .select()
          .from(schema.rounds)
          .where(
            and(
              eq(schema.rounds.sessionId, session.id),
              eq(schema.rounds.status, "guessing"),
            ),
          )
          .limit(1);
        if (active) throw new Error("Reveal the current song before finishing the party.");
      }
      await db
        .update(schema.sessions)
        .set({
          phase: args.phase,
          endedAt: args.phase === "finished" ? new Date() : null,
        })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateSettings: defineAction({
    description: "Host changes how many songs each player may add.",
    request: z.object({
      code: codeField,
      songsPerPlayer: z.number().int().min(1).max(20),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      await db
        .update(schema.sessions)
        .set({ songsPerPlayer: args.songsPerPlayer })
        .where(eq(schema.sessions.id, session.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setPlayerAllowance: defineAction({
    description:
      "Host sets how many extra songs one person may add beyond the session cap (0 resets them to the standard counter).",
    request: z.object({
      code: codeField,
      playerId: z.number().int().positive(),
      extraSongs: z.number().int().min(0).max(20),
    }),
    response: z.object({
      ok: z.literal(true),
      name: z.string(),
      songAllowance: z.number(),
    }),
    async handler(ctx, args): Promise<{ ok: true; name: string; songAllowance: number }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const [player] = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.id, args.playerId))
        .limit(1);
      if (!player || player.sessionId !== session.id) {
        throw new Error("That person isn't in this party.");
      }
      await db
        .update(schema.players)
        .set({ extraSongs: args.extraSongs })
        .where(eq(schema.players.id, player.id));
      ctx.invalidateQueries();
      return {
        ok: true,
        name: player.name,
        songAllowance: session.songsPerPlayer + args.extraSongs,
      };
    },
  }),

  startRound: defineAction({
    description:
      "Host marks which song is now playing; everyone else guesses who added it.",
    request: z.object({
      code: codeField,
      submissionId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const [active] = await db
        .select()
        .from(schema.rounds)
        .where(
          and(
            eq(schema.rounds.sessionId, session.id),
            eq(schema.rounds.status, "guessing"),
          ),
        )
        .limit(1);
      if (active) throw new Error("Reveal the current song before starting the next one.");
      const [song] = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, args.submissionId))
        .limit(1);
      if (!song || song.sessionId !== session.id || song.removed === 1) {
        throw new Error("Song not in this party.");
      }
      if (session.phase === "finished") throw new Error("This party has finished.");
      if (song.played) throw new Error("That song already played.");
      await db.insert(schema.rounds).values({
        sessionId: session.id,
        submissionId: song.id,
      });
      if (session.phase === "lobby") {
        await db
          .update(schema.sessions)
          .set({ phase: "playing" })
          .where(eq(schema.sessions.id, session.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  skipSong: defineAction({
    description: "Host marks a song as played without a guessing round (skipped or not ours).",
    request: z.object({
      code: codeField,
      submissionId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      await db
        .update(schema.submissions)
        .set({ played: 1 })
        .where(
          and(
            eq(schema.submissions.id, args.submissionId),
            eq(schema.submissions.sessionId, session.id),
            eq(schema.submissions.removed, 0),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  submitGuess: defineAction({
    description: "Player guesses who added the song that is playing; can change until reveal.",
    request: z.object({
      code: codeField,
      guestToken: guestTokenField,
      guessedPlayerId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const me = await requirePlayer(db, session, identityOf(ctx, args.guestToken));
      const [round] = await db
        .select()
        .from(schema.rounds)
        .where(
          and(
            eq(schema.rounds.sessionId, session.id),
            eq(schema.rounds.status, "guessing"),
          ),
        )
        .orderBy(desc(schema.rounds.id))
        .limit(1);
      if (!round) throw new Error("No song is being guessed right now.");
      const [song] = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, round.submissionId))
        .limit(1);
      if (!song) throw new Error("Song missing.");
      if (song.playerId === me.id) throw new Error("It's your song — act casual, no guessing.");
      if (args.guessedPlayerId === me.id) throw new Error("You can't guess yourself.");
      const [target] = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.id, args.guessedPlayerId))
        .limit(1);
      if (!target || target.sessionId !== session.id) throw new Error("That player isn't in this party.");
      const [existing] = await db
        .select()
        .from(schema.guesses)
        .where(
          and(eq(schema.guesses.roundId, round.id), eq(schema.guesses.playerId, me.id)),
        )
        .limit(1);
      if (existing) {
        await db
          .update(schema.guesses)
          .set({ guessedPlayerId: args.guessedPlayerId })
          .where(eq(schema.guesses.id, existing.id));
      } else {
        await db.insert(schema.guesses).values({
          roundId: round.id,
          playerId: me.id,
          guessedPlayerId: args.guessedPlayerId,
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  revealRound: defineAction({
    description:
      "Host reveals who added the playing song and awards points: +2 per correct guess, +2 to the owner if nobody got it.",
    request: z.object({ code: codeField }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const [round] = await db
        .select()
        .from(schema.rounds)
        .where(
          and(
            eq(schema.rounds.sessionId, session.id),
            eq(schema.rounds.status, "guessing"),
          ),
        )
        .orderBy(desc(schema.rounds.id))
        .limit(1);
      if (!round) throw new Error("No guessing round to reveal.");
      const [song] = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, round.submissionId))
        .limit(1);
      if (!song) throw new Error("Song missing.");
      const roundGuesses = await db
        .select()
        .from(schema.guesses)
        .where(eq(schema.guesses.roundId, round.id));
      const playerRows = await playersOf(db, session.id);
      // Claim the reveal atomically: only the call that flips the
      // round out of "guessing" awards points, so a double-tap or a
      // retry can never score the round twice.
      const claimed = await db
        .update(schema.rounds)
        .set({ status: "revealed", revealedAt: new Date() })
        .where(
          and(eq(schema.rounds.id, round.id), eq(schema.rounds.status, "guessing")),
        )
        .returning();
      if (claimed.length === 0) throw new Error("That song was already revealed.");
      const scoreOf = new Map(playerRows.map((p) => [p.id, p.score]));
      const writes: BatchItem<"sqlite">[] = [
        db
          .update(schema.submissions)
          .set({ played: 1 })
          .where(eq(schema.submissions.id, song.id)),
      ];
      let anyCorrect = false;
      for (const g of roundGuesses) {
        const correct = g.guessedPlayerId === song.playerId;
        if (correct) {
          anyCorrect = true;
          scoreOf.set(g.playerId, (scoreOf.get(g.playerId) ?? 0) + 2);
        }
        writes.push(
          db
            .update(schema.guesses)
            .set({ correct: correct ? 1 : 0 })
            .where(eq(schema.guesses.id, g.id)),
        );
      }
      if (!anyCorrect && roundGuesses.length >= 2) {
        scoreOf.set(song.playerId, (scoreOf.get(song.playerId) ?? 0) + 2);
      }
      for (const player of playerRows) {
        const score = scoreOf.get(player.id) ?? player.score;
        if (score !== player.score) {
          writes.push(
            db
              .update(schema.players)
              .set({ score })
              .where(eq(schema.players.id, player.id)),
          );
        }
      }
      const [firstWrite, ...restWrites] = writes;
      if (firstWrite) await db.batch([firstWrite, ...restWrites]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  removeSongAdmin: defineAction({
    description:
      "Host removes any song from the party, freeing that person's slot; the Spotify playlist is rebuilt without it.",
    request: z.object({
      code: codeField,
      submissionId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.literal(true),
      spotifyRemovalNeeded: z.boolean(),
      ownerName: z.string(),
      ownerSongCount: z.number(),
      ownerAllowance: z.number(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{
      ok: true;
      spotifyRemovalNeeded: boolean;
      ownerName: string;
      ownerSongCount: number;
      ownerAllowance: number;
    }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await touchActivity(db, session.id);
      const [song] = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, args.submissionId))
        .limit(1);
      if (!song || song.sessionId !== session.id || song.removed === 1) {
        throw new Error("That song isn't in this party.");
      }
      const [active] = await db
        .select()
        .from(schema.rounds)
        .where(
          and(
            eq(schema.rounds.submissionId, song.id),
            eq(schema.rounds.status, "guessing"),
          ),
        )
        .limit(1);
      if (active) throw new Error("That song is being guessed right now. Reveal it first.");
      const { spotifyRemovalNeeded } = await removeSubmission(db, session, song);
      if (spotifyRemovalNeeded) {
        await queueSync(ctx, session).catch(() => undefined);
      }
      const [owner] = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.id, song.playerId))
        .limit(1);
      const remaining = (
        await db
          .select()
          .from(schema.submissions)
          .where(eq(schema.submissions.sessionId, session.id))
      ).filter((x) => x.removed === 0 && x.playerId === song.playerId).length;
      ctx.invalidateQueries();
      return {
        ok: true,
        spotifyRemovalNeeded,
        ownerName: owner?.name ?? "That person",
        ownerSongCount: remaining,
        ownerAllowance: owner ? allowanceOf(session, owner) : session.songsPerPlayer,
      };
    },
  }),

  confirmSpotifyRemoval: defineAction({
    description:
      "Host confirms a removed song has also been taken out of the Spotify playlist in the Spotify app.",
    request: z.object({
      code: codeField,
      submissionId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      await db
        .update(schema.submissions)
        .set({ syncState: "removed" })
        .where(
          and(
            eq(schema.submissions.id, args.submissionId),
            eq(schema.submissions.sessionId, session.id),
            eq(schema.submissions.syncState, "remove_pending"),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  requestSpotifySync: defineAction({
    description: "Host retries syncing pending songs into the Spotify playlist.",
    request: z.object({ code: codeField }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      if (!session.spotifyEnabled) throw new Error("Spotify is off for this party.");
      await queueSync(ctx, session);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getSyncQueue: defineAction({
    description:
      "For the host's agent: the Spotify playlist name/URI, tracks waiting to be added, and any playlist rebuild needed after a deletion.",
    request: z.object({
      code: codeField,
      syncToken: z.string().max(80).optional(),
    }),
    response: z.object({
      playlistName: z.string(),
      playlistUri: z.string().nullable(),
      playlistUrl: z.string().nullable(),
      pending: z.array(
        z.object({
          submissionId: z.number(),
          title: z.string(),
          artist: z.string(),
          album: z.string(),
        }),
      ),
      rebuild: z
        .object({
          removedSubmissionIds: z.array(z.number()),
          keepUris: z.array(z.string()),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      requireSyncAccess(ctx, session, args.syncToken);
      const pending = await db
        .select()
        .from(schema.submissions)
        .where(
          and(
            eq(schema.submissions.sessionId, session.id),
            eq(schema.submissions.syncState, "pending"),
            eq(schema.submissions.removed, 0),
          ),
        )
        .orderBy(asc(schema.submissions.id));
      const all = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.sessionId, session.id))
        .orderBy(asc(schema.submissions.id));
      const removals = all.filter((x) => x.syncState === "remove_pending");
      // One Spotify copy per song: duplicate submissions of the same
      // track collapse to the earliest pending one here; markSynced
      // then resolves the duplicates with the same URI.
      const seenTracks = new Set<number>();
      const dedupedPending = pending.filter((s) => {
        if (seenTracks.has(s.itunesTrackId)) return false;
        seenTracks.add(s.itunesTrackId);
        return true;
      });
      return {
        playlistName: playlistName(session),
        playlistUri: session.spotifyPlaylistUri,
        playlistUrl: session.spotifyPlaylistUrl,
        pending: dedupedPending.map((s) => ({
          submissionId: s.id,
          title: s.title,
          artist: s.artist,
          album: s.album,
        })),
        // Spotify can't remove playlist items, so a deletion rebuilds
        // the playlist without the removed songs and the app's link/QR
        // switch to the replacement.
        rebuild:
          removals.length > 0 && session.spotifyPlaylistUri
            ? {
                removedSubmissionIds: removals.map((x) => x.id),
                keepUris: [
                  ...new Set(
                    all
                      .filter(
                        (x) => x.removed === 0 && x.syncState === "synced" && x.spotifyUri,
                      )
                      .map((x) => x.spotifyUri as string),
                  ),
                ],
              }
            : null,
      };
    },
  }),

  markSynced: defineAction({
    description:
      "For the host's agent: records Spotify playlist details and per-track sync results after running the connector.",
    request: z.object({
      code: codeField,
      syncToken: z.string().max(80).optional(),
      playlistUri: z.string().max(200).optional(),
      playlistUrl: z.string().max(300).optional(),
      removedSubmissionIds: z.array(z.number().int().positive()).max(200).default([]),
      error: z.string().max(500).optional(),
      results: z
        .array(
          z.object({
            submissionId: z.number().int().positive(),
            status: z.enum(["synced", "not_found", "error"]),
            spotifyUri: z.string().max(200).optional(),
            note: z.string().max(300).optional(),
          }),
        )
        .max(200)
        .default([]),
    }),
    response: z.object({ ok: z.literal(true), pendingRemaining: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; pendingRemaining: number }> {
      const db = ctx.db<typeof schema>();
      const session = await sessionByCode(db, args.code);
      requireSyncAccess(ctx, session, args.syncToken);
      // Validate the reported playlist identity before storing or
      // showing anything: URI and URL must name the same Spotify
      // playlist, and the stored URL is rebuilt canonically.
      const uriId = args.playlistUri ? playlistIdFromUri(args.playlistUri) : null;
      if (args.playlistUri && !uriId) {
        throw new Error("Sync reported an invalid Spotify playlist URI.");
      }
      const urlId = args.playlistUrl ? playlistIdFromUrl(args.playlistUrl) : null;
      if (args.playlistUrl && !urlId) {
        throw new Error("Sync reported an invalid Spotify playlist URL.");
      }
      if (uriId && urlId && uriId !== urlId) {
        throw new Error("Sync reported mismatched Spotify playlist URI and URL.");
      }
      const playlistId = uriId ?? urlId;
      const canonicalUrl = playlistId ? canonicalPlaylistUrl(playlistId) : null;
      if (!args.error) {
        for (const submissionId of args.removedSubmissionIds) {
          await db
            .update(schema.submissions)
            .set({ syncState: "removed" })
            .where(
              and(
                eq(schema.submissions.id, submissionId),
                eq(schema.submissions.sessionId, session.id),
                eq(schema.submissions.syncState, "remove_pending"),
              ),
            );
        }
      }
      for (const r of args.results) {
        const [existing] = await db
          .select()
          .from(schema.submissions)
          .where(eq(schema.submissions.id, r.submissionId))
          .limit(1);
        // Results only ever apply to this session's submissions; a
        // result naming another party's song is ignored entirely.
        if (!existing || existing.sessionId !== session.id) continue;
        // A "synced" result must carry a real Spotify track URI.
        const validUri =
          r.spotifyUri && isSpotifyTrackUri(r.spotifyUri) ? r.spotifyUri : null;
        const status =
          r.status === "synced" && !validUri ? "error" : r.status;
        const note =
          r.status === "synced" && !validUri
            ? "Sync reported an invalid Spotify track URI."
            : (r.note ?? null);
        // Duplicate picks of this track share the one Spotify copy:
        // resolve them with the same result instead of adding again.
        if (existing) {
          const duplicates = (
            await db
              .select()
              .from(schema.submissions)
              .where(eq(schema.submissions.sessionId, session.id))
          ).filter(
            (x) =>
              x.id !== existing.id &&
              x.removed === 0 &&
              x.itunesTrackId === existing.itunesTrackId &&
              (x.syncState === "pending" || x.syncState === "off"),
          );
          for (const dup of duplicates) {
            await db
              .update(schema.submissions)
              .set({
                syncState: status,
                spotifyUri: validUri,
                syncNote: note,
              })
              .where(eq(schema.submissions.id, dup.id));
          }
        }
        await db
          .update(schema.submissions)
          .set({
            syncState:
              existing.removed === 1 && status === "synced"
                ? "remove_pending"
                : status,
            spotifyUri: validUri,
            syncNote: note,
          })
          .where(
            and(
              eq(schema.submissions.id, r.submissionId),
              eq(schema.submissions.sessionId, session.id),
            ),
          );
      }
      const patch: Partial<SessionRow> = {
        syncStatus: args.error ? "error" : "idle",
        syncError: args.error ?? null,
        lastSyncedAt: new Date(),
      };
      if (playlistId) {
        patch.spotifyPlaylistUri = `spotify:playlist:${playlistId}`;
        patch.spotifyPlaylistUrl = canonicalUrl;
      }
      await db
        .update(schema.sessions)
        .set(patch)
        .where(eq(schema.sessions.id, session.id));
      if (canonicalUrl && canonicalUrl !== session.spotifyPlaylistUrl) {
        const key = await makeQr(ctx, `qr/playlist-${session.code}.png`, canonicalUrl);
        if (key) {
          await db
            .update(schema.sessions)
            .set({ playlistQrKey: key })
            .where(eq(schema.sessions.id, session.id));
        }
      }
      const remaining = await db
        .select()
        .from(schema.submissions)
        .where(
          and(
            eq(schema.submissions.sessionId, session.id),
            eq(schema.submissions.syncState, "pending"),
            eq(schema.submissions.removed, 0),
          ),
        );
      const removalsLeft = await db
        .select()
        .from(schema.submissions)
        .where(
          and(
            eq(schema.submissions.sessionId, session.id),
            eq(schema.submissions.syncState, "remove_pending"),
          ),
        );
      ctx.invalidateQueries();
      if (
        (remaining.length > 0 || removalsLeft.length > 0) &&
        !args.error &&
        session.spotifyEnabled
      ) {
        const [fresh] = await db
          .select()
          .from(schema.sessions)
          .where(eq(schema.sessions.id, session.id))
          .limit(1);
        if (fresh) await queueSync(ctx, fresh).catch(() => undefined);
      }
      return { ok: true, pendingRemaining: remaining.length };
    },
  }),
} satisfies ActionsModule;
