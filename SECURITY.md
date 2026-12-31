# Security model

Playlist Party is a party game with an honor-code profile system, not
an accounts system. This document states exactly what is enforced
server-side, what is honor code by design, and where the trust
boundaries are.

## Enforced server-side (every action, not just hidden UI)

- **Host rights come only from the verified owner viewer**
  (`ctx.viewer`). Creating parties, phase changes, removing anyone's
  song, counters, shared-device/auto-sync/active toggles, and sync
  retries all call `requireOwner`. A guest token, a view-only or
  use-role collaborator, and a viewer-less spawned task never pass.
  Scheduled runs and the owner's own Muse arrive as a local owner
  viewer, so auto-sync and agent help keep working.
- **View-only collaborators cannot write.** A `view`-role peer (or a
  connection the owner's Muse acts for) keeps that identity even if
  they present a device profile token — no escalation via token.
- **The host profile can only be claimed by the verified owner.**
  Joining with the host's name or tapping the host in the picker is
  rejected for everyone else.
- **Profile access rules.** With shared-device mode off, a profile
  opens only on the device that created it or with its direct profile
  code; other people's profiles are not even returned by `getSession`.
  With it on, picking a name is honor code (see below).
- **Direct profile codes** are 12 characters from a 31-symbol
  alphabet (~59 bits), generated with rejection sampling (no modulo
  bias). Short legacy codes are upgraded (and the old code stops
  working) when the host next opens host controls. Codes and profile
  QR URLs are only ever returned to the host.
- **Spotify sync callbacks** (`getSyncQueue`, `markSynced`) require
  the owner or the per-session sync token (UUID, never returned to
  clients, compared in constant time). Everything a sync report
  contains is validated before storage:
  - playlist URI/URL must name the same Spotify playlist; the stored
    URL is rebuilt canonically and the play QR encodes that, so a bad
    report cannot put an arbitrary link in front of guests;
  - a `synced` track result must carry a well-formed
    `spotify:track:` URI or it is downgraded to an error;
  - results naming another party's submissions are ignored.
- **Song metadata is never taken from the caller.** `submitSong`
  accepts only a catalog track ID; title/artist/album/preview are
  re-fetched from iTunes server-side. Artwork and preview URLs from
  catalog responses must be https on an Apple CDN host before they
  are fetched or stored; artwork is size-capped, content-type
  checked, and owned in blob storage. All outbound fetches time out.
- **Secrecy.** Submitter identity is never returned for unrevealed
  songs (including to the host's song list, where adder names are
  hidden by default in the UI and duplicate picks show a count).
  Sync details that would spoil secret picks (e.g. titles not found
  on Spotify) and both QR codes are host-only fields. The playlist
  link goes to members and the owner while playing, everyone once
  finished.
- **Input limits everywhere.** Every action request is schema-bounded
  (names, codes, query length, array sizes, counters). Display names
  are stripped of control/bidi formatting characters. Parties are
  capped at 100 profiles. Reveal scoring is claimed atomically so a
  round can never be scored twice.
- **Lyrics identification** treats guest text as data, not
  instructions; candidates are verified against the catalog and the
  guest confirms the exact track before anything is added. Track
  titles sent to the sync agent are likewise marked as data.
- **QR codes are generated locally**; join/profile codes never leave
  the artifact for a third-party QR service.

## Honor code by design

- In **shared-device mode**, anyone with access to the shared Space
  can tap any name (except the host's) and play as that person. That
  is the point of passing one phone around; songs already added stay
  hidden by default so a wrong tap doesn't spoil picks.
- A **device profile token** (UUID in localStorage) is a bearer
  credential for that profile. Anyone who extracts it can act as that
  profile. It grants no host rights and no access beyond that one
  profile in that one party.
- Anyone with **access to the shared Space** can see the active
  party, join it, and watch guessing rounds. Access control for the
  Space itself (who is invited, view vs use) is the platform's job;
  share it with "Can use" only with people at the party.
- The **party code** is a locator, not a password (~30 bits); the
  real gate is Space access.

## Known limits

- No per-action rate limiting beyond schema bounds and the profile
  cap; a determined guest with Space access could spam song searches
  (each is one catalog lookup, lyrics mode one bounded inference).
- The sync token is stable for the life of a session. It exists only
  in the database and in the sync agent's assignment; it is never
  sent to a client.
- Database tables have indexes for the hot lookups but no foreign
  keys; referential checks (song belongs to this party, player
  belongs to this party, etc.) are enforced in every action.
