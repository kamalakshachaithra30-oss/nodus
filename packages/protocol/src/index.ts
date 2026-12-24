// =============================================================================
// @nodus/protocol — Transport-Independent Unified Communication Contracts
//
// Core invariant:
//   ONE ACCOUNT. ONE INBOX. ONE CONVERSATION. EVERY CONNECTION.
//
// Online, Offline, Nearby P2P, and Store-and-Forward Mesh are transport
// adapters under ONE canonical conversation timeline and delivery state machine.
//
// NOTE: Phase 1 establishes the contracts, state machine, deduplication key
// helpers, and route-selection rules. Full Socket.IO, IndexedDB, WebRTC, and
// Mesh implementations land in Phases 2–6.
// =============================================================================

export type TransportKind =
  | "cloud"
  | "webrtc_p2p"
  | "nearby_native"
  | "mesh_relay";

export type ConversationType = "direct" | "group" | "channel" | "saved";

export type MessageType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "voice"
  | "file"
  | "system"
  | "event_card"
  | "task_card";

export type DeliveryState =
  | "draft"
  | "queued_local"
  | "sending_server"
  | "relay_pending"
  | "relay_accepted"
  | "server_stored"
  | "recipient_delivered"
  | "read"
  | "failed_retryable"
  | "failed_permanent"
  | "expired";

export interface ConversationRef {
  id: string;
  type: ConversationType;
  directPairKey?: string | null;
  title: string | null;
  isE2ee: boolean;
  workspaceEnabled: boolean;
  lastMessageAt: string;
  createdAt: string;
}

export interface ConversationParticipant {
  conversationId: string;
  userId: string;
  role: "owner" | "admin" | "member";
  joinedAt: string;
  leftAt: string | null;
  mutedUntil: string | null;
  isArchived: boolean;
  isPinned: boolean;
  unreadCount: number;
}

export interface DeviceIdentity {
  deviceId: string;
  userId: string;
  platform: "web" | "pwa" | "android" | "ios" | "desktop";
  publicSigningKeyHex?: string;
  publicKeyAgreementHex?: string;
}

export interface CanonicalMessageEnvelope {
  /** Server or local canonical ID (UUIDv7 in Phase 2+) */
  id: string;
  /** Client-generated UUIDv7 used for idempotency & route deduplication */
  clientMsgId: string;
  conversationId: string;
  senderId: string;
  senderDeviceId: string | null;
  messageType: MessageType;
  /** Plaintext for non-E2EE conversations; null when isEncrypted = true */
  body: string | null;
  isEncrypted: boolean;
  originTransport: TransportKind;
  deliveryState: DeliveryState;
  replyToId: string | null;
  clientCreatedAt: string;
  serverCreatedAt: string | null;
}

export interface RelayEnvelopeHeader {
  version: 1;
  type: "data" | "ack";
  envelopeId: string;
  senderTag: string;
  recipientTag: string;
  createdAtMs: number;
  expiresAtMs: number;
  ttlHops: number;
  hopCount: number;
  payloadBase64Url: string;
  signatureBase64Url: string;
}

/**
 * Valid transitions strictly prevent prematurely marking a message as
 * `recipient_delivered` before a verified recipient ACK arrives.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<DeliveryState, readonly DeliveryState[]>> = {
  draft: ["queued_local"],
  queued_local: [
    "sending_server",
    "relay_pending",
    "recipient_delivered",
    "failed_retryable",
    "failed_permanent",
  ],
  sending_server: [
    "server_stored",
    "recipient_delivered",
    "failed_retryable",
    "failed_permanent",
  ],
  relay_pending: ["relay_accepted", "failed_retryable", "failed_permanent", "expired"],
  relay_accepted: ["recipient_delivered", "expired"],
  server_stored: ["recipient_delivered", "read"],
  recipient_delivered: ["read"],
  read: [],
  failed_retryable: ["queued_local", "failed_permanent"],
  failed_permanent: [],
  expired: ["queued_local"],
};

export function canTransitionDeliveryState(
  from: DeliveryState,
  to: DeliveryState
): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** True only when the recipient's device has actually acknowledged receipt. */
export function isConfirmedDelivered(state: DeliveryState): boolean {
  return state === "recipient_delivered" || state === "read";
}

/** Canonical deduplication key shared across Cloud, P2P, and Mesh routes. */
export function messageDedupKey(
  conversationId: string,
  senderId: string,
  clientMsgId: string
): string {
  return `${conversationId}:${senderId}:${clientMsgId}`;
}

