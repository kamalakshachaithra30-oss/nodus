// =============================================================================
// @nodus/mesh-core — Pluggable DTN Routing Strategies
//
// Strategies:
//   - direct_delivery : forward ONLY to the intended recipient
//   - epidemic        : forward to any connected eligible peer lacking the bundle
//   - spray_and_wait  : split forwarding copy allowance (binary Spray-and-Wait)
//   - adaptive        : direct first → priority-weighted Spray-and-Wait / Epidemic
// =============================================================================

import { MESH_PRIORITY_WEIGHT, type MeshBundle } from "./bundle.js";
import type { StoredMeshBundleRecord } from "./store.js";

export type MeshRoutingStrategy =
  | "direct_delivery"
  | "epidemic"
  | "spray_and_wait"
  | "adaptive";

export interface MeshPeerInfo {
  peerTag: string;
  deviceId?: string;
  platform: "android" | "ios" | "web" | "unknown";
  relayOptedIn: boolean;
  availableStorageBytes: number;
  connectionQuality: number; // 0..1
  lastSuccessAtMs?: number;
  isBlocked?: boolean;
  knownBundleIds?: ReadonlySet<string>;
}

export interface ForwardingDecision {
  bundleId: string;
  targetPeerTag: string;
  isDirectDelivery: boolean;
  /** Number of forwarding copies to hand to the peer (Spray-and-Wait) */
  assignedCopies: number;
  /** Copies remaining on THIS node after forwarding */
  remainingLocalCopies: number;
  reason: string;
}

export function planForwardingDecisions(params: {
  strategy: MeshRoutingStrategy;
  storedBundles: StoredMeshBundleRecord[];
  connectedPeers: MeshPeerInfo[];
  nowMs?: number;
}): ForwardingDecision[] {
  const nowMs = params.nowMs ?? Date.now();
  const eligiblePeers = params.connectedPeers.filter((p) => !p.isBlocked);
  if (eligiblePeers.length === 0 || params.storedBundles.length === 0) return [];

  // Sort bundles: critical/high first, then shorter remaining lifetime first (EDF-like)
  const orderedBundles = [...params.storedBundles]
    .filter((r) => nowMs < r.bundle.header.expiresAtMs && r.bundle.header.hopCount < r.bundle.header.maxHops)
    .sort((a, b) => {
      const pw =
        MESH_PRIORITY_WEIGHT[b.bundle.header.priority] -
        MESH_PRIORITY_WEIGHT[a.bundle.header.priority];
      if (pw !== 0) return pw;
      return a.bundle.header.expiresAtMs - b.bundle.header.expiresAtMs;
    });

  const decisions: ForwardingDecision[] = [];

  for (const rec of orderedBundles) {
    const h: MeshBundle["header"] = rec.bundle.header;

    // 1. Direct delivery ALWAYS takes top priority regardless of strategy!
    const directPeer = eligiblePeers.find(
      (p) =>
        p.peerTag === h.recipientTag ||
        (h.recipientDeviceId && p.deviceId === h.recipientDeviceId)
    );
    if (directPeer && !rec.forwardedToPeers.has(directPeer.peerTag) && !directPeer.knownBundleIds?.has(h.bundleId)) {
      decisions.push({
        bundleId: h.bundleId,
        targetPeerTag: directPeer.peerTag,
        isDirectDelivery: true,
        assignedCopies: 1,
        remainingLocalCopies: h.remainingCopies,
        reason: "direct_destination_reachable",
      });
      continue;
    }

    if (params.strategy === "direct_delivery") continue;

    // Relay candidates must explicitly opt in, have storage, and not already hold the bundle
    const relays = eligiblePeers
      .filter(
        (p) =>
          p.relayOptedIn &&
          p.peerTag !== h.senderTag &&
          p.peerTag !== h.lastRelayTag &&
          p.availableStorageBytes >= rec.sizeBytes &&
          !rec.forwardedToPeers.has(p.peerTag) &&
          !p.knownBundleIds?.has(h.bundleId)
      )
      .sort((a, b) => {
        if (b.connectionQuality !== a.connectionQuality) {
          return b.connectionQuality - a.connectionQuality;
        }
        return (b.lastSuccessAtMs ?? 0) - (a.lastSuccessAtMs ?? 0);
      });

    if (relays.length === 0) continue;

    if (params.strategy === "epidemic") {
      for (const peer of relays) {
        decisions.push({
          bundleId: h.bundleId,
          targetPeerTag: peer.peerTag,
          isDirectDelivery: false,
          assignedCopies: 1,
          remainingLocalCopies: h.remainingCopies,
          reason: "epidemic_flood",
        });
      }
      continue;
    }

    // Binary Spray-and-Wait (used by both `spray_and_wait` and `adaptive`)
    let copiesLeft = h.remainingCopies;
    if (copiesLeft <= 1) continue; // Wait phase: hold last copy for direct delivery!

    for (const peer of relays) {
      if (copiesLeft <= 1) break;
      const give = Math.floor(copiesLeft / 2);
      const keep = copiesLeft - give;
      decisions.push({
        bundleId: h.bundleId,
        targetPeerTag: peer.peerTag,
        isDirectDelivery: false,
        assignedCopies: give,
        remainingLocalCopies: keep,
        reason:
          params.strategy === "adaptive"
            ? "adaptive_binary_spray"
            : "spray_and_wait_split",
      });
      copiesLeft = keep;
    }
  }

  return decisions;
}
