import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Standard RFC 6238 TOTP secret generation (160 bits of entropy). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function generateTotpCode(secretBase32: string, timestampMs: number = Date.now(), stepSec = 30): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

/** Constant-time TOTP check allowing ±1 time step (30s) for minor clock skew. */
export function verifyTotpCode(secretBase32: string, candidate: string, timestampMs: number = Date.now()): boolean {
  if (!/^\d{6}$/.test(candidate)) return false;
  const candBuf = Buffer.from(candidate);
  for (const drift of [-30_000, 0, 30_000]) {
    const expected = Buffer.from(generateTotpCode(secretBase32, timestampMs + drift));
    if (expected.length === candBuf.length && timingSafeEqual(expected, candBuf)) {
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 10): Array<{ plaintext: string; hash: string }> {
  const codes: Array<{ plaintext: string; hash: string }> = [];
  for (let i = 0; i < count; i++) {
    const hex = randomBytes(6).toString("hex").toUpperCase();
    const plaintext = `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
    const hash = hashRecoveryCode(plaintext);
    codes.push({ plaintext, hash });
  }
  return codes;
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256")
    .update(code.replace(/[^A-Fa-f0-9]/g, "").toUpperCase())
    .digest("hex");
}

const SENSITIVE_KEYS = /password|token|secret|private|recovery|authorization|cookie/i;

/** Strips secrets before emitting any security audit summary/metadata. */
export function redactSecurityObject(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEYS.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = v;
    }
  }
  return out;
}