/** Canonical deterministic pair key preventing duplicate 1:1 conversations. */
export function buildDirectPairKey(userA: string, userB: string): string {
  return userA < userB ? `${userA}:${userB}` : `${userB}:${userA}`;
}

export interface TransportHealth {
  kind: TransportKind;
  available: boolean;
  connected: boolean;
  estimatedRttMs?: number;
  supportsPayloadBytes?: number;
  reason?: string;
}

export interface RouteDecisionInput {
  transports: TransportHealth[];
  payloadBytes: number;
  allowMeshRelay: boolean;
  maxMeshPayloadBytes?: number;
}

/**
 * Unified adaptive route selector (Phase 1 baseline rule).
 * Order: Healthy direct P2P/nearby → Cloud → Opt-in Mesh Relay → Local queue.
 */
export function selectBestTransport(
  input: RouteDecisionInput
): TransportKind | "offline_queue" {
  const maxMeshBytes = input.maxMeshPayloadBytes ?? 256 * 1024;
  const byKind = new Map<TransportKind, TransportHealth>(
    input.transports.map((t) => [t.kind, t])
  );

  const directCandidates: TransportKind[] = ["nearby_native", "webrtc_p2p"];
  for (const kind of directCandidates) {
    const t = byKind.get(kind);
    if (
      t?.available &&
      t.connected &&
      (t.estimatedRttMs === undefined || t.estimatedRttMs <= 200) &&
      (t.supportsPayloadBytes === undefined ||
        input.payloadBytes <= t.supportsPayloadBytes)
    ) {
      return kind;
    }
  }

  const cloud = byKind.get("cloud");
  if (cloud?.available && cloud.connected) {
    return "cloud";
  }

  const mesh = byKind.get("mesh_relay");
  if (
    input.allowMeshRelay &&
    mesh?.available &&
    mesh.connected &&
    input.payloadBytes <= maxMeshBytes
  ) {
    return "mesh_relay";
  }

  return "offline_queue";
}

// -----------------------------------------------------------------------------
// Architectural Service Interfaces (implemented in Phases 2–6)
// -----------------------------------------------------------------------------
export interface OfflineStorageAdapter {
  readonly isAvailable: boolean;
  getCachedConversations(userId: string): Promise<ConversationRef[]>;
  getPendingOutboxCount(userId: string): Promise<number>;
  clearUserScope(userId: string): Promise<void>;
}

export interface RealtimeConnectionService {
  readonly status: "disconnected" | "connecting" | "connected" | "error";
  connect(accessToken: string, deviceId: string): Promise<void>;
  disconnect(): void;
}

export interface MessageService {
  listConversations(): Promise<ConversationRef[]>;
  getOutboxCount(): Promise<number>;
}

export interface TransportAdapter {
  readonly kind: TransportKind;
  getHealth(): TransportHealth;
}

/**
 * Generates an RFC 9562 UUIDv7 (time-ordered, globally unique) using CSPRNG.
 * Works identically in Node.js 22+ and all modern browsers with zero deps.
 */
