// =============================================================================
// @nodus/mesh-core — Multi-Hop DTN Mesh Simulator
//
// Strictly labeled as simulation tooling for automated topology testing.
// NEVER presented as proof of physical Bluetooth / Wi-Fi hardware tests.
// =============================================================================

import { MeshNetworkEngine } from "./engine.js";
import type { MeshRoutingStrategy } from "./routing.js";
import { generateMeshKeyPair } from "./security.js";

export interface SimNode {
  tag: string;
  deviceId: string;
  publicKeySpki: string;
  engine: MeshNetworkEngine;
}

export interface SimulationMetrics {
  strategy: MeshRoutingStrategy;
  messagesSent: number;
  messagesDelivered: number;
  deliveryRate: number;
  totalForwards: number;
  duplicatesSuppressed: number;
  averageHops: number;
}

export async function createSimNode(
  tag: string,
  deviceId: string,
  opts: { relayEnabled: boolean; strategy?: MeshRoutingStrategy; maxStorageBytes?: number }
): Promise<SimNode> {
  const keys = await generateMeshKeyPair();
  const engine = new MeshNetworkEngine(
    tag,
    deviceId,
    keys.privateKey,
    {
      enabled: opts.relayEnabled,
      relayOnlyOnWifi: false,
      maxStorageBytes: opts.maxStorageBytes ?? 5 * 1024 * 1024,
    },
    opts.strategy ?? "adaptive"
  );
  return { tag, deviceId, publicKeySpki: keys.publicKeySpkiBase64, engine };
}

/** Simulates a temporary radio encounter between two nodes (bidirectional). */
export async function simulateEncounter(
  nodeA: SimNode,
  nodeB: SimNode,
  nowMs: number = Date.now()
): Promise<{ forwards: number; deliveries: number; acksPropagated: number }> {
  nodeA.engine.upsertPeer({
    peerTag: nodeB.tag,
    deviceId: nodeB.deviceId,
    platform: "android",
    relayOptedIn: nodeB.engine.getPolicy().enabled,
    availableStorageBytes:
      nodeB.engine.getPolicy().maxStorageBytes - nodeB.engine.store.getRelayStorageUsageBytes(),
    connectionQuality: 0.9,
    knownBundleIds: new Set(nodeB.engine.store.listBundles().map((b) => b.bundle.header.bundleId)),
  });
  nodeB.engine.upsertPeer({
    peerTag: nodeA.tag,
    deviceId: nodeA.deviceId,
    platform: "ios",
    relayOptedIn: nodeA.engine.getPolicy().enabled,
    availableStorageBytes:
      nodeA.engine.getPolicy().maxStorageBytes - nodeA.engine.store.getRelayStorageUsageBytes(),
    connectionQuality: 0.9,
    knownBundleIds: new Set(nodeA.engine.store.listBundles().map((b) => b.bundle.header.bundleId)),
  });

  let forwards = 0;
  let deliveries = 0;
  let acksPropagated = 0;

  const transfer = async (from: SimNode, to: SimNode) => {
    const decisions = from.engine.planForwards(nowMs);
    for (const d of decisions) {
      if (d.targetPeerTag !== to.tag) continue;
      const copy = from.engine.prepareForwardedCopy(d, nowMs);
      if (!copy) continue;
      forwards += 1;
      const res = await to.engine.receiveBundle(copy, from.tag, "nearby_native", nowMs);
      if (res.deliveredToSelf) deliveries += 1;
      for (const ack of res.acks) {
        if (from.engine.receiveAck(ack, nowMs)) acksPropagated += 1;
      }
    }
    // Exchange pending delivery ACKs (reverse path propagation)
    for (const ack of from.engine.store.listAcks()) {
      if (to.engine.receiveAck(ack, nowMs)) acksPropagated += 1;
    }
  };

  await transfer(nodeA, nodeB);
  await transfer(nodeB, nodeA);

  nodeA.engine.removePeer(nodeB.tag);
  nodeB.engine.removePeer(nodeA.tag);

  return { forwards, deliveries, acksPropagated };
}
