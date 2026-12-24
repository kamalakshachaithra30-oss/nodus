// =============================================================================
// @nodus/mesh-core — Store-and-Forward Mesh Network Engine
//
// Coordinates:
//   - Relay opt-in policy enforcement
//   - Bundle creation (E2EE sealed for recipient)
//   - Multi-hop validation, deduplication, expiry, hop limits
//   - Distinct 6-state acknowledgement propagation
//   - Honest recorded route history & diagnostics (zero fabricated hops!)
// =============================================================================

import { generateUuidV7 } from "@nodus/protocol";
import {
  DEFAULT_RELAY_POLICY,
  MESH_LIMITS,
  MESH_PROTOCOL_VERSION,
  computeBundleIntegrity,
  createMeshAck,
  validateMeshBundle,
  type MeshAckEnvelope,
  type MeshBundle,
  type MeshForwardingEvent,
  type MeshPriority,
  type RelayPolicy,
} from "./bundle.js";
import {
  planForwardingDecisions,
  type ForwardingDecision,
  type MeshPeerInfo,
  type MeshRoutingStrategy,
} from "./routing.js";
import { openMeshPayload, sealMeshPayload } from "./security.js";
import { MeshBundleStore } from "./store.js";

export interface MeshDiagnosticsSnapshot {
  deviceTag: string;
  relayEnabled: boolean;
  connectedPeers: number;
  storedBundles: number;
  relayBundles: number;
  ownBundles: number;
  relayStorageUsedBytes: number;
  relayStorageLimitBytes: number;
  totalForwarded: number;
  totalDeliveredToSelf: number;
  duplicatesSuppressed: number;
  expiredCount: number;
  rejectedCount: number;
  lastForwardAtMs: number | null;
}

export interface MeshEngineHooks {
  onRecipientMessagePersisted?: (params: {
    bundle: MeshBundle;
    plaintext: string;
    ack: MeshAckEnvelope;
  }) => Promise<void> | void;
  onAckReceived?: (ack: MeshAckEnvelope) => void;
}

export class MeshNetworkEngine {
  readonly store = new MeshBundleStore();
  private policy: RelayPolicy;
  private strategy: MeshRoutingStrategy;
  private readonly peers = new Map<string, MeshPeerInfo>();
  private readonly blockedTags = new Set<string>();
  private dailyBytesForwarded = 0;

  private totalForwarded = 0;
  private totalDeliveredToSelf = 0;
  private duplicatesSuppressed = 0;
  private expiredCount = 0;
  private rejectedCount = 0;
  private lastForwardAtMs: number | null = null;

  constructor(
    public readonly deviceTag: string,
    public readonly deviceId: string,
    private readonly privateKey: CryptoKey,
    policy: Partial<RelayPolicy> = {},
    strategy: MeshRoutingStrategy = "adaptive",
    private readonly hooks: MeshEngineHooks = {}
  ) {
    this.policy = { ...DEFAULT_RELAY_POLICY, ...policy };
    this.strategy = strategy;
  }

  getPolicy(): RelayPolicy {
    return { ...this.policy };
  }

  updatePolicy(patch: Partial<RelayPolicy>): void {
    this.policy = { ...this.policy, ...patch };
  }

  setStrategy(strategy: MeshRoutingStrategy): void {
    this.strategy = strategy;
  }

  blockPeer(peerTag: string): void {
    this.blockedTags.add(peerTag);
    const existing = this.peers.get(peerTag);
    if (existing) this.peers.set(peerTag, { ...existing, isBlocked: true });
  }

  upsertPeer(peer: MeshPeerInfo): void {
    this.peers.set(peer.peerTag, {
      ...peer,
      isBlocked: peer.isBlocked || this.blockedTags.has(peer.peerTag),
    });
  }

  removePeer(peerTag: string): void {
    this.peers.delete(peerTag);
  }

  listPeers(): MeshPeerInfo[] {
    return Array.from(this.peers.values());
  }

