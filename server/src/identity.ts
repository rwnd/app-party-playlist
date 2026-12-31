import type { Ctx } from "@hatch/space-sdk";
import type { SessionRow } from "./party";

// ---------------------------------------------------------------------------
// Identity and authorization.
//
// The verified viewer (ctx.viewer) is the only source of host rights.
// A guest token is a per-profile device credential for the honor-code
// profile system: it lets a device act as the profile it created or
// opened with a direct profile code, and it never grants host rights.
//
// Rules that keep that safe:
// - A view-only collaborator cannot escalate to writing by presenting
//   a guest token; their verified role wins.
// - A local non-owner viewer cannot use a guest token either.
// - No viewer at all (a task this space spawned, a helper agent) is
//   NOT the owner. The Spotify sync agent authenticates with the
//   per-session sync token instead (see requireSyncAccess). Scheduled
//   runs and the owner's own Muse arrive as a local viewer with
//   isOwner set, so host actions and auto-sync keep working.
// ---------------------------------------------------------------------------

export type Identity = { key: string; isOwner: boolean; canWrite: boolean };

// Client-generated device tokens are UUIDs; accept that shape (and
// similar URL-safe tokens) but nothing short enough to guess.
const GUEST_TOKEN_RE = /^[A-Za-z0-9_-]{16,80}$/;
export const GUEST_TOKEN_PATTERN = GUEST_TOKEN_RE.source;

export function isValidGuestToken(token: string | undefined): token is string {
  return typeof token === "string" && GUEST_TOKEN_RE.test(token);
}

export function identityOf(ctx: Ctx, guestToken?: string): Identity | null {
  const v = ctx.viewer;

  // A connection the owner's Muse is acting for keeps that connection's
  // verified identity; a guest token must never override it.
  if (v?.source === "local" && v.onBehalfOf) {
    return {
      key: `muse:${v.onBehalfOf.museId}`,
      isOwner: false,
      canWrite: v.onBehalfOf.role !== "view",
    };
  }
  // View-only collaborators stay view-only, guest token or not.
  if (v?.source === "peer" && v.role === "view") {
    return { key: `muse:${v.museId}`, isOwner: false, canWrite: false };
  }
  // A local viewer who is not the owner gets no write access here.
  if (v?.source === "local" && !v.isOwner) {
    return { key: "local-nonowner", isOwner: false, canWrite: false };
  }

  // Honor-code profiles: tapping a name (shared-device mode), creating
  // a profile, or opening one with its direct code binds that profile
  // to this device token, so several people can play from one phone
  // and anyone can pick up their profile on a new phone. The host
  // profile itself can only be claimed by the verified owner (checked
  // in the actions, which never accept a guest token as host proof).
  if (isValidGuestToken(guestToken)) {
    return { key: `guest:${guestToken}`, isOwner: false, canWrite: true };
  }

  if (v?.source === "peer") {
    return { key: `muse:${v.museId}`, isOwner: false, canWrite: v.role !== "view" };
  }
  if (v?.source === "cloudflare") {
    return v.isOwner
      ? { key: "owner", isOwner: true, canWrite: true }
      : { key: `share:${v.shareId}`, isOwner: false, canWrite: true };
  }
  if (v?.source === "local") {
    // Only the owner reaches here (non-owners returned above). This
    // covers the owner on the page, their Muse acting for them, and
    // scheduled runs.
    return { key: "owner", isOwner: true, canWrite: true };
  }
  // No viewer: a spawned task or helper. Not the owner; sync callbacks
  // must present the session sync token.
  return null;
}

export function requireOwner(ctx: Ctx): Identity {
  const id = identityOf(ctx);
  if (!id?.isOwner) throw new Error("Only the host can do that.");
  return id;
}

export function isOwnerViewer(ctx: Ctx): boolean {
  return identityOf(ctx)?.isOwner === true;
}

// Constant-time string comparison for bearer-style tokens, so response
// timing doesn't leak how much of a guessed token was right.
export function timingSafeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// Sync callbacks run in a spawned agent task with no viewer; the
// per-session token in the agent's assignment validates them. It is
// never returned to clients. The verified owner may also call these.
export function requireSyncAccess(
  ctx: Ctx,
  session: SessionRow,
  syncToken?: string,
): void {
  if (isOwnerViewer(ctx)) return;
  if (
    syncToken &&
    session.syncToken &&
    timingSafeEqual(syncToken, session.syncToken)
  ) {
    return;
  }
  throw new Error("Only the host can do that.");
}
