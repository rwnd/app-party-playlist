import { describe, expect, test } from "bun:test";
import type { Ctx } from "@hatch/space-sdk";
import { formatDirectCode, newDirectToken, newPartyCode } from "./codes";
import { identityOf, isValidGuestToken, timingSafeEqual } from "./identity";
import { cleanDisplayName } from "./party";
import {
  canonicalPlaylistUrl,
  isSpotifyTrackUri,
  playlistIdFromUri,
  playlistIdFromUrl,
} from "./spotify-sync";

function ctxWith(viewer: unknown): Ctx {
  return { viewer } as Ctx;
}

const UUID = "123e4567-e89b-12d3-a456-426614174000";

describe("identityOf", () => {
  test("no viewer is never the owner", () => {
    expect(identityOf(ctxWith(undefined))).toBeNull();
    expect(identityOf(ctxWith(undefined), UUID)?.isOwner).toBe(false);
  });

  test("owner viewer is the owner; guest token plays as a profile", () => {
    const owner = { source: "local", authenticated: true, isOwner: true };
    expect(identityOf(ctxWith(owner))?.isOwner).toBe(true);
    const asGuest = identityOf(ctxWith(owner), UUID);
    expect(asGuest?.isOwner).toBe(false);
    expect(asGuest?.key).toBe(`guest:${UUID}`);
  });

  test("view-only peer cannot escalate with a guest token", () => {
    const viewer = {
      source: "peer",
      authenticated: true,
      museId: "m1",
      role: "view",
      isOwner: false,
    };
    const id = identityOf(ctxWith(viewer), UUID);
    expect(id?.canWrite).toBe(false);
    expect(id?.key).toBe("muse:m1");
  });

  test("local non-owner cannot write with a guest token", () => {
    const viewer = { source: "local", authenticated: true, isOwner: false };
    expect(identityOf(ctxWith(viewer), UUID)?.canWrite).toBe(false);
  });

  test("on-behalf-of identity wins over a guest token", () => {
    const viewer = {
      source: "local",
      authenticated: true,
      isOwner: false,
      delegate: "agent",
      onBehalfOf: { source: "peer", museId: "m2", role: "use" },
    };
    const id = identityOf(ctxWith(viewer), UUID);
    expect(id?.key).toBe("muse:m2");
    expect(id?.isOwner).toBe(false);
  });

  test("short or malformed guest tokens are ignored", () => {
    expect(isValidGuestToken("short")).toBe(false);
    expect(isValidGuestToken("has spaces in it........")).toBe(false);
    expect(isValidGuestToken(UUID)).toBe(true);
    const owner = { source: "local", authenticated: true, isOwner: true };
    expect(identityOf(ctxWith(owner), "short")?.isOwner).toBe(true);
  });
});

describe("timingSafeEqual", () => {
  test("matches only identical strings", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
  });
});

describe("codes", () => {
  test("party codes are 6 unambiguous characters", () => {
    for (let i = 0; i < 50; i++) {
      expect(newPartyCode()).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });

  test("direct profile codes are 12 characters, grouped by 4", () => {
    const token = newDirectToken();
    expect(token).toHaveLength(12);
    expect(formatDirectCode(token)).toMatch(/^.{4}-.{4}-.{4}$/);
  });
});

describe("cleanDisplayName", () => {
  test("strips control and bidi characters, collapses whitespace", () => {
    expect(cleanDisplayName("  Ada\u202E  Lovelace\u0007 ")).toBe("Ada Lovelace");
    expect(cleanDisplayName("\u200B\uFEFF")).toBe("");
  });
});

describe("spotify identifiers", () => {
  test("playlist URI and URL parse to the same id", () => {
    const id = "37i9dQZF1DXcBWIGoYBM5M";
    expect(playlistIdFromUri(`spotify:playlist:${id}`)).toBe(id);
    expect(playlistIdFromUrl(`https://open.spotify.com/playlist/${id}?si=abc`)).toBe(id);
    expect(canonicalPlaylistUrl(id)).toBe(`https://open.spotify.com/playlist/${id}`);
  });

  test("arbitrary URLs and URIs are rejected", () => {
    expect(playlistIdFromUrl("https://evil.example/playlist/37i9dQZF1DXcBWIGoYBM5M")).toBeNull();
    expect(playlistIdFromUrl("javascript:alert(1)")).toBeNull();
    expect(playlistIdFromUri("spotify:track:37i9dQZF1DXcBWIGoYBM5M")).toBeNull();
    expect(isSpotifyTrackUri("spotify:track:4uLU6hMCjMI75M1A2tKUQC")).toBe(true);
    expect(isSpotifyTrackUri("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")).toBe(false);
  });
});