export function generateUuidV7(nowMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  const webCrypto = (
    globalThis as { crypto?: { getRandomValues(arr: Uint8Array): Uint8Array } }
  ).crypto;
  if (!webCrypto) {
    throw new Error("Secure crypto.getRandomValues is required to generate UUIDv7.");
  }
  webCrypto.getRandomValues(bytes);

  const ts = BigInt(nowMs);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // Version 7
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  // Variant RFC 4122 (10xx)
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

/**
 * Computes exponential backoff delay with bounded jitter for offline outbox
 * retries so reconnecting clients never thundering-herd the backend.
 */
export function computeRetryDelayMs(
  attempt: number,
  baseMs: number = 1_500,
  maxMs: number = 60_000,
  randomFactor: number = Math.random()
): number {
  const safeAttempt = Math.max(0, Math.min(attempt, 10));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
  const jitter = exp * 0.25 * Math.max(0, Math.min(1, randomFactor));
  return Math.round(Math.min(maxMs, exp + jitter));
}

export interface OrderableMessageRef {
  clientMsgId: string;
  clientCreatedAt: string;
  serverSeq?: number;
}

/**
 * Deterministic ordering rule for unified timelines:
 *   1. If both messages have authoritative `serverSeq`, compare by serverSeq?
 *      NO — offline messages composed earlier preserve composition order via
 *      (clientCreatedAt, clientMsgId), while serverSeq powers delta checkpoints.
 *   2. Exact tie-breaker uses lexicographical UUIDv7 `clientMsgId`.
 */
export function compareMessagesChronologically(
  a: OrderableMessageRef,
  b: OrderableMessageRef
): number {
  const ta = Date.parse(a.clientCreatedAt);
  const tb = Date.parse(b.clientCreatedAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.clientMsgId.localeCompare(b.clientMsgId);
}

/**
 * Classifies whether a server error code should halt automatic retries
 * (permanent rejection) or stay queued for exponential backoff retry.
 */
export function isPermanentSyncError(status: number, code?: string): boolean {
  if (code === "FORBIDDEN" || code === "VALIDATION_ERROR" || code === "NOT_FOUND") {
    return true;
  }
  if (status === 400 || status === 403 || status === 404 || status === 413) {
    return true;
  }
  return false;
}

// -----------------------------------------------------------------------------
// Phase 4: WebRTC Pairing Checksums, Safety Fingerprints & Multi-Part QR Frames
// -----------------------------------------------------------------------------

interface SubtleLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

interface TextEncoderLike {
  encode(input: string): Uint8Array;
}

function getSubtleCrypto(): SubtleLike {
  const c = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto;
  if (!c?.subtle) {
    throw new Error("WebCrypto subtle API is required for pairing verification.");
  }
  return c.subtle;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes =
    typeof input === "string"
      ? new (globalThis as unknown as { TextEncoder: new () => TextEncoderLike }).TextEncoder().encode(input)
      : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await getSubtleCrypto().digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

/**
 * Formats a SHA-256 hex digest into a human-readable 24-character safety code
 * grouped in blocks of 4 so two users can verify pairing visually.
 */
export function formatSafetyFingerprint(hexDigest: string): string {
  const clean = hexDigest.replace(/[^a-f0-9]/gi, "").toUpperCase().slice(0, 24);
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return groups.join("-");
}

export function isPairingExpired(expiresAtMs: number, nowMs: number = Date.now()): boolean {
  return !Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs;
}

export interface MultiPartQrChunk {
  prefix: "NODUSQR1";
  id: string;
  index: number;
  total: number;
  data: string;
}

/**
 * Splits a large encoded QR payload (e.g., offline WebRTC SDP offer/answer)
 * into scanner-friendly chunks (`NODUSQR1|<id>|<index>/<total>|<data>`).
 */
export function splitPayloadForQr(
  encodedPayload: string,
  pairingId: string,
  maxChunkChars: number = 900
): string[] {
  if (encodedPayload.length <= maxChunkChars) {
    return [`NODUSQR1|${pairingId}|1/1|${encodedPayload}`];
  }
  const total = Math.ceil(encodedPayload.length / maxChunkChars);
  const frames: string[] = [];
  for (let i = 0; i < total; i++) {
    const slice = encodedPayload.slice(i * maxChunkChars, (i + 1) * maxChunkChars);
    frames.push(`NODUSQR1|${pairingId}|${i + 1}/${total}|${slice}`);
  }
  return frames;
}

export function parseQrChunkFrame(raw: string): MultiPartQrChunk | null {
  if (!raw.startsWith("NODUSQR1|")) return null;
  const parts = raw.split("|");
  if (parts.length < 4) return null;
  const id = parts[1] ?? "";
  const ratio = (parts[2] ?? "").split("/");
  if (ratio.length !== 2) return null;
  const index = Number(ratio[0]);
  const total = Number(ratio[1]);
  const data = parts.slice(3).join("|");
  if (
    !id ||
    !Number.isInteger(index) ||
    !Number.isInteger(total) ||
    index < 1 ||
    total < 1 ||
    index > total
  ) {
    return null;
  }
  return { prefix: "NODUSQR1", id, index, total, data };
}

export interface AdaptiveRouteInput {
  isPeerTrusted: boolean;
  isDirectDataChannelOpen: boolean;
  isDirectConnectionHealthy: boolean;
  isCloudConnected: boolean;
  isServerReachable: boolean;
  preferDirect: boolean;
}

/**
 * Phase 4 Adaptive Route Policy:
 * Uses paired, open, healthy WebRTC P2P data channel when preferred & ready;
 * falls back to Cloud (Socket.IO / REST); otherwise keeps message in offline outbox.
 */
export * from "./nearby-protocol.js";

export function selectAdaptiveMessageRoute(
  input: AdaptiveRouteInput
): "webrtc_p2p" | "cloud" | "offline_queue" {
  if (
    input.preferDirect &&
    input.isPeerTrusted &&
    input.isDirectDataChannelOpen &&
    input.isDirectConnectionHealthy
  ) {
    return "webrtc_p2p";
  }
  if (input.isCloudConnected || input.isServerReachable) {
    return "cloud";
  }
  return "offline_queue";
}
