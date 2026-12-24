// =============================================================================
// @nodus/mesh-core — Phase 6 Store-and-Forward DTN Bundle Format & Policy
//
// Core invariant:
//   - Relays see ONLY minimal routing metadata (never plaintext content).
//   - Original message ID, conversation ID, sender identity, timestamp, and
//     encrypted payload remain immutable across every hop.
//   - Only RECIPIENT_PERSISTED confirms recipient delivery.
// =============================================================================

import { generateUuidV7, sha256Hex } from "@nodus/protocol";

export const MESH_PROTOCOL_VERSION = 1 as const;

export const MESH_LIMITS = {
  MAX_BUNDLE_BYTES: 256 * 1024, // 256 KB text/control bundle cap
  MAX_ATTACHMENT_BYTES: 10 * 1024 * 1024, // 10 MB attachment manifest cap
  ATTACHMENT_CHUNK_BYTES: 32 * 1024, // 32 KB encrypted chunks
  DEFAULT_TTL_MS: 24 * 60 * 60 * 1000, // 24 hours
  MAX_TTL_MS: 72 * 60 * 60 * 1000, // 72 hours hard cap
  DEFAULT_MAX_HOPS: 5,
  HARD_MAX_HOPS: 10,
  DEFAULT_SPRAY_COPIES: 4,
  HARD_MAX_COPIES: 8,
  DEFAULT_RELAY_STORAGE_BYTES: 50 * 1024 * 1024, // 50 MB
  DEFAULT_MAX_STORED_BUNDLES: 500,
  DEFAULT_MAX_PEERS: 6,
  DEFAULT_DAILY_BANDWIDTH_BYTES: 100 * 1024 * 1024, // 100 MB/day
} as const;

export type MeshPriority = "critical" | "high" | "normal" | "low";

export const MESH_PRIORITY_WEIGHT: Readonly<Record<MeshPriority, number>> = {
  critical: 4,
  high: 3,
  normal: 2,
  low: 1,
};

/**
 * Six distinct acknowledgement types.
 * CRITICAL RULE: ONLY `RECIPIENT_PERSISTED` establishes recipient delivery!
 */
export type MeshAckType =
  | "BUNDLE_RECEIVED"
  | "RELAY_STORED"
  | "BUNDLE_FORWARDED"
  | "RECIPIENT_PERSISTED"
  | "SERVER_SYNCHRONIZED"
  | "MESSAGE_READ";

export type MeshDisplayDeliveryState =
  | "saved_local"
  | "waiting_for_peer"
  | "stored_by_relay"
  | "travelling_mesh"
  | "recipient_received"
  | "delivered"
  | "read"
  | "server_synchronized"
  | "expired"
  | "failed";

export interface MeshEncryptedPayload {
  /** Standard WebCrypto algorithm identifier (never custom crypto) */
  algorithm: "ECDH-P256-AES-256-GCM";
  /** Ephemeral sender public key (SPKI base64) used for ECDH derivation */
  ephemeralPublicKeySpki: string;
  /** 96-bit random IV (base64) */
  ivBase64: string;
  /** AES-256-GCM ciphertext + auth tag (base64) */
  ciphertextBase64: string;
}

export interface MeshAttachmentManifest {
  attachmentId: string;
  encryptedMimeHint: string;
  totalBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  ciphertextSha256: string;
}

export interface MeshBundleHeader {
  protocolVersion: typeof MESH_PROTOCOL_VERSION;
  bundleId: string;
  /** Preserves exact Phase 2–5 canonical message ID (`clientMsgId`) */
  originalMessageId: string;
  /** Preserves exact Phase 2–5 canonical conversation ID */
  conversationId: string;
  /** Rotating/opaque sender identity tag */
  senderTag: string;
  /** Sender device ID (UUID) */
  senderDeviceId: string;
  /** Rotating/opaque recipient routing tag */
  recipientTag: string;
  /** Optional recipient device hint for direct-delivery shortcut */
  recipientDeviceId: string | null;
  createdAtMs: number;
  expiresAtMs: number;
  /** Mutable by relays strictly upward; forwarding halts at hopCount >= maxHops */
  hopCount: number;
  maxHops: number;
  /** Spray-and-Wait remaining forwarding allowance */
  remainingCopies: number;
  priority: MeshPriority;
  kind: "text" | "attachment_manifest" | "ack";
  payloadBytes: number;
  /** SHA-256 hex over canonical immutable bundle fields + ciphertext */
  integritySha256: string;
  /** Optional last relay tag (non-authoritative routing hint) */
  lastRelayTag?: string | null;
}

