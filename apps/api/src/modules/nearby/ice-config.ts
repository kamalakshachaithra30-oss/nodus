import { createHmac } from "node:crypto";
import type { IceConfigurationResponse, IceServerEntry } from "@nodus/shared-types";
import type { AppEnv } from "../../config/env.js";

/**
 * Generates WebRTC ICE server configuration with short-lived coturn REST
 * credentials (HMAC-SHA1). Permanent TURN_AUTH_SECRET is NEVER exposed to clients.
 */
export function buildIceConfiguration(
  env: AppEnv,
  userId: string
): IceConfigurationResponse {
  const iceServers: IceServerEntry[] = [];

  const stunUrls = (env.STUN_URLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (stunUrls.length > 0) {
    iceServers.push({ urls: stunUrls });
  }

  let hasTurn = false;
  let expiresAt: string | null = null;
  const turnUrls = (env.TURN_URLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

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
  }

  let note = "Local ICE host candidates only. Direct LAN/hotspot pairing works with zero STUN/TURN.";
  if (stunUrls.length > 0 && hasTurn) {
    note = "STUN + short-lived TURN relay credentials active.";
  } else if (stunUrls.length > 0) {
    note = "STUN configured without TURN relay; symmetric NATs/firewalls may require TURN (coturn).";
  }

  return {
    iceServers,
    hasTurn,
    expiresAt,
    note,
  };
}
