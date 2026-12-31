// ---------------------------------------------------------------------------
// Device profiles, stored in localStorage.
//
// Shared-device profiles: everyone who joined on this device keeps a
// profile (own identity token) per party, so a refresh keeps them all
// and people can tap their name to play. The host profile has token
// null (the verified owner identity — no token can stand in for it).
//
// Stored data is validated on read: localStorage is writable by
// anything running on the page, so malformed entries are dropped
// rather than trusted.
// ---------------------------------------------------------------------------

export type Profile = {
  name: string;
  token: string | null;
  isAdmin?: boolean;
  playerId?: number;
  createdOnDevice?: boolean;
};

function isProfile(value: unknown): value is Profile {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.name === "string" &&
    p.name.length > 0 &&
    p.name.length <= 80 &&
    (p.token === null ||
      (typeof p.token === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(p.token)))
  );
}

export function loadProfiles(code: string): Profile[] {
  try {
    const raw = localStorage.getItem(`pp-profiles-${code}`);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isProfile) : [];
  } catch {
    return [];
  }
}

function saveProfiles(code: string, profiles: Profile[]) {
  localStorage.setItem(`pp-profiles-${code}`, JSON.stringify(profiles));
}

function saveActive(code: string, idx: number) {
  localStorage.setItem(`pp-active-${code}`, String(idx));
}

export function upsertProfile(code: string, profile: Profile): number {
  const profiles = loadProfiles(code);
  const existing = profiles.findIndex(
    (x) =>
      (profile.token !== null && x.token === profile.token) ||
      (profile.token === null && x.token === null),
  );
  if (existing >= 0) {
    profiles[existing] = { ...profiles[existing], ...profile };
    saveProfiles(code, profiles);
    saveActive(code, existing);
    return existing;
  }
  profiles.push(profile);
  saveProfiles(code, profiles);
  saveActive(code, profiles.length - 1);
  return profiles.length - 1;
}

// The single profile this device opens outside shared-device mode:
// the active stored profile (created here, or opened here with its
// direct profile QR/code).
export function deviceProfile(code: string): Profile | null {
  const profiles = loadProfiles(code);
  if (profiles.length === 0) return null;
  const idx = Number(localStorage.getItem(`pp-active-${code}`) ?? 0);
  return profiles[idx] ?? profiles[0] ?? null;
}

export function tokenForPlayer(code: string, playerId: number, name: string): string {
  const profiles = loadProfiles(code);
  const known = profiles.find(
    (x) =>
      x.token !== null &&
      (x.playerId === playerId || x.name.toLowerCase() === name.toLowerCase()),
  );
  return known?.token ?? crypto.randomUUID();
}

export function deviceParties(): { code: string; names: string[] }[] {
  const out: { code: string; names: string[] }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith("pp-profiles-")) continue;
    const code = key.slice("pp-profiles-".length);
    const profiles = loadProfiles(code);
    if (profiles.length > 0) out.push({ code, names: profiles.map((x) => x.name) });
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

export function storedName(): string {
  return localStorage.getItem("playlist-party-name") ?? "";
}

export function saveName(name: string) {
  localStorage.setItem("playlist-party-name", name);
}
