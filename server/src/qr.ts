import type { Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { DIRECT_TOKEN_LENGTH, formatDirectCode, newDirectToken } from "./codes";
import type { PlayerRow, SessionRow } from "./party";
import * as schema from "./schema";

// ---------------------------------------------------------------------------
// QR codes are generated locally (join codes and profile codes never
// leave the artifact for a third-party QR service) and the PNG bytes
// are owned in blob storage; clients render blob URLs.
// ---------------------------------------------------------------------------

export async function makeQr(
  ctx: Ctx,
  key: string,
  payload: string,
): Promise<string | null> {
  try {
    const png = await QRCode.toBuffer(payload, {
      width: 512,
      margin: 2,
      errorCorrectionLevel: "M",
    });
    await ctx.blobs.put(key, png, { contentType: "image/png" });
    return key;
  } catch {
    return null;
  }
}

export async function blobUrl(ctx: Ctx, key: string | null): Promise<string | null> {
  if (!key) return null;
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

// Gives a player their direct profile link (code + QR) if they don't
// have one yet, and upgrades short legacy codes to the current length
// (regenerating the QR so the old code stops working). The QR carries
// instructions plus the code, since the shell owns sharing and exposes
// no deep link into the space; entering (or pasting) the code in the
// app opens exactly that profile.
export async function ensureProfileLink(
  ctx: Ctx,
  session: SessionRow,
  player: PlayerRow,
): Promise<PlayerRow> {
  if (player.isAdmin === 1) return player;
  const db = ctx.db<typeof schema>();
  let current = player;
  const needsToken =
    !current.directToken || current.directToken.length < DIRECT_TOKEN_LENGTH;
  if (needsToken) {
    let token = newDirectToken();
    for (let i = 0; i < 8; i++) {
      const [clash] = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.directToken, token))
        .limit(1);
      if (!clash) break;
      token = newDirectToken();
      if (i === 7) throw new Error("Couldn't create a profile code. Try again.");
    }
    await db
      .update(schema.players)
      .set({ directToken: token, profileQrKey: null })
      .where(eq(schema.players.id, current.id));
    current = { ...current, directToken: token, profileQrKey: null };
  }
  if (!current.profileQrKey && current.directToken) {
    const key = await makeQr(
      ctx,
      `qr/profile-${session.code}-${current.id}.png`,
      `Playlist Party profile\nParty ${session.code} · ${current.name}\nOpen the Playlist Party space in Muse, tap "Open my profile" and enter this code: ${formatDirectCode(current.directToken)}`,
    );
    if (key) {
      await db
        .update(schema.players)
        .set({ profileQrKey: key })
        .where(eq(schema.players.id, current.id));
      current = { ...current, profileQrKey: key };
    }
  }
  return current;
}
