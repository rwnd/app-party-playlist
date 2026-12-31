// ---------------------------------------------------------------------------
// Human-typable codes, generated without modulo bias.
//
// The alphabet drops look-alike characters (0/O, 1/I/L) so codes survive
// being read aloud or typed from a QR caption. Bytes are rejection
// sampled: values at or above the largest multiple of the alphabet
// size are discarded, so every character is equally likely.
// ---------------------------------------------------------------------------

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 characters

function randomCode(length: number): string {
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let out = "";
  while (out.length < length) {
    const bytes = new Uint8Array(length - out.length);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= limit) continue;
      out += CODE_ALPHABET[b % CODE_ALPHABET.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** Party join code, e.g. "K7QX2M" (~30 bits; joining also needs space access). */
export function newPartyCode(): string {
  return randomCode(6);
}

/**
 * Direct profile code token. 12 characters from a 31-symbol alphabet is
 * ~59 bits, far beyond online guessing against a party-sized target.
 * Shown to the host grouped as XXXX-XXXX-XXXX.
 */
export const DIRECT_TOKEN_LENGTH = 12;

export function newDirectToken(): string {
  return randomCode(DIRECT_TOKEN_LENGTH);
}

export function formatDirectCode(token: string): string {
  return token.replace(/(.{4})(?=.)/g, "$1-");
}