export interface MeshBundle {
  header: MeshBundleHeader;
  /** Encrypted payload — relays MUST NEVER decrypt or modify this */
  encryptedPayload: MeshEncryptedPayload;
  /** Present only for attachment manifest bundles */
  attachmentManifest?: MeshAttachmentManifest;
}

export interface MeshAckEnvelope {
  ackId: string;
  ackType: MeshAckType;
  bundleId: string;
  originalMessageId: string;
  conversationId: string;
  fromDeviceTag: string;
  recipientTag: string;
  recordedAtMs: number;
  hopCount: number;
  maxHops: number;
  expiresAtMs: number;
}

export interface MeshForwardingEvent {
  id: string;
  bundleId: string;
  originalMessageId: string;
  eventType:
    | "created"
    | "received"
    | "stored_relay"
    | "forwarded"
    | "duplicate_suppressed"
    | "expired"
    | "evicted"
    | "delivered"
    | "server_synced"
    | "rejected";
  fromDeviceTag: string | null;
  toDeviceTag: string | null;
  hopIndex: number;
  transport: "nearby_native" | "webrtc_p2p" | "cloud_bridge" | "local";
  reason?: string;
  recordedAtMs: number;
}

export interface RelayPolicy {
  /** Opt-in ONLY — defaults strictly to FALSE */
  enabled: boolean;
  relayOnlyWhenCharging: boolean;
  relayOnlyOnWifi: boolean;
  allowTextBundles: boolean;
  allowAttachmentBundles: boolean;
  maxStorageBytes: number;
  maxDailyBandwidthBytes: number;
  maxStoredBundles: number;
  maxSimultaneousPeers: number;
  maxTtlMs: number;
  maxHops: number;
  maxCopies: number;
}

export const DEFAULT_RELAY_POLICY: RelayPolicy = {
  enabled: false,
  relayOnlyWhenCharging: false,
  relayOnlyOnWifi: true,
  allowTextBundles: true,
  allowAttachmentBundles: false,
  maxStorageBytes: MESH_LIMITS.DEFAULT_RELAY_STORAGE_BYTES,
  maxDailyBandwidthBytes: MESH_LIMITS.DEFAULT_DAILY_BANDWIDTH_BYTES,
  maxStoredBundles: MESH_LIMITS.DEFAULT_MAX_STORED_BUNDLES,
  maxSimultaneousPeers: MESH_LIMITS.DEFAULT_MAX_PEERS,
  maxTtlMs: MESH_LIMITS.DEFAULT_TTL_MS,
  maxHops: MESH_LIMITS.DEFAULT_MAX_HOPS,
  maxCopies: MESH_LIMITS.DEFAULT_SPRAY_COPIES,
};

/**
 * Canonical serialization covering ALL immutable bundle fields (excludes mutable
 * `hopCount`, `remainingCopies`, `lastRelayTag`, and `integritySha256`).
 */
export function canonicalImmutableBundleString(bundle: Pick<MeshBundle, "header" | "encryptedPayload" | "attachmentManifest">): string {
  const h = bundle.header;
  return JSON.stringify({
    v: h.protocolVersion,
    bundleId: h.bundleId,
    originalMessageId: h.originalMessageId,
    conversationId: h.conversationId,
    senderTag: h.senderTag,
    senderDeviceId: h.senderDeviceId,
    recipientTag: h.recipientTag,
    recipientDeviceId: h.recipientDeviceId,
    createdAtMs: h.createdAtMs,
    expiresAtMs: h.expiresAtMs,
    maxHops: h.maxHops,
    priority: h.priority,
    kind: h.kind,
    payloadBytes: h.payloadBytes,
    ephemeral: bundle.encryptedPayload.ephemeralPublicKeySpki,
    iv: bundle.encryptedPayload.ivBase64,
    ct: bundle.encryptedPayload.ciphertextBase64,
    manifest: bundle.attachmentManifest ?? null,
  });
}

export async function computeBundleIntegrity(
  bundle: Pick<MeshBundle, "header" | "encryptedPayload" | "attachmentManifest">
): Promise<string> {
  return sha256Hex(canonicalImmutableBundleString(bundle));
}

export type BundleValidationError =
  | "INVALID_FORMAT"
  | "UNSUPPORTED_VERSION"
  | "EXPIRED"
  | "HOP_LIMIT_EXCEEDED"
  | "OVERSIZED"
  | "INTEGRITY_MISMATCH"
  | "ATTACHMENT_NOT_ALLOWED"
  | "RELAY_DISABLED";

