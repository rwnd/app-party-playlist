# Architecture — Playlist Party

Playlist Party is a phone-first party game built as a
[Muse](https://agent.meta.ai) Space: a React client, a typed
server-action API, and SQLite (via Drizzle) for state, with blob
storage for artwork and QR images. It is ~5,200 lines of TypeScript
and SQL across 37 files, with no framework beyond React and the Space
SDK.

The one design constraint that shapes everything else: **guests have
no accounts**. A party is a room full of people with phones, often
sharing devices, who need to be adding songs within seconds. So
identity is a device-held profile token plus host-issued direct
codes, secrecy is enforced by what the server refuses to return, and
Spotify access lives outside the artifact entirely (see
[Spotify sync](#spotify-sync-the-agent-bridge)).

## System overview

```
┌─────────────────────────────── Guest / host phones ───────────────────────────────┐
│  React client (client/src/App.tsx)                                                │
│  device profile token + party code in localStorage (profiles.ts, validated)      │
└──────────────────────────────────┬────────────────────────────────────────────────┘
                                   │ typed actions only (api.ts)
┌──────────────────────────────────▼────────────────────────────────────────────────┐
│  Server actions (server/src/actions.ts) — the only client→server boundary        │
│  every request: schema-validated (zod) → identity resolved (identity.ts) →        │
│  authorization checked → state read/written (Drizzle / SQLite)                    │
│                                                                                   │
│  catalog.ts ──► iTunes Search API (search, lookup, artwork, previews)             │
│  catalog.ts ──► model inference (lyrics → candidate song, then catalog-verified)  │
│  qr.ts ───────► local QR generation into blob storage (qrcode package)            │
│  codes.ts ────► unbiased party / profile codes (rejection sampling)               │
│  spotify-sync.ts ──► sync queue state + validation of sync reports                │
└──────────────────────────────────┬────────────────────────────────────────────────┘
                                   │ getSyncQueue / markSynced
                                   │ (owner viewer or per-session sync token)
┌──────────────────────────────────▼────────────────────────────────────────────────┐
│  Host's Muse agent (outside the artifact, holds no code in this repo)       │
│  runs the Spotify connector CLI: search tracks, create/edit the private          │
│  playlist `Playlist Party - yyyy-mm-dd - CODE`, report results back              │
└──────────────────────────────────┬────────────────────────────────────────────────┘
                                   ▼
                              Spotify playlist
                    (played on shuffle by whoever has Bluetooth)
```

## Components

### Client (`client/src/`, ~2,400 lines)

| File | Role |
| --- | --- |
| `App.tsx` | All screens and components: direct entry into the active party, "Who are you?" profile picker, song search/confirm, host controls (people & counters, shared-device and auto-sync toggles, song removal, make-public card), guessing rounds, scoreboard. Phone-first, safe-area aware. |
| `profiles.ts` | Device profile storage in `localStorage`: which profiles this device may open, per party. Everything read back is shape-validated — localStorage is untrusted input. |
| `api.ts` | Thin typed wrapper over the action API. |
| `format.ts`, `types.ts`, `theme.css`, `main.tsx` | Formatting helpers, shared types, theme, entry point. |

The client holds no authority. Hiding a button is a UX choice; every
rule is re-checked server-side (see [SECURITY.md](SECURITY.md)).

### Server (`server/src/`, ~2,700 lines)

| File | Role |
| --- | --- |
| `actions.ts` | The 27 typed actions (below). Request schemas, authorization, and orchestration live here; reusable logic is factored into the modules below. |
| `identity.ts` | Resolves who is calling — verified owner viewer, collaborator (view/use role), device profile token, sync token — and the authorization predicates (`requireOwner`, profile-access rules). The security core. |
| `party.ts` | Shared lookups (session/player/submission by code), activity stamping and the 3-hour auto-inactive rule, song-removal bookkeeping. |
| `catalog.ts` | iTunes Search API client: song/artist/album search, track lookup by ID, artwork fetch (https + Apple CDN host check, size cap, content-type check, timeouts), and lyrics identification via model inference with catalog verification. |
| `spotify-sync.ts` | Sync queueing and validation of everything a sync report claims: playlist URI/URL must agree and are stored canonically, track URIs must be well-formed, cross-party results are ignored. |
| `qr.ts` | Local QR PNG generation into blob storage: join QR, playlist (play) QR, per-profile direct QRs. Codes never leave the artifact for a third-party QR service. |
| `codes.ts` | Human-typable codes from a 31-symbol unambiguous alphabet, generated with rejection sampling (no modulo bias). Party codes ~30 bits (a locator, not a password); direct profile codes 12 chars, ~59 bits. |
| `schema.ts` | Drizzle schema (5 tables, below). |
| `security.test.ts` | Unit tests for the security-critical pure logic: code generation, identity/authorization predicates, Spotify URI/URL validation, name sanitization. |

### Action API (27 actions)

Grouped by who may call them. "Owner" means the verified owner
viewer only; "member" means a profile in that party; every action is
schema-bounded.

- **Entry & profiles:** `getHome`, `getSession`, `joinSession`,
  `claimProfile`, `openProfileWithCode`, `ensureProfileLinks` (owner)
- **Host controls (owner):** `createSession`, `setPhase`,
  `updateSettings`, `setSharedDevice`, `setAutoSync`,
  `setSessionActive`, `setPlayerAllowance`, `removeSongAdmin`,
  `refreshJoinQr`, `requestSpotifySync`
- **Playing (member):** `searchSongs`, `submitSong`, `removeMySong`,
  `submitGuess`
- **Rounds (owner drives):** `startRound`, `skipSong`, `revealRound`
- **Sync bridge (owner or sync token):** `getSyncQueue`,
  `markSynced`, `confirmSpotifyRemoval`, `autoSyncTick`

## Data model

SQLite, five tables, indexes on the hot lookups, no foreign keys —
referential checks (song belongs to this party, player belongs to
this party) are enforced in every action instead.

```
sessions ──< players ──< submissions
   │                        │
   └──< rounds ──< guesses  └── (round points at one submission)
```

- **`sessions`** — one party: 6-char `code`, local date, phase
  (`lobby → playing → finished`), `songsPerPlayer` cap,
  `sharedDevice` / `autoSync` / `isActive` flags, `lastActivityAt`
  (drives 3-hour auto-inactive), Spotify playlist URI/URL, sync
  status/error/timestamps, per-session `syncToken` (never sent to
  clients), QR blob keys.
- **`players`** — one profile in one party: display name, `isAdmin`
  (the host), `extraSongs` granted beyond the cap, `directToken` +
  profile QR key (host-issued direct link), running `score`.
- **`submissions`** — one secret pick: catalog track ID plus
  server-fetched title/artist/album/artwork/preview, `spotifyUri`
  once synced, `syncState`
  (`pending/synced/not_found/error/off/remove_pending/removed`),
  `played`, `removed`. Duplicate picks are separate rows; dedupe
  happens only at Spotify sync, so the host can see everyone who
  chose a song while one copy plays.
- **`rounds`** — one guessing round over one submission:
  `guessing → revealed`, reveal claimed atomically so scoring can
  never run twice.
- **`guesses`** — one guess per player per round, correctness filled
  in at reveal. Scoring: +2 per correct guesser, +2 to the song's
  owner if nobody guessed them.

Migrations live in `drizzle/` (8 files): initial tables, then
additive columns (sync token, removal flag, extra-song allowance,
shared-device + profile links, auto-sync + activity) and lookup
indexes. They are append-only; the live database is never committed
(`app.db`, `blobs/` are gitignored).

## Key flows

### Joining and profiles

Opening the shared Space lands you straight in the active party — no
code entry. What you can open depends on the host's
**shared-device flag**:

- **Off (default):** each device creates its own profile and can
  only ever open that one. Other people's profiles are not returned
  by `getSession` at all. The host can hand someone a **direct
  profile QR/code**; entering it binds exactly that profile to their
  device.
- **On:** a prominent "Who are you?" picker lists everyone and
  allows adding new people — for passing one phone around. Picking a
  name is honor code by design (except the host profile, which only
  the verified owner can claim). Songs a profile already added stay
  hidden behind a Show toggle so a wrong tap doesn't spoil picks.

A refresh never loses profiles: device bindings persist in
localStorage and are re-validated server-side on every call.

### Adding a song

1. Player searches by song, artist, album, or typed lyrics.
   Lyrics mode asks a model to identify the song, then verifies the
   candidate against the iTunes catalog — guest text is treated as
   data, never instructions.
2. Player confirms "Is this the one?" against artwork + 30-second
   preview.
3. `submitSong` accepts **only the catalog track ID**. Title,
   artist, album, preview, and artwork are re-fetched server-side;
   nothing the caller claims about the song is stored. The per-player
   cap (plus host-granted extras) is enforced here.
4. The submission is queued for Spotify sync. Submitter identity is
   never returned for unrevealed songs — including in the host's
   list, where adder names are hidden by default.

### Spotify sync (the agent bridge)

Server actions hold **no Spotify token**. Instead, the host's Muse
agent — which has the Spotify connector — acts as the sync worker:

1. A submission (or the 2-minute auto-sync tick, or "Sync now")
   marks the session syncing and queues pending submissions.
2. The agent calls `getSyncQueue` (authenticated as owner, or with
   the per-session sync token), searches Spotify for each queued
   track, creates/adds to the playlist
   `Playlist Party - yyyy-mm-dd - CODE`, deduping by track URI.
3. The agent reports back via `markSynced`. Everything reported is
   validated before storage (see `spotify-sync.ts`): the playlist
   URL is rebuilt canonically from the URI so a bad report cannot
   put an arbitrary link in the play QR, malformed track URIs are
   downgraded to errors, and results naming another party's
   submissions are ignored.

Two Spotify connector limits shape the UX:

- The connector can only create/edit **private** playlists and
  cannot change visibility or delete playlist items. So the playlist
  collects privately; before someone else plays it, the host flips
  it public in Spotify (the app shows a "Make the playlist public"
  card with steps and a "Check it's public" verification that
  confirms the logged-out link opens).
- Removing a song therefore **rebuilds** the playlist without it and
  repoints the play QR/link; the old playlist is left in the host's
  Spotify. The same rebuild path handles songs added after the
  playlist went public: the QR keeps playing the previous public
  playlist until the host flips the replacement.

Spotify Free is enough to build the playlist; playback follows the
player's account (Premium = no ads, any order; free = ads, shuffle
on phone, limited skips) — which is why there are **two QRs**: join
the game (everyone) and play the playlist (whoever is on Bluetooth).

### Guessing rounds

The host plays the playlist on shuffle, taps the song that's
playing (`startRound`), everyone guesses who added it
(`submitGuess`), and the host reveals (`revealRound`): scores update
atomically, the owner is unmasked, and the scoreboard moves. The
host can skip a song without scoring it.

### Session lifecycle

Activity (joins, submissions, guesses, host actions) stamps
`lastActivityAt`. Auto-sync runs every 2 minutes only while the
session is marked active; a session auto-marks inactive after 3
hours without activity, and new activity reactivates it. The host
can toggle active/auto-sync manually at any time.

## Trust boundaries

Summarized here; [SECURITY.md](SECURITY.md) is the full statement.

- **Host rights** come only from the verified owner viewer. A device
  profile token, a view-only collaborator, and a viewer-less spawned
  task can never pass `requireOwner`. View-only collaborators cannot
  write even if they present a profile token.
- **Profile tokens** are bearer credentials for one profile in one
  party, nothing more. **Direct codes** (~59 bits) are host-only
  until handed over. The **party code** is a locator; the real gate
  is who the Space is shared with ("Can use" for party guests).
- **Catalog and sync inputs are untrusted**: metadata is re-fetched,
  artwork URLs must be https on Apple CDN hosts, sync reports are
  validated field by field, display names are stripped of
  control/bidi characters, and every action input is schema-bounded
  (parties capped at 100 profiles).
- **Known limits:** no per-action rate limiting beyond schema bounds
  and the profile cap; the sync token is stable for a session's
  life; no foreign keys (checks live in actions).

## Build and runtime

- **Stack:** TypeScript (strict), React 19, TanStack Query,
  Drizzle ORM over SQLite, zod schemas, `qrcode`, Lucide icons,
  Tailwind. Bun is the package manager/runtime (`bun@1.3.10`).
- **Platform:** this is a Muse Space. `@hatch/space-sdk` is
  provided by the Muse runtime (not published on npm), and
  building/publishing happens through Muse's web-artifact tooling —
  `space.json` declares the slug, entry (`client/dist/index.html`),
  and runtime. There is no standalone `bun run build` deployment
  outside that environment; `package.json` scripts exist for
  typechecking and tests inside it.
- **Tests:** `bun test server/src/security.test.ts` (unit tests for
  the security-critical pure logic), `bun run typecheck` (client +
  server, strict). End-to-end behavior is verified in the live Space
  at phone width.
- **Never committed:** `app.db*`, `blobs/`, build output, `.env*` —
  see `.gitignore`. This repo is a clean source export: no party
  data, tokens, or uploads.