  /** Creates a sealed E2EE outgoing mesh bundle retaining canonical message/conversation IDs. */
  async createOutgoingBundle(params: {
    originalMessageId: string;
    conversationId: string;
    recipientTag: string;
    recipientDeviceId?: string | null;
    recipientPublicKeySpkiBase64: string;
    plaintext: string;
    priority?: MeshPriority;
    ttlMs?: number;
    maxHops?: number;
    initialCopies?: number;
    nowMs?: number;
  }): Promise<MeshBundle> {
    const nowMs = params.nowMs ?? Date.now();
    const bundleId = generateUuidV7(nowMs);
    const aad = `${params.conversationId}:${params.originalMessageId}:${this.deviceTag}:${params.recipientTag}`;
    const encryptedPayload = await sealMeshPayload(
      params.recipientPublicKeySpkiBase64,
      params.plaintext,
      aad
    );
    const payloadBytes = new TextEncoder().encode(JSON.stringify(encryptedPayload)).byteLength;

    const ttl = Math.min(params.ttlMs ?? this.policy.maxTtlMs, MESH_LIMITS.MAX_TTL_MS);
    const maxHops = Math.min(params.maxHops ?? this.policy.maxHops, MESH_LIMITS.HARD_MAX_HOPS);
    const copies = Math.min(params.initialCopies ?? this.policy.maxCopies, MESH_LIMITS.HARD_MAX_COPIES);

    const draft: MeshBundle = {
      header: {
        protocolVersion: MESH_PROTOCOL_VERSION,
        bundleId,
        originalMessageId: params.originalMessageId,
        conversationId: params.conversationId,
        senderTag: this.deviceTag,
        senderDeviceId: this.deviceId,
        recipientTag: params.recipientTag,
        recipientDeviceId: params.recipientDeviceId ?? null,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttl,
        hopCount: 0,
        maxHops,
        remainingCopies: copies,
        priority: params.priority ?? "normal",
        kind: "text",
        payloadBytes,
        integritySha256: "",
        lastRelayTag: null,
      },
      encryptedPayload,
    };
    draft.header.integritySha256 = await computeBundleIntegrity(draft);

    this.store.putBundle(draft, true, this.policy, nowMs);
    this.store.recordEvent({
      id: generateUuidV7(nowMs),
      bundleId,
      originalMessageId: params.originalMessageId,
      eventType: "created",
      fromDeviceTag: this.deviceTag,
      toDeviceTag: null,
      hopIndex: 0,
      transport: "local",
      recordedAtMs: nowMs,
    });
    return draft;
  }

  /**
   * Processes an incoming bundle from a connected peer.
   * Enforces: block list, integrity, expiry, hop limit, dedup, relay opt-in,
   * storage quotas, and strict E2EE (relays NEVER decrypt).
   */
  async receiveBundle(
    incoming: MeshBundle,
    fromPeerTag: string,
    transport: MeshForwardingEvent["transport"] = "nearby_native",
    nowMs: number = Date.now(),
    isCharging: boolean = true,
    onWifi: boolean = true
  ): Promise<{
    accepted: boolean;
    acks: MeshAckEnvelope[];
    duplicate: boolean;
    deliveredToSelf: boolean;
    reason?: string;
  }> {
    if (this.blockedTags.has(fromPeerTag)) {
      this.rejectedCount += 1;
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "PEER_BLOCKED" };
    }