export async function validateMeshBundle(
  bundle: MeshBundle,
  nowMs: number = Date.now(),
  maxBundleBytes: number = MESH_LIMITS.MAX_BUNDLE_BYTES
): Promise<{ valid: true } | { valid: false; error: BundleValidationError }> {
  if (!bundle?.header || !bundle?.encryptedPayload) {
    return { valid: false, error: "INVALID_FORMAT" };
  }
  const h = bundle.header;
  if (h.protocolVersion !== MESH_PROTOCOL_VERSION) {
    return { valid: false, error: "UNSUPPORTED_VERSION" };
  }
  if (
    !h.bundleId ||
    !h.originalMessageId ||
    !h.conversationId ||
    !h.senderTag ||
    !h.recipientTag ||
    !bundle.encryptedPayload.ciphertextBase64 ||
    !bundle.encryptedPayload.ivBase64 ||
    !bundle.encryptedPayload.ephemeralPublicKeySpki
  ) {
    return { valid: false, error: "INVALID_FORMAT" };
  }
  if (h.payloadBytes <= 0 || h.payloadBytes > maxBundleBytes) {
    return { valid: false, error: "OVERSIZED" };
  }
  if (nowMs >= h.expiresAtMs) {
    return { valid: false, error: "EXPIRED" };
  }
  if (h.maxHops < 1 || h.maxHops > MESH_LIMITS.HARD_MAX_HOPS || h.hopCount < 0 || h.hopCount > h.maxHops) {
    return { valid: false, error: "HOP_LIMIT_EXCEEDED" };
  }
  const expected = await computeBundleIntegrity(bundle);
  if (expected !== h.integritySha256) {
    return { valid: false, error: "INTEGRITY_MISMATCH" };
  }
  return { valid: true };
}

/** Creates an outgoing ACK envelope to travel along reverse mesh path or cloud bridge. */
export function createMeshAck(params: {
  ackType: MeshAckType;
  bundle: MeshBundle;
  fromDeviceTag: string;
  nowMs?: number;
}): MeshAckEnvelope {
  const nowMs = params.nowMs ?? Date.now();
  return {
    ackId: generateUuidV7(nowMs),
    ackType: params.ackType,
    bundleId: params.bundle.header.bundleId,
    originalMessageId: params.bundle.header.originalMessageId,
    conversationId: params.bundle.header.conversationId,
    fromDeviceTag: params.fromDeviceTag,
    recipientTag: params.bundle.header.senderTag,
    recordedAtMs: nowMs,
    hopCount: 0,
    maxHops: Math.min(params.bundle.header.maxHops, MESH_LIMITS.HARD_MAX_HOPS),
    expiresAtMs: nowMs + MESH_LIMITS.DEFAULT_TTL_MS,
  };
}

/** Maps a set of verified ACKs into one honest user-facing timeline state. */
export function deriveMeshDisplayState(
  acks: ReadonlyArray<MeshAckType>,
  opts: { isExpired?: boolean; hasFailed?: boolean; isLocalOnly?: boolean } = {}
): MeshDisplayDeliveryState {
  if (acks.includes("MESSAGE_READ")) return "read";
  if (acks.includes("RECIPIENT_PERSISTED")) return "delivered";
  if (acks.includes("SERVER_SYNCHRONIZED")) return "server_synchronized";
  if (opts.hasFailed) return "failed";
  if (opts.isExpired) return "expired";
  if (acks.includes("BUNDLE_FORWARDED")) return "travelling_mesh";
  if (acks.includes("RELAY_STORED")) return "stored_by_relay";
  if (opts.isLocalOnly) return "waiting_for_peer";
  return "saved_local";
}

export function validateAttachmentManifest(manifest: MeshAttachmentManifest): {
  valid: boolean;
  error?: string;
} {
  if (!manifest.attachmentId || manifest.ciphertextSha256.length !== 64) {
    return { valid: false, error: "Invalid attachment manifest metadata." };
  }
  if (manifest.totalBytes <= 0 || manifest.totalBytes > MESH_LIMITS.MAX_ATTACHMENT_BYTES) {
    return { valid: false, error: "Attachment exceeds mesh size limit." };
  }
  const expectedChunks = Math.ceil(manifest.totalBytes / manifest.chunkSizeBytes);
  if (manifest.totalChunks !== expectedChunks) {
    return { valid: false, error: "Attachment chunk count mismatch." };
  }
  return { valid: true };
}
