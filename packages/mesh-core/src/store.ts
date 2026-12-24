// =============================================================================
// @nodus/mesh-core — Quota-Enforced Bundle Store & Deduplication Engine
//
// Invariant: Third-party relay storage is STRICTLY bounded and priority-evicted.
//            A device's OWN unsynchronized outgoing messages are NEVER evicted
//            to make room for third-party relay bundles!
// =============================================================================

import {
  MESH_PRIORITY_WEIGHT,
  type MeshAckEnvelope,
  type MeshBundle,
  type MeshForwardingEvent,
  type RelayPolicy,
} from "./bundle.js";

export interface StoredMeshBundleRecord {
  bundle: MeshBundle;
  isOwnOutgoing: boolean;
  storedAtMs: number;
  sizeBytes: number;
  forwardedToPeers: Set<string>;
}

export interface StoreResult {
  stored: boolean;
  duplicate: boolean;
  evictedBundleIds: string[];
  reason?: "QUOTA_EXCEEDED" | "BUNDLE_COUNT_LIMIT" | "EXPIRED";
}

export class MeshBundleStore {
  private readonly bundles = new Map<string, StoredMeshBundleRecord>();
  private readonly seenMessageIds = new Map<string, number>(); // originalMessageId -> expiresAtMs
  private readonly acks = new Map<string, MeshAckEnvelope>(); // ackId -> ack
  private readonly acksByMessage = new Map<string, Set<MeshAckEnvelope["ackType"]>>();
  private readonly events: MeshForwardingEvent[] = [];
  private totalRelayBytes = 0;

  hasBundle(bundleId: string): boolean {
    return this.bundles.has(bundleId);
  }

  hasSeenMessage(originalMessageId: string): boolean {
    return this.seenMessageIds.has(originalMessageId);
  }

  getBundle(bundleId: string): StoredMeshBundleRecord | undefined {
    return this.bundles.get(bundleId);
  }

  listBundles(): StoredMeshBundleRecord[] {
    return Array.from(this.bundles.values());
  }

  listAcks(): MeshAckEnvelope[] {
    return Array.from(this.acks.values());
  }

  getMessageAckTypes(originalMessageId: string): MeshAckEnvelope["ackType"][] {
    return Array.from(this.acksByMessage.get(originalMessageId) ?? []);
  }

  listEvents(originalMessageId?: string): MeshForwardingEvent[] {
    if (!originalMessageId) return [...this.events];
    return this.events.filter((e) => e.originalMessageId === originalMessageId);
  }

  recordEvent(event: MeshForwardingEvent): void {
    this.events.push(event);
    // Bound diagnostic history to prevent unbounded memory growth
    if (this.events.length > 2_000) {
      this.events.splice(0, this.events.length - 2_000);
    }
  }

  getRelayStorageUsageBytes(): number {
    return this.totalRelayBytes;
  }

  getRelayBundleCount(): number {
    let count = 0;
    for (const r of this.bundles.values()) {
      if (!r.isOwnOutgoing) count += 1;
    }
    return count;
  }

  putBundle(
    bundle: MeshBundle,
    isOwnOutgoing: boolean,
    policy: RelayPolicy,
    nowMs: number = Date.now()
  ): StoreResult {
    const h = bundle.header;
    if (nowMs >= h.expiresAtMs) {
      return { stored: false, duplicate: false, evictedBundleIds: [], reason: "EXPIRED" };
    }

    if (this.bundles.has(h.bundleId) || this.seenMessageIds.has(h.originalMessageId)) {
      return { stored: false, duplicate: true, evictedBundleIds: [] };
    }

    const sizeBytes = h.payloadBytes;
    const evictedBundleIds: string[] = [];

    if (!isOwnOutgoing) {
      if (sizeBytes > policy.maxStorageBytes) {
        return { stored: false, duplicate: false, evictedBundleIds: [], reason: "QUOTA_EXCEEDED" };
      }

      // Evict lowest-priority / oldest third-party bundles ONLY (never own outgoing!)
      while (
        this.totalRelayBytes + sizeBytes > policy.maxStorageBytes ||
        this.getRelayBundleCount() >= policy.maxStoredBundles
      ) {
        const victim = this.pickEvictionVictim();
        if (!victim) {
          return {
            stored: false,
            duplicate: false,
            evictedBundleIds,
            reason:
              this.totalRelayBytes + sizeBytes > policy.maxStorageBytes
                ? "QUOTA_EXCEEDED"
                : "BUNDLE_COUNT_LIMIT",
          };
        }
        this.removeBundle(victim.bundle.header.bundleId);
        evictedBundleIds.push(victim.bundle.header.bundleId);
      }
      this.totalRelayBytes += sizeBytes;
    }

    this.bundles.set(h.bundleId, {
      bundle: structuredClone(bundle),
      isOwnOutgoing,
      storedAtMs: nowMs,
      sizeBytes,
      forwardedToPeers: new Set(),
    });
    this.seenMessageIds.set(h.originalMessageId, h.expiresAtMs);

    return { stored: true, duplicate: false, evictedBundleIds };
  }

