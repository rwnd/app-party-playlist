# Playlist Party

A friends playlist and song-guessing party game, built as a
[Muse](https://agent.meta.ai) Space (TypeScript: React client, typed
server actions, SQLite via Drizzle).

Everyone secretly adds songs to one shuffled Spotify playlist. When a
song plays, everyone guesses who added it: +2 for a correct guess, +2
to the song's owner if nobody gets it.

## How a party runs

1. The host creates a party. The app generates a join code, a join QR,
   and a Spotify playlist named `Playlist Party - yyyy-mm-dd - CODE`
   that submissions sync into. Spotify Free is enough to build the
   playlist; whoever plays it on Bluetooth determines ads (Premium =
   none).
2. Friends open the shared Space and land straight in the active
   party — no code to enter. Each device creates its own profile and
   then opens only that profile. The host can instead turn on
   **shared-device mode** (everyone sees a "Who are you?" picker and
   can add new people on one phone), or hand each person a **direct
   profile QR/code** that opens exactly their profile on their device.
3. Players search by song, artist, album, or lyrics, confirm "Is this
   the one?", and the song goes in secretly. Songs already added stay
   hidden until the player chooses to show them. Duplicate picks are
   allowed in the game (the host sees everyone who chose a song) but
   only one copy ever reaches Spotify.
4. The host plays the playlist on shuffle (second QR, for whoever is
   on Bluetooth), taps the song that's playing, everyone guesses, and
   the host reveals. The host can remove songs (freeing that person's
   slot; the Spotify playlist is rebuilt without it), raise anyone's
   song counter, and toggle 2-minute Spotify auto-sync. Sessions
   auto-mark inactive after 3 hours without activity.

## Features

- **Zero-friction joining** — open the shared Space, land in the
  active party, tap your name or create a profile. No accounts, no
  codes to type (a join QR/code exists as a fallback).
- **Secret song picks** — search by song, artist, album, or lyrics;
  confirm with artwork and a 30-second preview; nobody (including
  the host, by default) sees who added what until the reveal.
- **One Spotify playlist, kept in sync** — submissions sync into
  `Playlist Party - yyyy-mm-dd - CODE` automatically every 2 minutes
  while the party is active, deduped so duplicate picks play once
  (the host still sees everyone who chose a song).
- **Two QRs** — join the game (everyone) and play the playlist
  (whoever is on Bluetooth). Spotify Free is enough to build the
  playlist; a Premium player means no ads.
- **Shared-device mode** — host flag for passing one phone around:
  a "Who are you?" picker with per-profile song counters. Off by
  default, in which case each device only ever opens its own
  profile; the host can also hand out direct per-profile QRs/codes.
- **Host controls** — remove songs (frees that person's slot,
  playlist rebuilt without it), grant +1/+3 extra song slots or
  reset counters, toggle auto-sync and session-active, and a
  make-public card that verifies the playlist link opens logged-out
  before someone else plays it.
- **Guessing game** — host taps the song that's playing, everyone
  guesses the adder, reveal scores +2 for a correct guess and +2 to
  the owner if nobody gets it, with a live scoreboard.
- **Session hygiene** — parties auto-mark inactive after 3 hours
  without activity; new activity reactivates them.

## Architecture

Full details in [ARCHITECTURE.md](ARCHITECTURE.md): component map,
the 27-action API, data model, join/submit/sync/round flows, the
Spotify agent-bridge design, and trust boundaries.

```
client/src/          React UI (phone-first)
  App.tsx            screens and components
  profiles.ts        device profile storage (localStorage, validated)
  format.ts, types.ts, api.ts
server/src/
  actions.ts         the typed action API (only client→server boundary)
  identity.ts        viewer identity + authorization rules
  party.ts           shared lookups, activity, song removal
  catalog.ts         iTunes search/lookup, artwork, lyrics identification
  spotify-sync.ts    sync queueing + Spotify URI/URL validation
  qr.ts              local QR generation, direct profile links
  codes.ts           unbiased human-typable codes
  schema.ts          Drizzle schema
  security.test.ts   unit tests for the security-critical pure logic
drizzle/             SQL migrations
```

External services:

- **iTunes Search API** for song search/confirm (free, no auth).
  Artwork bytes are fetched server-side and owned in blob storage;
  stored metadata is always re-fetched from the catalog, never taken
  from the caller.
- **Model inference** only to identify a song from typed lyrics; the
  candidate is verified against the catalog and confirmed by the
  player before anything is added.
- **Spotify** via the owner's Muse agent running the Spotify
  connector CLI (server actions hold no Spotify token). Sync is
  queued per submission, on a 2-minute auto-sync tick while the
  session is active, or manually with "Sync now". The playlist stays
  private while collecting (the connector can only edit private
  playlists); the host flips it public before someone else plays it.
- **QR codes** are generated locally (`qrcode` package) — codes and
  links never go to a third-party QR service.

## Security model

See [SECURITY.md](SECURITY.md). In short: host rights come only from
the verified owner viewer; device profile tokens are honor-code
credentials that can never grant host rights; view-only collaborators
cannot write; sync callbacks authenticate with a per-session token
and everything they report is validated before it is stored or shown;
submitter identity stays secret until reveal.

## Developing

This is a Muse Space: `@hatch/space-sdk` is provided by the Muse
runtime (it is not published on npm), and building/publishing happens
through Muse's web-artifact tooling rather than a standalone
`bun run build`. Inside that environment:

```sh
bun test server/src/security.test.ts   # unit tests
bun run typecheck                      # client + server, strict TS
```

## License

No license has been chosen yet; all rights reserved by the author
until one is added.