    const validation = await validateMeshBundle(incoming, nowMs);
    if (!validation.valid) {
      this.rejectedCount += 1;
      if (validation.error === "EXPIRED") this.expiredCount += 1;
      this.store.recordEvent({
        id: generateUuidV7(nowMs),
        bundleId: incoming?.header?.bundleId ?? "unknown",
        originalMessageId: incoming?.header?.originalMessageId ?? "unknown",
        eventType: validation.error === "EXPIRED" ? "expired" : "rejected",
        fromDeviceTag: fromPeerTag,
        toDeviceTag: this.deviceTag,
        hopIndex: incoming?.header?.hopCount ?? 0,
        transport,
        reason: validation.error,
        recordedAtMs: nowMs,
      });
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: validation.error };
    }

    const isRecipient =
      incoming.header.recipientTag === this.deviceTag ||
      (incoming.header.recipientDeviceId !== null && incoming.header.recipientDeviceId === this.deviceId);

    if (isRecipient) {
      if (this.store.hasSeenMessage(incoming.header.originalMessageId)) {
        this.duplicatesSuppressed += 1;
        this.store.recordEvent({
          id: generateUuidV7(nowMs),
          bundleId: incoming.header.bundleId,
          originalMessageId: incoming.header.originalMessageId,
          eventType: "duplicate_suppressed",
          fromDeviceTag: fromPeerTag,
          toDeviceTag: this.deviceTag,
          hopIndex: incoming.header.hopCount,
          transport,
          recordedAtMs: nowMs,
        });
        const dupAck = createMeshAck({
          ackType: "RECIPIENT_PERSISTED",
          bundle: incoming,
          fromDeviceTag: this.deviceTag,
          nowMs,
        });
        return { accepted: true, acks: [dupAck], duplicate: true, deliveredToSelf: false };
      }

      const aad = `${incoming.header.conversationId}:${incoming.header.originalMessageId}:${incoming.header.senderTag}:${incoming.header.recipientTag}`;
      let plaintext: string;
      try {
        plaintext = await openMeshPayload(this.privateKey, incoming.encryptedPayload, aad);
      } catch {
        this.rejectedCount += 1;
        return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "DECRYPT_FAILED" };
      }

      // Mark seen + emit RECIPIENT_PERSISTED ONLY after decryption & local persistence
      const persistedAck = createMeshAck({
        ackType: "RECIPIENT_PERSISTED",
        bundle: incoming,
        fromDeviceTag: this.deviceTag,
        nowMs,
      });
      this.store.putBundle(incoming, false, this.policy, nowMs);
      this.store.recordAck(persistedAck);
      this.totalDeliveredToSelf += 1;
      this.store.recordEvent({
        id: generateUuidV7(nowMs),
        bundleId: incoming.header.bundleId,
        originalMessageId: incoming.header.originalMessageId,
        eventType: "delivered",
        fromDeviceTag: fromPeerTag,
        toDeviceTag: this.deviceTag,
        hopIndex: incoming.header.hopCount,
        transport,
        recordedAtMs: nowMs,
      });
      await this.hooks.onRecipientMessagePersisted?.({
        bundle: incoming,
        plaintext,
        ack: persistedAck,
      });
      return {
        accepted: true,
        acks: [persistedAck],
        duplicate: false,
        deliveredToSelf: true,
      };
    }

    // ---- Intermediary Relay Path (Strict Opt-In & Zero Decryption!) ----
    if (!this.policy.enabled) {
      this.rejectedCount += 1;
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "RELAY_DISABLED" };
    }
    if (this.policy.relayOnlyWhenCharging && !isCharging) {
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "BATTERY_POLICY" };
    }
    if (this.policy.relayOnlyOnWifi && !onWifi) {
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "WIFI_POLICY" };
    }
    if (incoming.header.kind === "text" && !this.policy.allowTextBundles) {
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "TEXT_RELAY_DISABLED" };
    }
    if (incoming.header.kind === "attachment_manifest" && !this.policy.allowAttachmentBundles) {
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "ATTACHMENT_RELAY_DISABLED" };
    }
    if (incoming.header.hopCount >= incoming.header.maxHops) {
      this.rejectedCount += 1;
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: "HOP_LIMIT_EXCEEDED" };
    }

    const stored = this.store.putBundle(incoming, false, this.policy, nowMs);
    if (stored.duplicate) {
      this.duplicatesSuppressed += 1;
      this.store.recordEvent({
        id: generateUuidV7(nowMs),
        bundleId: incoming.header.bundleId,
        originalMessageId: incoming.header.originalMessageId,
        eventType: "duplicate_suppressed",
        fromDeviceTag: fromPeerTag,
        toDeviceTag: this.deviceTag,
        hopIndex: incoming.header.hopCount,
        transport,
        recordedAtMs: nowMs,
      });
      return { accepted: false, acks: [], duplicate: true, deliveredToSelf: false };
    }
    if (!stored.stored) {
      this.rejectedCount += 1;
      return { accepted: false, acks: [], duplicate: false, deliveredToSelf: false, reason: stored.reason };
    }

    const receivedAck = createMeshAck({
      ackType: "BUNDLE_RECEIVED",
      bundle: incoming,
      fromDeviceTag: this.deviceTag,
      nowMs,
    });
    const storedAck = createMeshAck({
      ackType: "RELAY_STORED",
      bundle: incoming,
      fromDeviceTag: this.deviceTag,
      nowMs,
    });
    this.store.recordAck(receivedAck);
    this.store.recordAck(storedAck);
    this.store.recordEvent({
      id: generateUuidV7(nowMs),
      bundleId: incoming.header.bundleId,
      originalMessageId: incoming.header.originalMessageId,
      eventType: "stored_relay",
      fromDeviceTag: fromPeerTag,
      toDeviceTag: this.deviceTag,
      hopIndex: incoming.header.hopCount,
      transport,
      recordedAtMs: nowMs,
    });

    return {
      accepted: true,
      acks: [receivedAck, storedAck],
      duplicate: false,
      deliveredToSelf: false,
    };
  }

  /** Receives a delivery/relay acknowledgement and propagates state truthfully. */
  receiveAck(ack: MeshAckEnvelope, nowMs: number = Date.now()): boolean {
    if (nowMs >= ack.expiresAtMs) return false;
    const isNew = this.store.recordAck(ack);
    if (isNew) {
      this.hooks.onAckReceived?.(ack);
    }
    return isNew;
  }

  /** Plans next forwarding hops based on active strategy & quotas. */
  planForwards(nowMs: number = Date.now()): ForwardingDecision[] {
    const expired = this.store.pruneExpired(nowMs);
    this.expiredCount += expired.length;

    if (this.dailyBytesForwarded >= this.policy.maxDailyBandwidthBytes) {
      return [];
    }

    return planForwardingDecisions({
      strategy: this.strategy,
      storedBundles: this.store.listBundles(),
      connectedPeers: this.listPeers(),
      nowMs,
    });
  }

  /** Produces a forwarded copy with `hopCount + 1` while keeping ciphertext untouched! */
  prepareForwardedCopy(decision: ForwardingDecision, nowMs: number = Date.now()): MeshBundle | null {
    const rec = this.store.getBundle(decision.bundleId);
    if (!rec) return null;
    if (rec.bundle.header.hopCount >= rec.bundle.header.maxHops) return null;

    const copy = structuredClone(rec.bundle);
    copy.header.hopCount += 1;
    copy.header.remainingCopies = decision.assignedCopies;
    copy.header.lastRelayTag = this.deviceTag;

    this.store.markForwardedTo(
      decision.bundleId,
      decision.targetPeerTag,
      decision.isDirectDelivery ? rec.bundle.header.remainingCopies : decision.remainingLocalCopies
    );
    this.dailyBytesForwarded += rec.sizeBytes;
    this.totalForwarded += 1;
    this.lastForwardAtMs = nowMs;

    this.store.recordEvent({
      id: generateUuidV7(nowMs),
      bundleId: copy.header.bundleId,
      originalMessageId: copy.header.originalMessageId,
      eventType: "forwarded",
      fromDeviceTag: this.deviceTag,
      toDeviceTag: decision.targetPeerTag,
      hopIndex: copy.header.hopCount,
      transport: "nearby_native",
      reason: decision.reason,
      recordedAtMs: nowMs,
    });
    return copy;
  }

  getDiagnostics(): MeshDiagnosticsSnapshot {
    const all = this.store.listBundles();
    const relayBundles = all.filter((r) => !r.isOwnOutgoing).length;
    return {
      deviceTag: this.deviceTag,
      relayEnabled: this.policy.enabled,
      connectedPeers: this.peers.size,
      storedBundles: all.length,
      relayBundles,
      ownBundles: all.length - relayBundles,
      relayStorageUsedBytes: this.store.getRelayStorageUsageBytes(),
      relayStorageLimitBytes: this.policy.maxStorageBytes,
      totalForwarded: this.totalForwarded,
      totalDeliveredToSelf: this.totalDeliveredToSelf,
      duplicatesSuppressed: this.duplicatesSuppressed,
      expiredCount: this.expiredCount,
      rejectedCount: this.rejectedCount,
      lastForwardAtMs: this.lastForwardAtMs,
    };
  }
}
