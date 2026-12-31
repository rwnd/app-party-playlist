import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, useSpaceViewer } from "@hatch/space-sdk/client";
import {
  ArrowLeft,
  Check,
  Crown,
  Eye,
  EyeOff,
  ListMusic,
  Music2,
  Pause,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  SkipForward,
  Sparkles,
  Trash2,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { PHASE_LABEL, fmtDuration, todayLocal } from "./format";
import {
  deviceParties,
  deviceProfile,
  loadProfiles,
  saveName,
  storedName,
  tokenForPlayer,
  upsertProfile,
  type Profile,
} from "./profiles";
import type { SearchResult, Session, Song } from "./types";

const FIELDS = actionFields<typeof Actions>();

export function App() {
  const viewer = useSpaceViewer();
  const [code, setCode] = useState<string | null>(null);
  const [leftParty, setLeftParty] = useState(false);
  void viewer;
  // Direct entry: opening the space (e.g. after scanning the join QR and
  // opening Playlist Party) lands straight in the active party — no code
  // to enter. The profile picker is the first thing there.
  const home = useQuery({ queryKey: ["home"], queryFn: () => api.getHome({}) });
  const activeCode = home.data?.activeCode ?? null;
  useEffect(() => {
    if (!code && !leftParty && activeCode) setCode(activeCode);
  }, [code, leftParty, activeCode]);
  return (
    <div className="h-dvh-safe overflow-y-auto text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {code ? (
        <SessionView
          code={code}
          onBack={() => {
            setLeftParty(true);
            setCode(null);
          }}
        />
      ) : home.isPending && !leftParty ? (
        <p className="pt-24 text-center text-[var(--dim)]">Loading party…</p>
      ) : (
        <HomeView
          onOpen={(next) => {
            setLeftParty(false);
            setCode(next);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Home: host a party, join with a code, reopen past parties.
// ---------------------------------------------------------------------------

function HomeView({ onOpen }: { onOpen: (code: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(storedName());
  const [joinCode, setJoinCode] = useState("");
  const [songsPerPlayer, setSongsPerPlayer] = useState(3);
  const [spotify, setSpotify] = useState(true);
  const [notice, setNotice] = useState("");

  const home = useQuery({
    queryKey: ["home"],
    queryFn: () => api.getHome({}),
  });

  const create = useMutation({
    mutationFn: () =>
      api.createSession({
        name: name.trim(),
        songsPerPlayer,
        spotifyEnabled: spotify,
        dateLocal: todayLocal(),
      }),
    onSuccess: ({ code }) => {
      saveName(name.trim());
      upsertProfile(code, { name: name.trim(), token: null, isAdmin: true });
      void queryClient.invalidateQueries({ queryKey: ["home"] });
      onOpen(code);
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't create the party."),
  });

  const join = useMutation({
    mutationFn: async () => {
      const code = joinCode.trim().toUpperCase();
      const existing = loadProfiles(code).find(
        (x) => x.name.toLowerCase() === name.trim().toLowerCase() && x.token !== null,
      );
      const token =
        existing?.token ?? deviceProfile(code)?.token ?? crypto.randomUUID();
      const res = await api.joinSession({ code, name: name.trim(), guestToken: token });
      return { ...res, token };
    },
    onSuccess: ({ code, token, isAdmin, created, playerId }) => {
      saveName(name.trim());
      upsertProfile(code, {
        name: name.trim(),
        token: isAdmin ? null : token,
        isAdmin,
        playerId,
        createdOnDevice: created,
      });
      void queryClient.invalidateQueries({ queryKey: ["home"] });
      onOpen(code);
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : "Couldn't join that party."),
  });

  const needName = () => {
    if (!name.trim()) {
      setNotice("Put your name first — that's who people will guess.");
      return true;
    }
    return false;
  };

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-32">
      <header className="pt-10 pb-2 text-center">
        <p className="font-display text-sm font-bold tracking-[0.3em] text-[var(--lime)] uppercase">
          Whose song is this?
        </p>
        <h1 className="font-display mt-2 text-5xl leading-[0.95] font-extrabold uppercase sm:text-6xl">
          Playlist
          <br />
          <span className="text-[var(--accent)]">Party</span>
        </h1>
        <p className="mx-auto mt-4 max-w-md text-base text-[var(--dim)]">
          Everyone secretly adds songs to one shuffled Spotify playlist. When a song
          plays, guess who added it.
        </p>
      </header>

      <div className="mt-6">
        <label htmlFor="player-name" className="text-sm font-semibold text-[var(--dim)]">
          Your name
        </label>
        <input
          id="player-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Aravind"
          {...FIELDS.joinSession.name}
          className="mt-1 w-full rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-lg outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
      </div>

      {notice && (
        <p role="status" className="mt-3 rounded-[var(--radius)] bg-[var(--surface-2)] px-4 py-3 text-sm">
          {notice}
        </p>
      )}

      <section aria-label="Join a party" className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-5">
        <h2 className="font-display text-xl font-bold uppercase">Join with a code</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Usually you land straight in the active party when you open this space —
          the code is only needed for an older party.
        </p>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (needName()) return;
            if (joinCode.trim().length < 4) {
              setNotice("Enter the 6-character party code.");
              return;
            }
            setNotice("");
            join.mutate();
          }}
        >
          <input
            aria-label="Party code"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
            placeholder="CODE"
            {...FIELDS.joinSession.code}
            autoCapitalize="characters"
            className="font-display min-w-0 flex-1 rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-center text-2xl font-extrabold tracking-[0.25em] uppercase outline-none placeholder:text-[var(--dim)] focus:border-[var(--lime)]"
          />
          <button
            type="submit"
            disabled={join.isPending}
            className="font-display rounded-[var(--radius)] bg-[var(--lime)] px-5 text-lg font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
          >
            {join.isPending ? "Joining…" : "Join"}
          </button>
        </form>
      </section>

      {home.data?.isOwner && (
        <section aria-label="Host a party" className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-5">
          <h2 className="font-display text-xl font-bold uppercase">Host a party</h2>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
            <label className="flex items-center gap-2 text-sm">
              Songs each
              <select
                aria-label="Songs per player"
                value={songsPerPlayer}
                onChange={(e) => setSongsPerPlayer(Number(e.target.value))}
                className="rounded-lg border-2 border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-base"
              >
                {[1, 2, 3, 4, 5, 8, 10].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={spotify}
                onChange={(e) => setSpotify(e.target.checked)}
                className="h-5 w-5 accent-[#ff2e88]"
              />
              Create Spotify playlist
            </label>
          </div>
          <button
            type="button"
            disabled={create.isPending}
            onClick={() => {
              if (needName()) return;
              setNotice("");
              create.mutate();
            }}
            className="font-display mt-4 w-full rounded-[var(--radius)] bg-[var(--accent)] px-5 py-3 text-lg font-extrabold text-[var(--on-accent)] uppercase disabled:opacity-50"
          >
            {create.isPending ? "Creating…" : "Create party"}
          </button>
          <p className="mt-3 text-sm text-[var(--dim)]">
            Friends land straight in the party when they open this space and
            create their profile — no code to enter. Each device then opens
            only its own profile, unless you turn on shared-device mode in
            host controls so everyone can pick a profile or add new ones.
            You also get two QR codes — one for
            friends to join the game, one for whoever plays the songs on
            Bluetooth. Spotify Free is enough to
            build the playlist; if the person playing has Premium, there are no ads.
          </p>
        </section>
      )}

      {home.isPending && <p className="mt-6 text-center text-[var(--dim)]">Loading…</p>}
      {home.error && (
        <p role="status" className="mt-6 text-center text-[var(--dim)]">
          Couldn't load your parties.{" "}
          <button type="button" className="underline" onClick={() => void home.refetch()}>
            Retry
          </button>
        </p>
      )}

      {deviceParties().length > 0 && (
        <section aria-label="Parties on this device" className="mt-8">
          <h2 className="font-display text-xl font-bold uppercase">On this device</h2>
          <ul className="mt-3 space-y-2">
            {deviceParties().map((d) => (
              <li key={d.code}>
                <button
                  type="button"
                  onClick={() => onOpen(d.code)}
                  className="flex w-full items-center justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-left"
                >
                  <span className="font-display text-lg font-extrabold tracking-widest">{d.code}</span>
                  <span className="truncate text-sm text-[var(--dim)]">{d.names.join(" · ")}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {home.data && home.data.sessions.length > 0 && (
        <section aria-label="Your parties" className="mt-8">
          <h2 className="font-display text-xl font-bold uppercase">Your parties</h2>
          <ul className="mt-3 space-y-2">
            {home.data.sessions.map((s) => (
              <li key={s.code}>
                <button
                  type="button"
                  onClick={() => onOpen(s.code)}
                  className="flex w-full items-center justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-left"
                >
                  <span>
                    <span className="font-display text-lg font-extrabold tracking-widest">
                      {s.code}
                    </span>
                    <span className="ml-2 text-sm text-[var(--dim)]">
                      {s.dateLocal} · {PHASE_LABEL[s.phase]}
                      {s.isAdmin ? " · you host" : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-3 text-sm text-[var(--dim)]">
                    <span className="flex items-center gap-1">
                      <Users size={16} aria-hidden /> {s.playerCount}
                    </span>
                    <span className="flex items-center gap-1">
                      <Music2 size={16} aria-hidden /> {s.songCount}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

function SessionView({ code, onBack }: { code: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  // Profile access logic:
  // - direct profile QR/code from the host -> that profile opens here
  // - profile created (or opened) on this device -> it opens here
  // - shared-device mode on -> everyone sees the picker and can pick
  //   a profile or add a new person
  // - otherwise other people's profiles can't be opened on this device
  const [token, setToken] = useState<string | undefined>(undefined);
  const [chosen, setChosen] = useState(false);
  const [addingPerson, setAddingPerson] = useState(false);
  const autoOpened = useRef(false);
  const session = useQuery({
    queryKey: ["session", code, token ?? "host"],
    queryFn: () => api.getSession({ code, guestToken: token }),
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["session", code] });
    void queryClient.invalidateQueries({ queryKey: ["home"] });
  };
  const fail = (e: unknown) =>
    setNotice(e instanceof Error ? e.message : "Something went wrong. Try again.");

  const data = session.data;

  const claim = useMutation({
    mutationFn: async (player: Session["players"][number]) => {
      if (player.isAdmin) {
        const res = await api.claimProfile({ code, playerId: player.playerId });
        return { ...res, token: undefined as string | undefined };
      }
      const profileToken = tokenForPlayer(code, player.playerId, player.name);
      const res = await api.claimProfile({
        code,
        playerId: player.playerId,
        guestToken: profileToken,
      });
      return { ...res, token: profileToken as string | undefined };
    },
    onSuccess: ({ name, playerId, isAdmin, token: profileToken }) => {
      upsertProfile(code, {
        name,
        token: profileToken ?? null,
        isAdmin,
        playerId,
      });
      saveName(name);
      setToken(profileToken);
      setChosen(true);
      setAddingPerson(false);
      setNotice("");
      invalidate();
    },
    onError: fail,
  });

  const joinedAs = (profile: Profile) => {
    upsertProfile(code, profile);
    setToken(profile.token ?? undefined);
    setChosen(true);
    setAddingPerson(false);
    setNotice("");
    invalidate();
  };

  const switchPerson = () => {
    setChosen(false);
    setToken(undefined);
    setAddingPerson(false);
    setNotice("");
  };

  const stored = deviceProfile(code);
  // Outside shared-device mode, open this device's own profile (or the
  // host profile on the host's device) straight away — no picker.
  useEffect(() => {
    if (!data || chosen || autoOpened.current || data.sharedDevice) return;
    if (stored) {
      autoOpened.current = true;
      setToken(stored.token ?? undefined);
      setChosen(true);
    } else if (data.viewerIsOwner && data.me?.isAdmin) {
      autoOpened.current = true;
      setChosen(true);
    }
  }, [data, chosen, stored]);

  const picking = !!data && !chosen && data.phase !== "finished";
  const people = data ? [...data.players].sort((a, b) => a.playerId - b.playerId) : [];

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-32">
      <div className="flex items-center justify-between gap-2 pt-4">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1 text-sm font-semibold"
        >
          <ArrowLeft size={16} aria-hidden /> Parties
        </button>
        {data && (
          <p className="text-sm text-[var(--dim)]">
            {data.playerCount} players · {data.totalSongs} songs ·{" "}
            {data.unplayedCount} left
          </p>
        )}
      </div>

      {session.isPending && <p className="mt-10 text-center text-[var(--dim)]">Loading party…</p>}
      {session.error && (
        <div className="mt-10 text-center">
          <p role="status" className="text-[var(--dim)]">
            {session.error instanceof Error ? session.error.message : "Couldn't load this party."}
          </p>
          <button
            type="button"
            className="mt-3 rounded-full bg-[var(--surface)] px-4 py-2 font-semibold"
            onClick={() => void session.refetch()}
          >
            Retry
          </button>
        </div>
      )}

      {data && (
        <>
          <header className="mt-4 text-center">
            <p className="text-sm font-semibold tracking-widest text-[var(--dim)] uppercase">
              Party code
            </p>
            <h1 className="font-display text-6xl font-extrabold tracking-[0.12em]">{data.code}</h1>
            <p className="mt-1">
              <span className="font-display inline-block -rotate-2 rounded-md bg-[var(--lime)] px-3 py-1 text-sm font-extrabold text-[var(--on-lime)] uppercase">
                {PHASE_LABEL[data.phase]}
              </span>
            </p>
          </header>

          {notice && (
            <p role="status" className="mt-4 rounded-[var(--radius)] bg-[var(--surface-2)] px-4 py-3 text-sm">
              {notice}
            </p>
          )}

          {picking && !data.sharedDevice && (stored || data.viewerIsOwner) ? (
            <p className="mt-10 text-center text-[var(--dim)]">Opening your profile…</p>
          ) : picking && !data.sharedDevice ? (
            <section aria-label="Create your profile" className="pop-in mt-6">
              <h2 className="font-display text-center text-4xl font-extrabold uppercase">
                Create your profile
              </h2>
              <p className="mx-auto mt-2 max-w-md text-center text-[var(--dim)]">
                This device will open only your profile. You can't open other
                people's profiles here — if you already have one, open it with
                the profile QR/code your host gave you.
              </p>
              <JoinCard
                code={code}
                heading="Your profile"
                sharedDevice={false}
                onJoined={joinedAs}
                onError={fail}
              />
              <OpenProfileCard code={code} onOpened={joinedAs} onError={fail} />
            </section>
          ) : picking ? (
            <section aria-label="Choose your profile" className="pop-in mt-6">
              <h2 className="font-display text-center text-4xl font-extrabold uppercase">
                Who are you?
              </h2>
              <p className="mx-auto mt-2 max-w-md text-center text-[var(--dim)]">
                Shared-device mode is on: tap your name to add songs and guess
                as yourself, or add a new person. Songs already added stay
                hidden until you choose to show them.
              </p>
              <div className="mt-5 grid grid-cols-2 gap-3">
                {people.map((player) => {
                  const hostLocked = player.isAdmin && !data.viewerIsOwner;
                  return (
                    <button
                      key={player.playerId}
                      type="button"
                      disabled={claim.isPending || hostLocked}
                      aria-label={
                        hostLocked
                          ? `${player.name}, host`
                          : `Play as ${player.name}`
                      }
                      onClick={() => claim.mutate(player)}
                      className="font-display min-h-20 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-4 text-center disabled:opacity-60"
                    >
                      <span className="block text-2xl leading-tight font-extrabold break-words uppercase">
                        {player.name}
                      </span>
                      <span className="mt-1 block text-sm font-semibold text-[var(--dim)]">
                        {player.isAdmin ? "host · " : ""}
                        {player.songCount} of {player.songAllowance} songs
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-expanded={addingPerson}
                  onClick={() => setAddingPerson((v) => !v)}
                  className="font-display flex min-h-20 flex-col items-center justify-center gap-1 rounded-[var(--radius)] bg-[var(--lime)] px-3 py-4 text-center text-[var(--on-lime)]"
                >
                  <Plus size={28} aria-hidden />
                  <span className="text-2xl leading-tight font-extrabold uppercase">
                    New person
                  </span>
                </button>
              </div>
              {addingPerson && (
                <JoinCard
                  code={code}
                  heading="New person"
                  sharedDevice
                  onJoined={joinedAs}
                  onError={fail}
                />
              )}
            </section>
          ) : (
            <>
              {!data.me && data.phase !== "finished" && (
                <section aria-label="Profile can't be opened" className="pop-in mt-6">
                  <h2 className="font-display text-center text-3xl font-extrabold uppercase">
                    Can't open that profile
                  </h2>
                  <p className="mx-auto mt-2 max-w-md text-center text-[var(--dim)]">
                    This device's profile was opened somewhere else, and other
                    people's profiles can't be opened here. Open yours with
                    the profile QR/code your host gave you.
                  </p>
                  <OpenProfileCard code={code} onOpened={joinedAs} onError={fail} />
                </section>
              )}

              {data.me && data.phase !== "finished" && (
                <section
                  aria-label="Your profile"
                  className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
                >
                  <p className="font-display text-lg font-extrabold uppercase">
                    Playing as <span className="text-[var(--lime)]">{data.me.name}</span>
                    {data.me.isAdmin ? " · host" : ""}
                  </p>
                  {data.sharedDevice ? (
                    <button
                      type="button"
                      onClick={switchPerson}
                      className="flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold"
                    >
                      <Users size={16} aria-hidden /> Switch person
                    </button>
                  ) : data.viewerIsOwner && !data.me.isAdmin ? (
                    <button
                      type="button"
                      onClick={() => {
                        const host = loadProfiles(code).find((x) => x.token === null);
                        if (host) upsertProfile(code, host);
                        setToken(undefined);
                        setNotice("");
                        invalidate();
                      }}
                      className="flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold"
                    >
                      <Crown size={16} aria-hidden /> Back to host
                    </button>
                  ) : (
                    <span className="text-sm text-[var(--dim)]">
                      This device opens only your profile
                    </span>
                  )}
                </section>
              )}

              {data.phase === "finished" && <WinnerBanner data={data} />}

              {data.me?.isAdmin && (
                <AdminPanel
                  data={data}
                  invalidate={invalidate}
                  onError={fail}
                  setNotice={setNotice}
                  onOpenProfile={joinedAs}
                />
              )}

              {data.currentRound && (
                <RoundCard data={data} token={token} invalidate={invalidate} onError={fail} />
              )}

              {data.me && data.phase !== "finished" && <RulesCard data={data} />}

              {data.me && data.phase !== "finished" && (
                <AddSong
                  key={data.me.playerId}
                  data={data}
                  token={token}
                  invalidate={invalidate}
                  onError={fail}
                  setNotice={setNotice}
                />
              )}

              <Scoreboard data={data} />

              {data.pastRounds.length > 0 && (
                <section aria-label="Songs revealed" className="mt-8">
                  <h2 className="font-display text-xl font-bold uppercase">Revealed</h2>
                  <ul className="mt-3 space-y-2">
                    {data.pastRounds.map((r) => (
                      <li
                        key={r.song.submissionId}
                        className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2"
                      >
                        <Artwork url={r.song.artworkUrl} title={r.song.title} size={44} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold">{r.song.title}</p>
                          <p className="truncate text-sm text-[var(--dim)]">
                            {r.song.artist} · added by{" "}
                            <span className="font-semibold text-[var(--lime)]">{r.ownerName}</span>
                          </p>
                        </div>
                        <p className="text-right text-xs text-[var(--dim)]">
                          {r.correctGuesserNames.length > 0
                            ? `Guessed by ${r.correctGuesserNames.join(", ")}`
                            : "Nobody guessed"}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <p className="mt-8 text-center text-sm text-[var(--dim)]">
                +2 for a correct guess · +2 to the song's owner if nobody gets it · songs
                stay secret until the reveal
              </p>
            </>
          )}
        </>
      )}
    </main>
  );
}

function WinnerBanner({ data }: { data: Session }) {
  const top = data.winner;
  if (!top || top.score === 0) return null;
  return (
    <section className="pop-in mt-6 rounded-[var(--radius)] bg-[var(--lime)] p-5 text-center text-[var(--on-lime)]">
      <Crown className="mx-auto" size={32} aria-hidden />
      <p className="font-display mt-1 text-3xl font-extrabold uppercase">{top.name} wins</p>
      <p className="font-semibold">{top.score} points</p>
      {data.spotifyPlaylistUrl && (
        <a
          href={data.spotifyPlaylistUrl}
          target="_blank"
          rel="noreferrer"
          className="font-display mt-3 inline-block rounded-full bg-[var(--on-lime)] px-4 py-2 font-extrabold text-[var(--lime)] uppercase"
        >
          Open the playlist
        </a>
      )}
    </section>
  );
}

function JoinCard({
  code,
  heading,
  sharedDevice,
  onJoined,
  onError,
}: {
  code: string;
  heading?: string;
  sharedDevice?: boolean;
  onJoined: (profile: Profile) => void;
  onError: (e: unknown) => void;
}) {
  const [name, setName] = useState(heading ? "" : storedName());
  const join = useMutation({
    mutationFn: async () => {
      const existing = loadProfiles(code).find(
        (x) => x.name.toLowerCase() === name.trim().toLowerCase() && x.token !== null,
      );
      const token =
        existing?.token ??
        (sharedDevice ? crypto.randomUUID() : (deviceProfile(code)?.token ?? crypto.randomUUID()));
      const res = await api.joinSession({ code, name: name.trim(), guestToken: token });
      return { ...res, token };
    },
    onSuccess: ({ token, isAdmin, playerId, created }) => {
      saveName(name.trim());
      onJoined({
        name: name.trim(),
        token: isAdmin ? null : token,
        isAdmin,
        playerId,
        createdOnDevice: created,
      });
    },
    onError,
  });
  return (
    <section aria-label="Join this party" className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-5">
      <h2 className="font-display text-xl font-bold uppercase">{heading ?? "You're in — almost"}</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {sharedDevice
          ? "Add your name — then search and add your songs. If your name is already in the party, this picks that profile back up."
          : "Add your name — this profile is created on this device, and this device will open only it. Then search and add your songs."}
      </p>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (name.trim()) join.mutate();
        }}
      >
        <input
          aria-label="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          {...FIELDS.joinSession.name}
          className="min-w-0 flex-1 rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-lg outline-none placeholder:text-[var(--dim)] focus:border-[var(--lime)]"
        />
        <button
          type="submit"
          disabled={join.isPending || !name.trim()}
          className="font-display rounded-[var(--radius)] bg-[var(--lime)] px-5 text-lg font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
        >
          Join
        </button>
      </form>
    </section>
  );
}

// Direct profile QR/code from the host: opens exactly that profile on
// this device, shared-device mode or not.
function OpenProfileCard({
  code,
  onOpened,
  onError,
}: {
  code: string;
  onOpened: (profile: Profile) => void;
  onError: (e: unknown) => void;
}) {
  const [profileCode, setProfileCode] = useState("");
  const open = useMutation({
    mutationFn: async () => {
      const token = deviceProfile(code)?.token ?? crypto.randomUUID();
      const res = await api.openProfileWithCode({
        code,
        profileCode: profileCode.trim(),
        guestToken: token,
      });
      return { ...res, token };
    },
    onSuccess: ({ token, playerId, name }) => {
      saveName(name);
      onOpened({ name, token, isAdmin: false, playerId, createdOnDevice: false });
    },
    onError,
  });
  return (
    <section aria-label="Open my profile" className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-5">
      <h2 className="font-display flex items-center gap-2 text-xl font-bold uppercase">
        <QrCode size={20} aria-hidden className="text-[var(--lime)]" /> Open my profile
      </h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Already have a profile? Scan your profile QR from the host and paste
        its text here, or type the code shown under it.
      </p>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (profileCode.trim().length >= 4) open.mutate();
        }}
      >
        <input
          aria-label="Profile code"
          value={profileCode}
          onChange={(e) => setProfileCode(e.target.value)}
          placeholder="Profile code"
          {...FIELDS.openProfileWithCode.profileCode}
          autoCapitalize="characters"
          className="font-display min-w-0 flex-1 rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-center text-lg font-extrabold tracking-[0.2em] uppercase outline-none placeholder:text-[var(--dim)] focus:border-[var(--lime)]"
        />
        <button
          type="submit"
          disabled={open.isPending || profileCode.trim().length < 4}
          className="font-display rounded-[var(--radius)] bg-[var(--lime)] px-5 text-lg font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
        >
          {open.isPending ? "Opening…" : "Open"}
        </button>
      </form>
    </section>
  );
}

function Artwork({ url, title, size }: { url: string | null; title: string; size: number }) {
  if (!url) {
    return (
      <span
        aria-hidden
        className="flex shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-[var(--dim)]"
        style={{ width: size, height: size }}
      >
        <Music2 size={Math.round(size * 0.45)} />
      </span>
    );
  }
  return (
    <img
      src={url}
      alt={`Album artwork for ${title}`}
      width={size}
      height={size}
      className="shrink-0 rounded-lg object-cover"
      style={{ width: size, height: size }}
    />
  );
}

function PreviewButton({ url, title }: { url: string | null; title: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => () => audioRef.current?.pause(), []);
  if (!url) return null;
  return (
    <>
      <button
        type="button"
        aria-label={playing ? `Pause preview of ${title}` : `Play preview of ${title}`}
        onClick={() => {
          const audio = audioRef.current;
          if (!audio) return;
          if (playing) {
            audio.pause();
            setPlaying(false);
          } else {
            void audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
          }
        }}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--lime)] text-[var(--on-lime)]"
      >
        {playing ? <Pause size={20} aria-hidden /> : <Play size={20} aria-hidden />}
      </button>
      <audio
        ref={audioRef}
        src={url}
        preload="none"
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Host controls: two QR codes, Spotify sync, phase, now-playing picker.
// ---------------------------------------------------------------------------

function syncMessage(data: Session): string {
  if (!data.spotifyEnabled) return "Spotify playlist is off for this party.";
  if (data.syncStatus === "syncing")
    return data.spotifyPlaylistUrl
      ? "Adding new songs to Spotify…"
      : "Creating your Spotify playlist… this can take a minute.";
  if (data.syncStatus === "error") {
    if (data.syncError === "not_connected")
      return "Spotify isn't connected, so the playlist can't be created yet. Connect Spotify in Muse settings, then tap Sync now.";
    if (data.syncError === "public_playlist")
      return "The playlist is public, so new songs can't be added to it. Make it private in Spotify, tap Sync now, then flip it public again for the person playing.";
    return `Spotify sync hit a problem${data.syncError ? `: ${data.syncError}` : ""}. Tap Sync now to retry.`;
  }
  if (data.spotifyPlaylistUrl)
    return data.syncPendingCount > 0
      ? `${data.syncPendingCount} song${data.syncPendingCount === 1 ? "" : "s"} waiting to sync.`
      : "Playlist is up to date on Spotify.";
  return "Spotify playlist will appear here once created.";
}

function AdminPanel({
  data,
  invalidate,
  onError,
  setNotice,
  onOpenProfile,
}: {
  data: Session;
  invalidate: () => void;
  onError: (e: unknown) => void;
  setNotice: (s: string) => void;
  onOpenProfile: (profile: Profile) => void;
}) {
  const [showQr, setShowQr] = useState(data.phase === "lobby");
  const [filter, setFilter] = useState("");
  const code = data.code;

  // Parties created before direct entry still carry the old "enter this
  // code" QR; regenerate it once so the QR sends people straight in.
  const refreshQr = useMutation({
    mutationFn: () => api.refreshJoinQr({ code }),
    onSuccess: (r) => {
      if (r.changed) invalidate();
    },
    onError: () => undefined,
  });
  const refreshQrMutate = refreshQr.mutate;
  useEffect(() => {
    refreshQrMutate();
  }, [refreshQrMutate]);

  // Backfill direct profile QR/codes for people who joined before
  // profile links existed.
  const ensureLinks = useMutation({
    mutationFn: () => api.ensureProfileLinks({ code }),
    onSuccess: (r) => {
      if (r.changed) invalidate();
    },
    onError: () => undefined,
  });
  const ensureLinksMutate = ensureLinks.mutate;
  useEffect(() => {
    ensureLinksMutate();
  }, [ensureLinksMutate]);

  const setShared = useMutation({
    mutationFn: (sharedDevice: boolean) => api.setSharedDevice({ code, sharedDevice }),
    onSuccess: (r) => {
      setNotice(
        r.sharedDevice
          ? "Shared-device mode is on — everyone can now see profiles, pick one, or add a new person on any device."
          : "Shared-device mode is off — each device now opens only the profile created or opened there. Other profiles need their direct QR/code from you.",
      );
      invalidate();
    },
    onError,
  });
  const setAutoSync = useMutation({
    mutationFn: (autoSync: boolean) => api.setAutoSync({ code, autoSync }),
    onSuccess: (r) => {
      setNotice(
        r.autoSync
          ? "Auto-sync is on — Spotify syncs every 2 minutes while this session is active."
          : "Auto-sync is off — use Sync now to push songs to Spotify.",
      );
      invalidate();
    },
    onError,
  });
  const setActive = useMutation({
    mutationFn: (isActive: boolean) => api.setSessionActive({ code, isActive }),
    onSuccess: (r) => {
      setNotice(
        r.isActive
          ? "Session marked active. It auto-marks inactive after 3 hours without activity."
          : "Session marked inactive — auto-sync is paused until there's activity or you mark it active.",
      );
      invalidate();
    },
    onError,
  });
  const [linkFor, setLinkFor] = useState<number | null>(null);
  const openHere = useMutation({
    mutationFn: async (player: Session["players"][number]) => {
      const token = crypto.randomUUID();
      const res = await api.openProfileWithCode({
        code,
        profileCode: player.directCode ?? "",
        guestToken: token,
      });
      return { ...res, token };
    },
    onSuccess: ({ token, playerId, name }) => {
      onOpenProfile({ name, token, isAdmin: false, playerId, createdOnDevice: false });
    },
    onError,
  });

  const setPhase = useMutation({
    mutationFn: (phase: Session["phase"]) => api.setPhase({ code, phase }),
    onSuccess: invalidate,
    onError,
  });
  const sync = useMutation({
    mutationFn: () => api.requestSpotifySync({ code }),
    onSuccess: () => {
      setNotice("Syncing to Spotify — new songs will land in the playlist shortly.");
      invalidate();
    },
    onError,
  });
  const startRound = useMutation({
    mutationFn: (submissionId: number) => api.startRound({ code, submissionId }),
    onSuccess: invalidate,
    onError,
  });
  const skip = useMutation({
    mutationFn: (submissionId: number) => api.skipSong({ code, submissionId }),
    onSuccess: invalidate,
    onError,
  });
  const reveal = useMutation({
    mutationFn: () => api.revealRound({ code }),
    onSuccess: invalidate,
    onError,
  });

  const guessing = data.currentRound?.status === "guessing";
  const [confirmRemoveId, setConfirmRemoveId] = useState<number | null>(null);
  const [showAdders, setShowAdders] = useState(false);
  const unplayed = data.adminSongs.filter(
    (s) =>
      !s.removed &&
      !s.played &&
      s.submissionId !== data.currentRound?.song.submissionId,
  );
  const picker = unplayed.filter((s) =>
    `${s.title} ${s.artist}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const removeSong = useMutation({
    mutationFn: (submissionId: number) => api.removeSongAdmin({ code, submissionId }),
    onSuccess: (r) => {
      setConfirmRemoveId(null);
      const who = showAdders ? r.ownerName : "That person";
      setNotice(
        `Removed. ${who}'s counter is back to ${r.ownerSongCount} of ${r.ownerAllowance}, so they can add another song.` +
          (r.spotifyRemovalNeeded
            ? " The Spotify playlist is being rebuilt without it — the play QR/link will switch to the new playlist."
            : ""),
      );
      invalidate();
    },
    onError,
  });
  const setAllowance = useMutation({
    mutationFn: (args: { playerId: number; extraSongs: number }) =>
      api.setPlayerAllowance({ code, ...args }),
    onSuccess: (r) => {
      setNotice(`${r.name} can now add up to ${r.songAllowance} songs.`);
      invalidate();
    },
    onError,
  });
  const confirmRemoval = useMutation({
    mutationFn: (submissionId: number) =>
      api.confirmSpotifyRemoval({ code, submissionId }),
    onSuccess: invalidate,
    onError,
  });

  return (
    <section aria-label="Host controls" className="mt-6 rounded-[var(--radius)] border-2 border-dashed border-[var(--border)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-extrabold uppercase">Host controls</h2>
        <button
          type="button"
          onClick={() => setShowQr((v) => !v)}
          aria-expanded={showQr}
          className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1 text-sm font-semibold"
        >
          <QrCode size={16} aria-hidden /> {showQr ? "Hide QR codes" : "Show QR codes"}
        </button>
      </div>

      <div className="mt-4 flex items-start justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
        <div>
          <p className="font-display font-extrabold uppercase">Shared device</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.sharedDevice
              ? "On: everyone can see all profiles, pick one, or add a new person on any device — good for one phone passed around."
              : "Off: each device opens only the profile created there (or opened with its direct QR/code from you). Nobody can pick someone else's profile."}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={data.sharedDevice}
          aria-label="Shared device mode"
          disabled={setShared.isPending}
          onClick={() => setShared.mutate(!data.sharedDevice)}
          className={`relative h-9 w-16 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
            data.sharedDevice ? "bg-[var(--lime)]" : "bg-[var(--surface-2)]"
          }`}
        >
          <span
            aria-hidden
            className={`absolute top-1 h-7 w-7 rounded-full bg-white transition-all ${
              data.sharedDevice ? "left-8" : "left-1"
            }`}
          />
        </button>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="flex items-start justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
          <div>
            <p className="font-display font-extrabold uppercase">Auto-sync Spotify</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {data.autoSync
                ? "On: syncs every 2 minutes while the session is active."
                : "Off: songs sync when added, or when you tap Sync now."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data.autoSync}
            aria-label="Auto-sync Spotify every 2 minutes"
            disabled={setAutoSync.isPending}
            onClick={() => setAutoSync.mutate(!data.autoSync)}
            className={`relative h-9 w-16 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              data.autoSync ? "bg-[var(--lime)]" : "bg-[var(--surface-2)]"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-1 h-7 w-7 rounded-full bg-white transition-all ${
                data.autoSync ? "left-8" : "left-1"
              }`}
            />
          </button>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
          <div>
            <p className="font-display font-extrabold uppercase">Session active</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {data.isActive
                ? `Active · last activity ${new Date(data.lastActivityAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Auto-inactive after 3 hours idle.`
                : "Inactive: auto-sync paused. Any party activity reactivates it."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={data.isActive}
            aria-label="Session active"
            disabled={setActive.isPending}
            onClick={() => setActive.mutate(!data.isActive)}
            className={`relative h-9 w-16 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              data.isActive ? "bg-[var(--lime)]" : "bg-[var(--surface-2)]"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-1 h-7 w-7 rounded-full bg-white transition-all ${
                data.isActive ? "left-8" : "left-1"
              }`}
            />
          </button>
        </div>
      </div>

      {showQr && (
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-[var(--radius)] bg-[var(--surface)] p-3 text-center">
            <p className="font-display font-extrabold uppercase">1 · Join game</p>
            {data.joinQrUrl ? (
              <img
                src={data.joinQrUrl}
                alt={`QR code to join party ${data.code} directly`}
                className="mx-auto mt-2 w-full max-w-[180px] rounded-lg bg-white p-1"
              />
            ) : (
              <p className="font-display mt-4 text-3xl font-extrabold tracking-widest">{data.code}</p>
            )}
            <p className="mt-2 text-xs text-[var(--dim)]">
              Share this space with friends (Can use) first. Then scanning this
              and opening Playlist Party lands them straight in party{" "}
              <strong className="text-[var(--text)]">{data.code}</strong> — no code
              to enter.{" "}
              {data.sharedDevice
                ? "They tap their name or add themselves."
                : "They create their profile, and their device opens only it."}
            </p>
          </div>
          <div className="rounded-[var(--radius)] bg-[var(--surface)] p-3 text-center">
            <p className="font-display font-extrabold uppercase">2 · Play songs</p>
            {data.playlistQrUrl ? (
              <img
                src={data.playlistQrUrl}
                alt="QR code linking to the Spotify playlist"
                className="mx-auto mt-2 w-full max-w-[180px] rounded-lg bg-white p-1"
              />
            ) : (
              <div className="mx-auto mt-2 flex aspect-square w-full max-w-[180px] items-center justify-center rounded-lg bg-[var(--surface-2)] px-3 text-sm text-[var(--dim)]">
                {data.spotifyEnabled ? "Playlist QR appears once Spotify sync creates it." : "Spotify is off."}
              </div>
            )}
            <p className="mt-2 text-xs text-[var(--dim)]">
              For whoever's on Bluetooth: open, hit shuffle, play. Premium = no ads.
            </p>
            {data.spotifyPlaylistUrl && (
              <a
                href={data.spotifyPlaylistUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-sm font-semibold text-[var(--lime)] underline"
              >
                Open playlist
              </a>
            )}
          </div>
        </div>
      )}

      <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
        <p className="flex items-start gap-2 text-sm">
          <ListMusic size={18} aria-hidden className="mt-0.5 shrink-0 text-[var(--lime)]" />
          <span>{syncMessage(data)}</span>
        </p>
        {data.syncNotFound.length > 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Not found on Spotify (still in the game): {data.syncNotFound.join("; ")}
          </p>
        )}
        {data.spotifyEnabled && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            While songs are being added the playlist stays private so sync keeps
            working. Before someone else plays it, open it in Spotify and make it
            public — then their QR works.
          </p>
        )}
        {data.spotifyEnabled && (
          <button
            type="button"
            disabled={sync.isPending}
            onClick={() => sync.mutate()}
            className="mt-3 flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold disabled:opacity-50"
          >
            <RefreshCw size={16} aria-hidden /> Sync now
          </button>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {data.phase === "lobby" && (
          <button
            type="button"
            disabled={setPhase.isPending || data.totalSongs === 0}
            onClick={() => setPhase.mutate("playing")}
            className="font-display rounded-full bg-[var(--accent)] px-5 py-2 font-extrabold text-[var(--on-accent)] uppercase disabled:opacity-50"
          >
            Start guessing
          </button>
        )}
        {data.phase === "playing" && !guessing && (
          <button
            type="button"
            disabled={setPhase.isPending}
            onClick={() => setPhase.mutate("finished")}
            className="font-display rounded-full bg-[var(--accent)] px-5 py-2 font-extrabold text-[var(--on-accent)] uppercase disabled:opacity-50"
          >
            Finish party
          </button>
        )}
        {data.phase === "finished" && (
          <button
            type="button"
            disabled={setPhase.isPending}
            onClick={() => setPhase.mutate("lobby")}
            className="font-display rounded-full bg-[var(--surface)] px-5 py-2 font-extrabold uppercase disabled:opacity-50"
          >
            Reopen party
          </button>
        )}
        {guessing && (
          <button
            type="button"
            disabled={reveal.isPending}
            onClick={() => reveal.mutate()}
            className="font-display flex items-center gap-1 rounded-full bg-[var(--lime)] px-5 py-2 font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
          >
            <Eye size={18} aria-hidden /> Reveal who added it
          </button>
        )}
      </div>

      {data.phase !== "finished" && !guessing && unplayed.length > 0 && (
        <div className="mt-5">
          <h3 className="font-display font-bold uppercase">
            {data.currentRound?.status === "revealed" ? "Next song playing?" : "Song now playing?"}
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            When a song starts on the speaker, tap it here and everyone guesses who
            added it. Spotify slipped in a song nobody added? Just skip it there.
          </p>
          {unplayed.length > 6 && (
            <input
              aria-label="Filter songs"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by title or artist"
              className="mt-2 w-full rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--bg)] px-3 py-2 outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
            />
          )}
          <ul className="mt-2 space-y-2">
            {picker.map((s) => (
              <li
                key={s.submissionId}
                className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2"
              >
                <Artwork url={s.artworkUrl} title={s.title} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{s.title}</p>
                  <p className="truncate text-sm text-[var(--dim)]">{s.artist}</p>
                </div>
                <button
                  type="button"
                  aria-label={`Mark ${s.title} as now playing`}
                  disabled={startRound.isPending}
                  onClick={() => startRound.mutate(s.submissionId)}
                  className="font-display shrink-0 rounded-full bg-[var(--lime)] px-3 py-1 text-sm font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
                >
                  Playing
                </button>
                <button
                  type="button"
                  aria-label={`Skip ${s.title}`}
                  disabled={skip.isPending}
                  onClick={() => skip.mutate(s.submissionId)}
                  className="shrink-0 rounded-full bg-[var(--surface-2)] p-2 disabled:opacity-50"
                >
                  <SkipForward size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {picker.length === 0 && (
            <p className="mt-2 text-sm text-[var(--dim)]">No unplayed song matches that filter.</p>
          )}
        </div>
      )}

      <div className="mt-5">
        <h3 className="font-display font-bold uppercase">People &amp; song counters</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Deleting a song frees that person's slot straight away. To let someone
          add more than the usual {data.songsPerPlayer}, bump their counter here.
          Each person also has a direct profile QR/code — hand it to them and
          their device opens exactly their profile, shared-device mode or not.
        </p>
        <ul className="mt-2 space-y-2">
          {[...data.players]
            .sort((a, b) => a.playerId - b.playerId)
            .map((player) => (
              <li
                key={player.playerId}
                className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-32 flex-1">
                  <span className="font-semibold break-words">{player.name}</span>
                  {player.isAdmin && (
                    <span className="ml-2 text-xs font-bold text-[var(--accent)] uppercase">host</span>
                  )}
                  <span className="block text-sm whitespace-nowrap text-[var(--dim)]">
                    {player.songCount} of {player.songAllowance} songs
                    {player.extraSongs > 0 ? ` (+${player.extraSongs} extra allowed)` : ""}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={`Allow ${player.name} one more song`}
                  disabled={setAllowance.isPending || player.extraSongs >= 20}
                  onClick={() =>
                    setAllowance.mutate({
                      playerId: player.playerId,
                      extraSongs: player.extraSongs + 1,
                    })
                  }
                  className="rounded-full bg-[var(--lime)] px-3 py-1 text-sm font-bold text-[var(--on-lime)] disabled:opacity-50"
                >
                  +1 song
                </button>
                <button
                  type="button"
                  aria-label={`Allow ${player.name} three more songs`}
                  disabled={setAllowance.isPending || player.extraSongs >= 18}
                  onClick={() =>
                    setAllowance.mutate({
                      playerId: player.playerId,
                      extraSongs: player.extraSongs + 3,
                    })
                  }
                  className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-sm font-bold disabled:opacity-50"
                >
                  +3
                </button>
                {player.extraSongs > 0 && (
                  <button
                    type="button"
                    aria-label={`Reset ${player.name} to the standard song counter`}
                    disabled={setAllowance.isPending}
                    onClick={() =>
                      setAllowance.mutate({ playerId: player.playerId, extraSongs: 0 })
                    }
                    className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-sm font-bold disabled:opacity-50"
                  >
                    Reset
                  </button>
                )}
                {!player.isAdmin && (
                  <button
                    type="button"
                    aria-expanded={linkFor === player.playerId}
                    aria-label={`Profile QR and link for ${player.name}`}
                    onClick={() =>
                      setLinkFor((v) => (v === player.playerId ? null : player.playerId))
                    }
                    className="flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-3 py-1 text-sm font-bold"
                  >
                    <QrCode size={14} aria-hidden /> Profile link
                  </button>
                )}
                </div>
                {!player.isAdmin && linkFor === player.playerId && (
                  <div className="mt-3 rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-center">
                    {player.profileQrUrl ? (
                      <img
                        src={player.profileQrUrl}
                        alt={`Direct profile QR code for ${player.name}`}
                        className="mx-auto w-full max-w-[180px] rounded-lg bg-white p-1"
                      />
                    ) : (
                      <p className="text-sm text-[var(--dim)]">Generating profile QR…</p>
                    )}
                    <p className="font-display mt-2 text-2xl font-extrabold tracking-[0.2em]">
                      {player.directCode ?? "…"}
                    </p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--dim)]">
                      {player.name} scans this (or types the code under
                      "Open my profile") and their device opens exactly their
                      profile — even with shared-device mode off.
                    </p>
                    <div className="mt-2 flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        aria-label={`Copy profile code for ${player.name}`}
                        disabled={!player.directCode}
                        onClick={() => {
                          if (!player.directCode) return;
                          void navigator.clipboard
                            ?.writeText(player.directCode)
                            .then(() =>
                              setNotice(`Profile code for ${player.name} copied — send it to them.`),
                            )
                            .catch(() =>
                              setNotice(`Profile code for ${player.name}: ${player.directCode}`),
                            );
                        }}
                        className="rounded-full bg-[var(--lime)] px-3 py-1 text-sm font-bold text-[var(--on-lime)] disabled:opacity-50"
                      >
                        Copy code
                      </button>
                      <button
                        type="button"
                        aria-label={`Open ${player.name}'s profile on this device`}
                        disabled={!player.directCode || openHere.isPending}
                        onClick={() => openHere.mutate(player)}
                        className="rounded-full bg-[var(--bg)] px-3 py-1 text-sm font-bold disabled:opacity-50"
                      >
                        Open on this device
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
        </ul>
      </div>

      <div className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display font-bold uppercase">All songs · only you see this</h3>
          <button
            type="button"
            aria-pressed={showAdders}
            onClick={() => setShowAdders((v) => !v)}
            className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1 text-sm font-semibold"
          >
            {showAdders ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            {showAdders ? "Hide who added" : "Show who added"}
          </button>
        </div>
        {data.adminSongs.length === 0 ? (
          <p className="mt-1 text-sm text-[var(--dim)]">No songs yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {data.adminSongs.map((s) => (
              <li
                key={s.submissionId}
                className={`rounded-[var(--radius)] px-3 py-2 ${
                  s.removed ? "bg-[var(--surface-2)] opacity-80" : "bg-[var(--surface)]"
                }`}
              >
                <div className="flex items-center gap-3">
                  <Artwork url={s.artworkUrl} title={s.title} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{s.title}</p>
                    <p className="truncate text-sm text-[var(--dim)]">
                      {s.artist} · added by{" "}
                      {showAdders ? (
                        <span className="font-semibold text-[var(--lime)]">{s.ownerName}</span>
                      ) : (
                        <span aria-label="hidden">•••</span>
                      )}
                      {s.alsoPickedBy.length > 0
                        ? showAdders
                          ? ` · also picked by ${s.alsoPickedBy.join(", ")} (one Spotify copy)`
                          : ` · duplicate pick ×${s.alsoPickedBy.length + 1} (one Spotify copy)`
                        : ""}
                      {s.played ? " · played" : ""}
                      {s.syncState === "synced" ? " · on Spotify" : ""}
                      {s.syncState === "pending" ? " · syncing…" : ""}
                      {s.syncState === "not_found" ? " · not on Spotify" : ""}
                      {s.syncState === "error" ? " · sync failed" : ""}
                    </p>
                  </div>
                  {!s.removed &&
                    (confirmRemoveId === s.submissionId ? (
                      <span className="flex shrink-0 gap-1">
                        <button
                          type="button"
                          aria-label={`Confirm removing ${s.title}`}
                          disabled={removeSong.isPending}
                          onClick={() => removeSong.mutate(s.submissionId)}
                          className="rounded-full bg-[var(--accent)] px-3 py-1 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          aria-label="Keep song"
                          onClick={() => setConfirmRemoveId(null)}
                          className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-sm font-bold"
                        >
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Remove ${s.title} from the party`}
                        onClick={() => setConfirmRemoveId(s.submissionId)}
                        className="shrink-0 rounded-full bg-[var(--surface-2)] p-2"
                      >
                        <Trash2 size={16} aria-hidden />
                      </button>
                    ))}
                </div>
                {s.removed && s.syncState === "remove_pending" && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-[var(--dim)]">
                      Removed from the party. The Spotify playlist is being rebuilt
                      without it and the play QR/link will switch over. If that
                      stalls, remove it in Spotify yourself (long-press the song →
                      Remove from playlist), then confirm:
                    </span>
                    <button
                      type="button"
                      aria-label={`Confirm ${s.title} removed from Spotify`}
                      disabled={confirmRemoval.isPending}
                      onClick={() => confirmRemoval.mutate(s.submissionId)}
                      className="rounded-full bg-[var(--lime)] px-3 py-1 font-bold text-[var(--on-lime)] disabled:opacity-50"
                    >
                      Done in Spotify
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Guessing round
// ---------------------------------------------------------------------------

function RoundCard({
  data,
  token,
  invalidate,
  onError,
}: {
  data: Session;
  token?: string;
  invalidate: () => void;
  onError: (e: unknown) => void;
}) {
  const round = data.currentRound;
  const guess = useMutation({
    mutationFn: (guessedPlayerId: number) =>
      api.submitGuess({ code: data.code, guestToken: token, guessedPlayerId }),
    onSuccess: invalidate,
    onError,
  });
  if (!round) return null;
  const song = round.song;

  return (
    <section aria-label="Now playing" className="pop-in mt-6 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)]">
      <div className="flex items-center gap-4 p-4">
        <Artwork url={song.artworkUrl} title={song.title} size={96} />
        <div className="min-w-0">
          <p className="font-display text-sm font-extrabold tracking-widest text-[var(--accent)] uppercase">
            {round.status === "guessing" ? "Now playing" : "That was…"}
          </p>
          <h2 className="font-display truncate text-2xl leading-tight font-extrabold">{song.title}</h2>
          <p className="truncate text-[var(--dim)]">
            {song.artist}
            {song.album ? ` · ${song.album}` : ""}
          </p>
        </div>
      </div>

      {round.status === "guessing" && (
        <div className="px-4 pb-4">
          {round.mySongPlaying ? (
            <p className="rounded-[var(--radius)] bg-[var(--surface-2)] px-4 py-3 text-center font-semibold">
              It's your song. Act casual. {round.guessCount}{" "}
              {round.guessCount === 1 ? "guess" : "guesses"} in so far.
            </p>
          ) : data.me ? (
            <>
              <p className="font-display text-lg font-bold uppercase">Who added this?</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {round.guessOptions
                  .filter((p) => p.playerId !== data.me?.playerId)
                  .map((p) => {
                    const selected = round.myGuessPlayerId === p.playerId;
                    return (
                      <button
                        key={p.playerId}
                        type="button"
                        aria-pressed={selected}
                        disabled={guess.isPending}
                        onClick={() => guess.mutate(p.playerId)}
                        className={`font-display flex items-center justify-center gap-1 rounded-[var(--radius)] px-3 py-3 text-lg font-extrabold break-words uppercase disabled:opacity-60 ${
                          selected
                            ? "bg-[var(--lime)] text-[var(--on-lime)]"
                            : "bg-[var(--surface-2)]"
                        }`}
                      >
                        {selected && <Check size={18} aria-hidden />}
                        {p.name}
                      </button>
                    );
                  })}
              </div>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {round.myGuessPlayerId
                  ? "Guess locked in — tap someone else to change it before the reveal."
                  : `${round.guessCount} ${round.guessCount === 1 ? "guess" : "guesses"} in. Tap a name.`}
              </p>
            </>
          ) : (
            <p className="text-center text-[var(--dim)]">Join above to guess.</p>
          )}
        </div>
      )}

      {round.status === "revealed" && round.reveal && (
        <div className="px-4 pb-4 text-center">
          <p className="font-display text-3xl font-extrabold uppercase">
            <span className="text-[var(--lime)]">{round.reveal.ownerName}</span> added it
          </p>
          <p className="mt-1 text-[var(--dim)]">
            {round.reveal.correctGuesserNames.length > 0
              ? `Guessed right by ${round.reveal.correctGuesserNames.join(", ")} (+2 each)`
              : round.reveal.ownerFooledEveryone
                ? `Nobody guessed — ${round.reveal.ownerName} fooled everyone (+2)`
                : "Nobody guessed it."}
          </p>
        </div>
      )}
    </section>
  );
}

// Rules: read once, then collapse. Open by default on first visit on
// this device, remembered after that.
function RulesCard({ data }: { data: Session }) {
  const [open, setOpen] = useState(
    () => localStorage.getItem("pp-rules-seen") !== "1",
  );
  const cap = data.me?.songAllowance ?? data.songsPerPlayer;
  return (
    <section aria-label="How to play" className="mt-6 rounded-[var(--radius)] bg-[var(--surface)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (!next) localStorage.setItem("pp-rules-seen", "1");
        }}
        className="font-display flex w-full items-center justify-between px-4 py-3 text-left text-lg font-extrabold uppercase"
      >
        How to play
        <span aria-hidden className="text-[var(--lime)]">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <ol className="list-decimal space-y-2 px-8 pb-4 text-[15px] leading-relaxed">
          <li>
            <strong>Add {cap} song{cap === 1 ? "" : "s"} secretly</strong> below —
            search by song, artist, album or lyrics, then confirm "Is this the
            one?". Nobody sees who added what.
          </li>
          <li>
            Your songs land in one Spotify playlist. The host (or whoever is on
            Bluetooth) plays it on <strong>shuffle</strong>.
          </li>
          <li>
            When a song plays, <strong>guess who added it</strong>. Correct guess:
            +2 points. If nobody gets it, the person who added it gets +2.
          </li>
          <li>
            Picked the same song as someone else? Both picks count in the game,
            but only <strong>one copy</strong> goes into the Spotify playlist.
          </li>
          <li>
            Songs you already added stay hidden until you tap Show — and you can
            remove one to swap it before it plays.
          </li>
          <li>
            {data.sharedDevice
              ? "Shared-device mode is on: tap Switch person to hand this device to someone else."
              : "This device opens only your profile. Other people's profiles can't be opened here."}
          </li>
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Add a song: search, confirm, secretly in.
// ---------------------------------------------------------------------------

function AddSong({
  data,
  token,
  invalidate,
  onError,
  setNotice,
}: {
  data: Session;
  token?: string;
  invalidate: () => void;
  onError: (e: unknown) => void;
  setNotice: (s: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"catalog" | "lyrics">("catalog");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [viaLyrics, setViaLyrics] = useState(false);
  const [confirming, setConfirming] = useState<SearchResult | null>(null);
  // Songs already added stay hidden by default — if someone taps the
  // wrong profile, they don't see that person's picks. Honor code.
  const [showMine, setShowMine] = useState(false);

  const mine = data.me?.songsSubmitted ?? 0;
  const cap = data.me?.songAllowance ?? data.songsPerPlayer;
  const full = mine >= cap;

  const search = useMutation({
    mutationFn: () =>
      api.searchSongs({ code: data.code, guestToken: token, query: query.trim(), mode }),
    onSuccess: (r) => {
      setResults(r.results);
      setViaLyrics(r.viaLyrics);
    },
    onError,
  });

  const submit = useMutation({
    mutationFn: (t: SearchResult) =>
      api.submitSong({ code: data.code, guestToken: token, trackId: t.trackId }),
    onSuccess: (_r, t) => {
      setConfirming(null);
      setResults(null);
      setQuery("");
      setNotice(`"${t.title}" is in — secretly. It'll land in the Spotify playlist shortly.`);
      invalidate();
    },
    onError,
  });

  const remove = useMutation({
    mutationFn: (submissionId: number) =>
      api.removeMySong({ code: data.code, guestToken: token, submissionId }),
    onSuccess: (r) => {
      setNotice(
        r.spotifyRemovalNeeded
          ? "Removed — your slot is free again, and the Spotify playlist is being rebuilt without it."
          : "Removed — your slot is free again.",
      );
      invalidate();
    },
    onError,
  });

  return (
    <section aria-label="Add your songs" className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="font-display text-2xl font-extrabold uppercase">
          Pick your songs
        </h2>
        <p
          aria-label={`${mine} of ${cap} songs added`}
          className="font-display text-3xl leading-none font-extrabold"
        >
          <span className="text-[var(--lime)]">{mine}</span>
          <span className="text-[var(--dim)]"> of {cap}</span>
          <span className="ml-2 align-middle text-sm font-bold tracking-wide text-[var(--dim)] uppercase">
            added
          </span>
        </p>
      </div>
      <div aria-hidden className="mt-2 flex gap-1">
        {Array.from({ length: cap }).map((_, i) => (
          <span
            key={i}
            className={`h-2 flex-1 rounded-full ${i < mine ? "bg-[var(--lime)]" : "bg-[var(--surface-2)]"}`}
          />
        ))}
      </div>

      {data.mySongs.length > 0 && (
        <button
          type="button"
          aria-pressed={showMine}
          aria-expanded={showMine}
          onClick={() => setShowMine((v) => !v)}
          className="mt-3 flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold"
        >
          {showMine ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          {showMine
            ? "Hide songs you already added"
            : `Show songs you already added (${data.mySongs.length})`}
        </button>
      )}
      {showMine && data.mySongs.length > 0 && (
        <ul className="mt-3 space-y-2">
          {data.mySongs.map((s: Song) => (
            <li
              key={s.submissionId}
              className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface-2)] px-3 py-2"
            >
              <Artwork url={s.artworkUrl} title={s.title} size={40} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{s.title}</p>
                <p className="truncate text-sm text-[var(--dim)]">
                  {s.artist}
                  {s.played ? " · played" : ""}
                  {s.syncState === "not_found" ? " · not on Spotify" : ""}
                </p>
              </div>
              {!s.played && (
                <button
                  type="button"
                  aria-label={`Remove ${s.title}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(s.submissionId)}
                  className="shrink-0 rounded-full bg-[var(--bg)] p-2 disabled:opacity-50"
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {full ? (
        <p className="mt-3 text-sm text-[var(--dim)]">
          You've added all {cap}. Show your songs above to remove one and swap, or
          ask the host to allow you more.
        </p>
      ) : (
        <>
          <div className="mt-4 flex gap-2" role="group" aria-label="Search type">
            <button
              type="button"
              aria-pressed={mode === "catalog"}
              onClick={() => setMode("catalog")}
              className={`font-display rounded-full px-4 py-1 font-bold uppercase ${
                mode === "catalog" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-2)]"
              }`}
            >
              Song / artist / album
            </button>
            <button
              type="button"
              aria-pressed={mode === "lyrics"}
              onClick={() => setMode("lyrics")}
              className={`font-display rounded-full px-4 py-1 font-bold uppercase ${
                mode === "lyrics" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-2)]"
              }`}
            >
              Lyrics
            </button>
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (query.trim().length >= 2) search.mutate();
            }}
          >
            <input
              aria-label={mode === "lyrics" ? "Lyrics you remember" : "Search songs"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === "lyrics"
                  ? "Type the line you remember…"
                  : "Song, artist or album…"
              }
              {...FIELDS.searchSongs.query}
              className="min-w-0 flex-1 rounded-[var(--radius)] border-2 border-[var(--border)] bg-[var(--bg)] px-4 py-3 outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={search.isPending || query.trim().length < 2}
              className="font-display flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 font-extrabold text-[var(--on-accent)] uppercase disabled:opacity-50"
            >
              <Search size={18} aria-hidden />
              {search.isPending ? "…" : "Find"}
            </button>
          </form>

          {results !== null && (
            <div className="mt-3">
              {viaLyrics && results.length > 0 && (
                <p className="flex items-center gap-1 text-sm text-[var(--lime)]">
                  <Sparkles size={16} aria-hidden /> Matched from those lyrics — check it's the one.
                </p>
              )}
              {results.length === 0 ? (
                <p className="text-sm text-[var(--dim)]">
                  No matches. Try the artist's name too, or switch to Lyrics and type
                  the hook line.
                </p>
              ) : (
                <ul className="space-y-2">
                  {results.map((t) => (
                    <li key={t.trackId}>
                      <button
                        type="button"
                        onClick={() => setConfirming(t)}
                        aria-label={`Choose ${t.title} by ${t.artist}`}
                        className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--surface-2)] px-3 py-2 text-left"
                      >
                        <Artwork url={t.artworkUrl} title={t.title} size={48} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">
                            {t.title}
                            {t.explicit ? " [E]" : ""}
                          </span>
                          <span className="block truncate text-sm text-[var(--dim)]">
                            {t.artist}
                            {t.album ? ` · ${t.album}` : ""}
                            {t.durationMs ? ` · ${fmtDuration(t.durationMs)}` : ""}
                          </span>
                        </span>
                        <Plus size={20} aria-hidden className="shrink-0 text-[var(--lime)]" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {confirming && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Confirm ${confirming.title}`}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
        >
          <div className="pop-in w-full max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5 pb-safe">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-xl font-extrabold uppercase">Is this the one?</h3>
              <button
                type="button"
                aria-label="Cancel"
                onClick={() => setConfirming(null)}
                className="rounded-full bg-[var(--surface-2)] p-2"
              >
                <X size={18} aria-hidden />
              </button>
            </div>
            <div className="mt-3 flex items-center gap-4">
              <Artwork url={confirming.artworkUrl} title={confirming.title} size={96} />
              <div className="min-w-0">
                <p className="font-display text-2xl leading-tight font-extrabold">{confirming.title}</p>
                <p className="text-[var(--dim)]">{confirming.artist}</p>
                {confirming.album && <p className="truncate text-sm text-[var(--dim)]">{confirming.album}</p>}
                {confirming.durationMs && (
                  <p className="text-sm text-[var(--dim)]">{fmtDuration(confirming.durationMs)}</p>
                )}
              </div>
            </div>
            <div className="mt-4 flex items-center gap-3">
              <PreviewButton url={confirming.previewUrl} title={confirming.title} />
              {confirming.previewUrl && <p className="text-sm text-[var(--dim)]">30-second preview</p>}
            </div>
            <button
              type="button"
              disabled={submit.isPending}
              onClick={() => submit.mutate(confirming)}
              className="font-display mt-4 w-full rounded-[var(--radius)] bg-[var(--lime)] px-5 py-3 text-lg font-extrabold text-[var(--on-lime)] uppercase disabled:opacity-50"
            >
              {submit.isPending ? "Adding…" : "Yes — add it secretly"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="mt-2 w-full rounded-[var(--radius)] bg-[var(--surface-2)] px-5 py-3 font-bold"
            >
              Not this one
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Scoreboard({ data }: { data: Session }) {
  return (
    <section aria-label="Players and scores" className="mt-8">
      <h2 className="font-display flex items-center gap-2 text-xl font-extrabold uppercase">
        <Trophy size={20} aria-hidden className="text-[var(--lime)]" /> Scoreboard
      </h2>
      <ol className="mt-3 space-y-2">
        {data.players.map((p, i) => (
          <li
            key={p.playerId}
            className={`flex items-center gap-3 rounded-[var(--radius)] px-4 py-3 ${
              data.me?.playerId === p.playerId ? "bg-[var(--surface-2)]" : "bg-[var(--surface)]"
            }`}
          >
            <span className="font-display w-6 text-lg font-extrabold text-[var(--dim)]">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate font-semibold">
              {p.name}
              {p.isAdmin && <span className="ml-2 text-xs font-bold text-[var(--accent)] uppercase">host</span>}
              {data.me?.playerId === p.playerId && (
                <span className="ml-2 text-xs font-bold text-[var(--lime)] uppercase">you</span>
              )}
            </span>
            <span className="flex items-center gap-1 text-sm text-[var(--dim)]">
              <Music2 size={14} aria-hidden /> {p.songCount}/{p.songAllowance}
            </span>
            <span className="font-display text-xl font-extrabold">{p.score}</span>
          </li>
        ))}
      </ol>
      {!data.sharedDevice && !data.me?.isAdmin && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Shared-device mode is off, so other people's profiles are hidden
          here. You'll still see everyone's names when guessing a song.
        </p>
      )}
    </section>
  );
}
