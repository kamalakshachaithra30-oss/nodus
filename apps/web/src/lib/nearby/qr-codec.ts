import {
  isPairingExpired,
  parseQrChunkFrame,
  sha256Hex,
  splitPayloadForQr,
} from "@nodus/protocol";
import { QrPairingPayloadSchema, type QrPairingPayload } from "@nodus/shared-types";

const SEEN_NONCES_KEY = "nodus_seen_pairing_nonces_v1";

function canonicalWithoutChecksum(p: Omit<QrPairingPayload, "checksum">): string {
  return JSON.stringify({
    v: p.v,
    mode: p.mode,
    pairingId: p.pairingId ?? null,
    nonce: p.nonce,
    userId: p.userId,
    deviceId: p.deviceId,
    deviceName: p.deviceName,
    platform: p.platform,
    publicKeySpki: p.publicKeySpki ?? null,
    fingerprint: p.fingerprint,
    sdp: p.sdp ?? null,
    expiresAtMs: p.expiresAtMs,
  });
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const b64 = mod ? padded + "=".repeat(4 - mod) : padded;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export async function createSignedQrPayload(
  payload: Omit<QrPairingPayload, "checksum" | "v">
): Promise<{ payload: QrPairingPayload; encoded: string; chunks: string[] }> {
  const base: Omit<QrPairingPayload, "checksum"> = { v: 1, ...payload };
  const checksum = (await sha256Hex(canonicalWithoutChecksum(base))).slice(0, 32);
  const full: QrPairingPayload = { ...base, checksum };
  const encoded = toBase64Url(JSON.stringify(full));
  const chunks = splitPayloadForQr(encoded, full.nonce.slice(0, 8), 850);
  return { payload: full, encoded, chunks };
}

export function isNonceReplayed(nonce: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(SEEN_NONCES_KEY);
    if (!raw) return false;
    const map = JSON.parse(raw) as Record<string, number>;
    return Boolean(map[nonce]);
  } catch {
    return false;
  }
}

export function markNonceConsumed(nonce: string, expiresAtMs: number): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(SEEN_NONCES_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const now = Date.now();
    // Prune expired nonces automatically
    for (const [k, exp] of Object.entries(map)) {
      if (exp <= now) delete map[k];
    }
    map[nonce] = expiresAtMs + 60_000;
    window.localStorage.setItem(SEEN_NONCES_KEY, JSON.stringify(map));
  } catch {
    // Non-fatal
  }
}

export async function verifyAndDecodeQrPayload(
  rawInput: string,
  options: { checkReplay?: boolean; nowMs?: number } = {}
): Promise<
  | { ok: true; payload: QrPairingPayload }
  | { ok: false; error: string }
> {
  const trimmed = rawInput.trim();
  if (!trimmed) return { ok: false, error: "QR payload is empty." };

  let encoded = trimmed;
  if (trimmed.startsWith("NODUSQR1|")) {
    const frame = parseQrChunkFrame(trimmed);
    if (!frame) return { ok: false, error: "Malformed QR frame." };
    if (frame.total !== 1) {
      return {
        ok: false,
        error: `Multi-part QR (${frame.index}/${frame.total}). Scan all ${frame.total} parts.`,
      };
    }
    encoded = frame.data;
  }

  let jsonObj: unknown;
  try {
    jsonObj = JSON.parse(fromBase64Url(encoded));
  } catch {
    try {
      jsonObj = JSON.parse(encoded);
    } catch {
      return { ok: false, error: "Could not decode pairing payload." };
    }
  }

  const parsed = QrPairingPayloadSchema.safeParse(jsonObj);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid pairing payload format.",
    };
  }

  const { checksum, ...rest } = parsed.data;
  const expected = (await sha256Hex(canonicalWithoutChecksum(rest))).slice(0, 32);
  if (checksum !== expected) {
    return { ok: false, error: "Pairing checksum mismatch — payload may be corrupted or altered." };
  }

  if (isPairingExpired(parsed.data.expiresAtMs, options.nowMs)) {
    return { ok: false, error: "This pairing invitation has expired." };
  }

  if (options.checkReplay !== false && isNonceReplayed(parsed.data.nonce)) {
    return { ok: false, error: "This pairing invitation has already been used." };
  }

  if (parsed.data.mode !== "online" && !parsed.data.sdp) {
    return { ok: false, error: "Offline pairing payload is missing WebRTC SDP data." };
  }

  return { ok: true, payload: parsed.data };
}

export class QrChunkAssembler {
  private buckets = new Map<string, { total: number; parts: Map<number, string> }>();

  addFrame(raw: string):
    | { status: "complete"; encoded: string }
    | { status: "partial"; received: number; total: number }
    | { status: "invalid"; error: string } {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("NODUSQR1|")) {
      return { status: "complete", encoded: trimmed };
    }
    const frame = parseQrChunkFrame(trimmed);
    if (!frame) return { status: "invalid", error: "Malformed QR chunk." };

    let bucket = this.buckets.get(frame.id);
    if (!bucket || bucket.total !== frame.total) {
      bucket = { total: frame.total, parts: new Map() };
      this.buckets.set(frame.id, bucket);
    }
    bucket.parts.set(frame.index, frame.data);

    if (bucket.parts.size < bucket.total) {
      return {
        status: "partial",
        received: bucket.parts.size,
        total: bucket.total,
      };
    }

    const joined: string[] = [];
    for (let i = 1; i <= bucket.total; i++) {
      joined.push(bucket.parts.get(i) ?? "");
    }
    this.buckets.delete(frame.id);
    return { status: "complete", encoded: joined.join("") };
  }

  reset() {
    this.buckets.clear();
  }
}
