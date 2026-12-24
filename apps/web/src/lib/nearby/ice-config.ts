import type { IceConfigurationResponse } from "@nodus/shared-types";
import { apiRequest } from "@/lib/api-client";

/**
 * Fetches short-lived ICE/STUN/TURN credentials from the backend.
 * When offline (no central server), returns `iceServers: []` so direct
 * local Wi-Fi / hotspot WebRTC uses host candidates with ZERO internet dependency.
 */
export async function loadIceConfiguration(
  token: string | null,
  offlineOnly: boolean = false
): Promise<IceConfigurationResponse> {
  if (offlineOnly || !token) {
    return {
      iceServers: [],
      hasTurn: false,
      expiresAt: null,
      note: "Offline local-only ICE mode (host candidates, zero internet/TURN dependency).",
    };
  }

  try {
    return await apiRequest<IceConfigurationResponse>("/api/v1/nearby/ice-servers", {
      token,
    });
  } catch {
    return {
      iceServers: [],
      hasTurn: false,
      expiresAt: null,
      note: "Could not reach ICE config endpoint; attempting direct local candidates only.",
    };
  }
}
