export type SelectedTransport = "cloud" | "nearby_native" | "mesh_relay" | "local_queued";

export interface TransportAvailability {
  internetConnected: boolean;
  hasDirectNearbyPeer: boolean;
  meshRelayEnabled: boolean;
  hasConnectedRelayPeer: boolean;
}

/**
 * Deterministic automatic transport selection adhering to:
 *   ONE ACCOUNT. ONE INBOX. ONE CONVERSATION. EVERY CONNECTION.
 *
 * Priority:
 *   1. Internet backend (`cloud`) — fastest, authoritative, multi-device synced
 *   2. Direct nearby peer (`nearby_native`) — zero-internet direct P2P
 *   3. Opt-in store-and-forward relay (`mesh_relay`) — multi-hop DTN
 *   4. Local persistent SQLite queue (`local_queued`) — waits safely for any route
 */
export function selectOptimalTransport(input: TransportAvailability): SelectedTransport {
  if (input.internetConnected) return "cloud";
  if (input.hasDirectNearbyPeer) return "nearby_native";
  if (input.meshRelayEnabled && input.hasConnectedRelayPeer) return "mesh_relay";
  return "local_queued";
}

export interface BundleForwardCheck {
  hopCount: number;
  maxHops: number;
  remainingCopies: number;
  expiresAtMs: number;
  visitedPeerIds?: string[];
}

export function canForwardMeshBundle(
  bundle: BundleForwardCheck,
  targetPeerId: string,
  nowMs = Date.now()
): { allowed: boolean; reason?: string } {
  if (bundle.expiresAtMs <= nowMs) {
    return { allowed: false, reason: "expired" };
  }
  if (bundle.hopCount >= bundle.maxHops) {
    return { allowed: false, reason: "hop_limit_reached" };
  }
  if (bundle.remainingCopies <= 0) {
    return { allowed: false, reason: "no_copies_remaining" };
  }
  if (bundle.visitedPeerIds?.includes(targetPeerId)) {
    return { allowed: false, reason: "loop_detected" };
  }
  return { allowed: true };
}

export const MESH_MAX_STORAGE_BYTES = 50 * 1024 * 1024; // 50 MiB default relay quota
export const MESH_MAX_HOPS = 5;
export const MESH_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
