import { createHmac } from "node:crypto";
import type { IceConfigurationResponse, IceServerEntry } from "@nodus/shared-types";
import type { AppEnv } from "../../config/env.js";

const DEFAULT_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
  "stun:stun2.l.google.com:19302",
];

const ICE_SCHEME_RE = /^(stuns?|turns?):/i;

function normalizeIceUrl(raw: string, defaultScheme: "stun" | "turn"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (ICE_SCHEME_RE.test(trimmed)) return trimmed;
  // Recover from common misconfiguration like "stun1.l.google.com:19302" (missing "stun:")
  if (/^[a-z0-9.-]+(:\d{1,5})?(\?.*)?$/i.test(trimmed)) {
    return `${defaultScheme}:${trimmed}`;
  }
  return null;
}

function parseIceUrlList(raw: string | undefined, defaultScheme: "stun" | "turn"): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const normalized = normalizeIceUrl(part, defaultScheme);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function hasTurnScheme(entry: IceServerEntry): boolean {
  const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
  return urls.some((u) => /^turns?:/i.test(u));
}

function sanitizeDynamicIceServers(raw: unknown): IceServerEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: IceServerEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const rawUrls = Array.isArray(obj.urls)
      ? obj.urls.filter((u): u is string => typeof u === "string")
      : typeof obj.urls === "string"
        ? [obj.urls]
        : [];
    const validUrls = rawUrls
      .map((u) => u.trim())
      .filter((u) => ICE_SCHEME_RE.test(u));
    if (validUrls.length === 0) continue;
    const entry: IceServerEntry = {
      urls: validUrls.length === 1 ? validUrls[0]! : validUrls,
    };
    if (typeof obj.username === "string" && obj.username) {
      entry.username = obj.username;
    }
    if (typeof obj.credential === "string" && obj.credential) {
      entry.credential = obj.credential;
    }
    out.push(entry);
  }
  return out;
}

/**
 * Generates WebRTC ICE server configuration with normalized STUN URLs and
 * optional TURN credentials (short-lived HMAC coturn REST OR static TURN).
 * Permanent TURN_AUTH_SECRET is NEVER exposed to clients.
 */
export function buildIceConfiguration(
  env: AppEnv,
  userId: string
): IceConfigurationResponse {
  const iceServers: IceServerEntry[] = [];

  const parsedStun = parseIceUrlList(env.STUN_URLS, "stun");
  const stunUrls = parsedStun.length > 0 ? parsedStun : DEFAULT_STUN_URLS;
  iceServers.push({ urls: stunUrls });

  let hasTurn = false;
  let expiresAt: string | null = null;
  const turnUrls = parseIceUrlList(env.TURN_URLS, "turn");

  if (turnUrls.length > 0 && env.TURN_AUTH_SECRET) {
    const expiryUnix = Math.floor(Date.now() / 1000) + env.TURN_CREDENTIAL_TTL_SEC;
    // Standard coturn REST API ephemeral username format: "<expiryUnix>:<userId>"
    const username = `${expiryUnix}:${userId.slice(0, 12)}`;
    const credential = createHmac("sha1", env.TURN_AUTH_SECRET)
      .update(username)
      .digest("base64");
    iceServers.push({
      urls: turnUrls,
      username,
      credential,
    });
    hasTurn = true;
    expiresAt = new Date(expiryUnix * 1000).toISOString();
  } else if (turnUrls.length > 0 && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    iceServers.push({
      urls: turnUrls,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
    hasTurn = true;
  }

  let note = "Local ICE host candidates only. Direct LAN/hotspot pairing works with zero STUN/TURN.";
  if (stunUrls.length > 0 && hasTurn) {
    note = "STUN + TURN relay credentials active.";
  } else if (stunUrls.length > 0) {
    note =
      "STUN configured without TURN relay; symmetric NATs, Wi-Fi-to-cellular, and strict firewalls require TURN (set TURN_URLS + TURN_USERNAME/TURN_CREDENTIAL, TURN_AUTH_SECRET, or TURN_CREDENTIAL_URL).";
  }

  return {
    iceServers,
    hasTurn,
    expiresAt,
    note,
  };
}

let cachedDynamicTurn: {
  url: string;
  servers: IceServerEntry[];
  expiresAtMs: number;
} | null = null;

/**
 * Resolves ICE configuration including optional backend-only dynamic TURN
 * credential providers (e.g. Metered.ca API URL) with a 10-minute memory cache
 * so secrets never leave the server and per-call setup stays fast.
 */
export async function resolveIceConfiguration(
  env: AppEnv,
  userId: string
): Promise<IceConfigurationResponse> {
  const base = buildIceConfiguration(env, userId);
  if (base.hasTurn || !env.TURN_CREDENTIAL_URL) {
    return base;
  }

  const url = env.TURN_CREDENTIAL_URL.trim();
  if (!url) return base;

  const now = Date.now();
  if (cachedDynamicTurn && cachedDynamicTurn.url === url && cachedDynamicTurn.expiresAtMs > now) {
    const merged = [...base.iceServers, ...cachedDynamicTurn.servers];
    const hasTurn = merged.some(hasTurnScheme);
    return {
      iceServers: merged,
      hasTurn,
      expiresAt: new Date(cachedDynamicTurn.expiresAtMs).toISOString(),
      note: hasTurn
        ? "STUN + dynamic TURN relay credentials active."
        : base.note,
    };
  }

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return base;
    const json = (await res.json()) as unknown;
    const rawList =
      Array.isArray(json)
        ? json
        : json && typeof json === "object" && "iceServers" in json
          ? (json as { iceServers?: unknown }).iceServers
          : [];
    const dynamicServers = sanitizeDynamicIceServers(rawList).filter(hasTurnScheme);
    if (dynamicServers.length === 0) return base;
    const expiresAtMs = now + 10 * 60_000;
    cachedDynamicTurn = { url, servers: dynamicServers, expiresAtMs };
    return {
      iceServers: [...base.iceServers, ...dynamicServers],
      hasTurn: true,
      expiresAt: new Date(expiresAtMs).toISOString(),
      note: "STUN + dynamic TURN relay credentials active.",
    };
  } catch {
    return base;
  }
}