  recordAck(ack: MeshAckEnvelope): boolean {
    const isNew = !this.acks.has(ack.ackId);
    if (isNew) {
      this.acks.set(ack.ackId, structuredClone(ack));
    }
    let set = this.acksByMessage.get(ack.originalMessageId);
    if (!set) {
      set = new Set();
      this.acksByMessage.set(ack.originalMessageId, set);
    }
    set.add(ack.ackType);

    // Once recipient confirms persistence, relays may safely drop third-party copies
    if (ack.ackType === "RECIPIENT_PERSISTED") {
      const rec = this.bundles.get(ack.bundleId);
      if (rec && !rec.isOwnOutgoing) {
        this.removeBundle(ack.bundleId);
      }
    }
    return isNew;
  }

  markForwardedTo(bundleId: string, peerTag: string, newRemainingCopies?: number): void {
    const rec = this.bundles.get(bundleId);
    if (!rec) return;
    rec.forwardedToPeers.add(peerTag);
    if (typeof newRemainingCopies === "number") {
      rec.bundle.header.remainingCopies = Math.max(0, newRemainingCopies);
    }
  }

  removeBundle(bundleId: string): boolean {
    const rec = this.bundles.get(bundleId);
    if (!rec) return false;
    if (!rec.isOwnOutgoing) {
      this.totalRelayBytes = Math.max(0, this.totalRelayBytes - rec.sizeBytes);
    }
    this.bundles.delete(bundleId);
    return true;
  }

  pruneExpired(nowMs: number = Date.now()): string[] {
    const expiredIds: string[] = [];
    for (const [id, rec] of this.bundles) {
      if (nowMs >= rec.bundle.header.expiresAtMs) {
        // Keep user's own unsent outgoing messages flagged in timeline — only drop third-party relay copies!
        if (!rec.isOwnOutgoing) {
          this.removeBundle(id);
        }
        expiredIds.push(id);
      }
    }
    for (const [msgId, exp] of this.seenMessageIds) {
      if (nowMs >= exp && !this.hasActiveBundleForMessage(msgId)) {
        this.seenMessageIds.delete(msgId);
      }
    }
    for (const [ackId, ack] of this.acks) {
      if (nowMs >= ack.expiresAtMs) {
        this.acks.delete(ackId);
      }
    }
    return expiredIds;
  }

  private hasActiveBundleForMessage(originalMessageId: string): boolean {
    for (const r of this.bundles.values()) {
      if (r.bundle.header.originalMessageId === originalMessageId) return true;
    }
    return false;
  }

  private pickEvictionVictim(): StoredMeshBundleRecord | null {
    let victim: StoredMeshBundleRecord | null = null;
    for (const rec of this.bundles.values()) {
      if (rec.isOwnOutgoing) continue; // NEVER evict own outgoing!
      if (!victim) {
        victim = rec;
        continue;
      }
      const recWeight = MESH_PRIORITY_WEIGHT[rec.bundle.header.priority];
      const vicWeight = MESH_PRIORITY_WEIGHT[victim.bundle.header.priority];
      if (recWeight < vicWeight) {
        victim = rec;
      } else if (recWeight === vicWeight && rec.storedAtMs < victim.storedAtMs) {
        victim = rec;
      }
    }
    return victim;
  }
}
