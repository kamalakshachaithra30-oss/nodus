// =============================================================================
// @nodus/protocol — Phase 5 Native Nearby Radio Wire Protocol (v1)
//
// Shared across Web (WebRTC), Android (Google Nearby Connections / Kotlin),
// and iOS (Network.framework / Core Bluetooth / optional Wi-Fi Aware / Swift).
//
// Security invariants:
//   - Discovery beacons carry ONLY rotating anonymous tags — never email,
//     username, display name, or user UUID before pairing & authentication.
//   - Version negotiation happens on handshake before any message frames flow.
//   - Message ACK (`persisted`) is emitted ONLY after the receiver durably
//     commits the envelope to SQLite / IndexedDB — never on radio send!
//   - Framing: 4-byte unsigned big-endian length prefix + UTF-8 JSON payload.
// =============================================================================

import type { CanonicalMessageEnvelope, TransportKind } from "./index.js";

export const NEARBY_PROTOCOL_VERSION = 1 as const;
export const NEARBY_MIN_SUPPORTED_VERSION = 1 as const;
export const NEARBY_SERVICE_ID = "app.nodus.nearby.v1" as const;
export const NEARBY_BONJOUR_TYPE = "_nodus-nearby._tcp" as const;

export const NEARBY_MAX_CONTROL_FRAME_BYTES = 64 * 1024; // 64 KB
export const NEARBY_MAX_MESSAGE_FRAME_BYTES = 256 * 1024; // 256 KB
export const NEARBY_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB native cap
export const NEARBY_ATTACHMENT_CHUNK_BYTES = 32 * 1024; // 32 KB chunks
export const NEARBY_MAX_CONCURRENT_PEERS = 6 as const;
export const NEARBY_BEACON_TTL_MS = 15 * 60 * 1000; // 15 min rotating anonymous tag

export type NearbyRadioState = "on" | "off" | "unauthorized" | "unsupported" | "unknown";

export type NearbyPermissionState = "granted" | "denied" | "restricted" | "undetermined" | "not_required";

export interface NearbyRadioStatus {
  platform: "android" | "ios" | "web";
  bluetooth: NearbyRadioState;
  wifi: NearbyRadioState;
  wifiAware: NearbyRadioState;
  locationService: NearbyRadioState;
  permissions: {
    bluetoothScan: NearbyPermissionState;
    bluetoothAdvertise: NearbyPermissionState;
    bluetoothConnect: NearbyPermissionState;
    nearbyWifiDevices: NearbyPermissionState;
    localNetwork: NearbyPermissionState;
    notifications: NearbyPermissionState;
    location: NearbyPermissionState;
  };
  canAdvertise: boolean;
  canDiscover: boolean;
  foregroundServiceActive: boolean;
  blockingReasons: NormalizedNearbyErrorCode[];
}

export type NormalizedNearbyErrorCode =
  | "PERMISSION_DENIED"
  | "BLUETOOTH_DISABLED"
  | "WIFI_DISABLED"
  | "LOCATION_DISABLED"
  | "WIFI_AWARE_UNSUPPORTED"
  | "LOCAL_NETWORK_DENIED"
  | "RADIO_UNAVAILABLE"
  | "DEVICE_NOT_SUPPORTED"
  | "PLAY_SERVICES_UNAVAILABLE"
  | "ALREADY_ACTIVE"
  | "PEER_NOT_FOUND"
  | "CONNECTION_REJECTED"
  | "CONNECTION_LOST"
  | "PROTOCOL_MISMATCH"
  | "AUTH_FAILED"
  | "PEER_REVOKED"
  | "TRANSFER_TOO_LARGE"
  | "TRANSFER_CANCELLED"
  | "INTEGRITY_MISMATCH"
  | "RATE_LIMITED"
  | "BACKGROUND_SUSPENDED"
  | "NATIVE_MODULE_MISSING"
  | "UNKNOWN_ERROR";

export interface NormalizedNearbyError {
  code: NormalizedNearbyErrorCode;
  message: string;
  recoverable: boolean;
  requiresUserAction: "grant_permission" | "enable_bluetooth" | "enable_wifi" | "open_settings" | "retry" | "none";
  platformDetail?: string;
}

export type NearbyConnectionState =
  | "discovered"
  | "requesting"
  | "awaiting_approval"
  | "authenticating"
  | "connected"
  | "unstable"
  | "disconnected"
  | "rejected"
  | "failed";

export interface AnonymousDiscoveryBeacon {
  /** Protocol version */
  v: number;
  /** Rotating ephemeral tag — NEVER account ID, email, or username */
  beaconTag: string;
  /** Device category hint for UI badge */
  platform: "android" | "ios" | "web" | "unknown";
  /** Capabilities bitmask (1=msg, 2=file, 4=ble_only, 8=wifi_direct, 16=wifi_aware) */
  caps: number;
  /** Expiration epoch ms */
  expiresAtMs: number;
}

export const NEARBY_CAP_MESSAGE = 1;
export const NEARBY_CAP_FILE = 2;
export const NEARBY_CAP_BLE_ONLY = 4;
export const NEARBY_CAP_WIFI_DIRECT = 8;
export const NEARBY_CAP_WIFI_AWARE = 16;

export interface NearbyWireHello {
  type: "hello";
  v: number;
  minV: number;
  maxV: number;
  endpointTag: string;
  platform: "android" | "ios" | "web";
  transport: TransportKind;
  nonce: string;
  devicePublicKeySpki?: string;
  supportsAttachments: boolean;
  maxFrameBytes: number;
}

export interface NearbyWireAuthChallenge {
  type: "auth_challenge";
  v: number;
  challengeId: string;
  challengeNonce: string;
  pairingFingerprint: string;
  /** Revealed ONLY after hello handshake, encrypted at link layer */
  claimedDeviceId: string;
  claimedDeviceName: string;
}

export interface NearbyWireAuthResponse {
  type: "auth_response";
  v: number;
  challengeId: string;
  accepted: boolean;
  /** Signature over challengeNonce using Keystore/Keychain identity key (base64) */
  signatureBase64: string;
  devicePublicKeySpki?: string;
  reason?: string;
}

export interface NearbyWireMessage {
  type: "message";
  v: number;
  frameId: string;
  envelope: CanonicalMessageEnvelope;
  /** SHA-256 hex digest of canonical body/metadata for integrity verification */
  integritySha256: string;
}

export interface NearbyWireMessageAck {
  type: "message_ack";
  v: number;
  frameId: string;
  clientMsgId: string;
  conversationId: string;
  /**
   * Receiver emits `persisted` ONLY after durable local DB write.
   * `duplicate` confirms it was already safely persisted previously.
   */
  status: "persisted" | "duplicate" | "rejected";
  recipientDeviceId: string;
  persistedAt: string;
  reason?: string;
}

export interface NearbyWireFileMeta {
  type: "file_meta";
  v: number;
  transferId: string;
  conversationId: string;
  clientMsgId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  chunkSizeBytes: number;
  sha256Hex: string;
}

export interface NearbyWireFileChunk {
  type: "file_chunk";
  v: number;
  transferId: string;
  chunkIndex: number;
  totalChunks: number;
  dataBase64: string;
}

export interface NearbyWireFileAck {
  type: "file_ack";
  v: number;
  transferId: string;
  status: "chunk_ok" | "verified_persisted" | "rejected" | "integrity_failed";
  lastChunkIndex?: number;
  reason?: string;
}

export interface NearbyWireTransferCancel {
  type: "transfer_cancel";
  v: number;
  transferId: string;
  reason?: string;
}

export interface NearbyWirePing {
  type: "ping";
  v: number;
  ts: number;
}

export interface NearbyWirePong {
  type: "pong";
  v: number;
  ts: number;
}

export interface NearbyWireDisconnect {
  type: "disconnect";
  v: number;
  reason?: string;
}

export type NearbyWireFrame =
  | NearbyWireHello
  | NearbyWireAuthChallenge
  | NearbyWireAuthResponse
  | NearbyWireMessage
  | NearbyWireMessageAck
  | NearbyWireFileMeta
  | NearbyWireFileChunk
  | NearbyWireFileAck
  | NearbyWireTransferCancel
  | NearbyWirePing
  | NearbyWirePong
  | NearbyWireDisconnect;

const VALID_FRAME_TYPES = new Set<NearbyWireFrame["type"]>([
  "hello",
  "auth_challenge",
  "auth_response",
  "message",
  "message_ack",
  "file_meta",
  "file_chunk",
  "file_ack",
  "transfer_cancel",
  "ping",
  "pong",
  "disconnect",
]);

/**
 * Negotiates the highest mutually supported nearby protocol version.
 * Returns null when peers are incompatible.
 */
export function negotiateProtocolVersion(
  localMin: number,
  localMax: number,
  remoteMin: number,
  remoteMax: number
): number | null {
  const high = Math.min(localMax, remoteMax);
  const low = Math.max(localMin, remoteMin);
  if (low > high || !Number.isInteger(high) || high < 1) {
    return null;
  }
  return high;
}

/**
 * Encodes a wire frame as UTF-8 JSON with a 4-byte unsigned big-endian length header.
 * Safe across JS, Kotlin (`ByteBuffer.BIG_ENDIAN`), and Swift (`UInt32.bigEndian`).
 */
export function encodeFramedPayload(frame: NearbyWireFrame): Uint8Array {
  const encoder = new (globalThis as unknown as {
    TextEncoder: new () => { encode(input: string): Uint8Array };
  }).TextEncoder();
  const body = encoder.encode(JSON.stringify(frame));
  const maxBytes =
    frame.type === "message" || frame.type === "file_chunk"
      ? NEARBY_MAX_MESSAGE_FRAME_BYTES
      : NEARBY_MAX_CONTROL_FRAME_BYTES;
  if (body.byteLength > maxBytes) {
    throw new Error(`Nearby frame (${body.byteLength} bytes) exceeds limit (${maxBytes}).`);
  }
  const out = new Uint8Array(4 + body.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.byteLength, false); // big-endian
  out.set(body, 4);
  return out;
}

/**
 * Decodes one length-prefixed wire frame and validates its structural fields.
 * Rejects truncated, oversized, malformed, or unknown-type frames.
 */
export function decodeFramedPayload(bytes: Uint8Array): {
  frame: NearbyWireFrame | null;
  error?: NormalizedNearbyErrorCode;
} {
  if (bytes.byteLength < 5) {
    return { frame: null, error: "UNKNOWN_ERROR" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0, false);
  if (length === 0 || length > NEARBY_MAX_MESSAGE_FRAME_BYTES) {
    return { frame: null, error: "TRANSFER_TOO_LARGE" };
  }
  if (bytes.byteLength < 4 + length) {
    return { frame: null, error: "UNKNOWN_ERROR" };
  }
  try {
    const decoder = new (globalThis as unknown as {
      TextDecoder: new () => { decode(input: Uint8Array): string };
    }).TextDecoder();
    const json = decoder.decode(bytes.subarray(4, 4 + length));
    const parsed = JSON.parse(json) as Partial<NearbyWireFrame>;
    if (!parsed || typeof parsed !== "object") {
      return { frame: null, error: "UNKNOWN_ERROR" };
    }
    if (typeof parsed.v !== "number" || !Number.isInteger(parsed.v) || parsed.v < 1) {
      return { frame: null, error: "PROTOCOL_MISMATCH" };
    }
    if (typeof parsed.type !== "string" || !VALID_FRAME_TYPES.has(parsed.type as NearbyWireFrame["type"])) {
      return { frame: null, error: "PROTOCOL_MISMATCH" };
    }
    return { frame: parsed as NearbyWireFrame };
  } catch {
    return { frame: null, error: "UNKNOWN_ERROR" };
  }
}

/**
 * Builds a compact anonymous endpoint name suitable for BLE/Nearby advertising
 * (`ND1:<platform>:<tag>`) — contains ZERO PII or account identifiers.
 */
export function formatAnonymousEndpointName(
  platform: "android" | "ios" | "web",
  randomTagHex: string
): string {
  const shortPlatform = platform === "android" ? "A" : platform === "ios" ? "I" : "W";
  const cleanTag = randomTagHex.replace(/[^a-f0-9]/gi, "").toLowerCase().slice(0, 12);
  if (cleanTag.length < 6) {
    throw new Error("Anonymous discovery tag must contain at least 6 hex characters.");
  }
  return `ND1:${shortPlatform}:${cleanTag}`;
}

export function parseAnonymousEndpointName(name: string): {
  version: number;
  platform: "android" | "ios" | "web" | "unknown";
  beaconTag: string;
} | null {
  const match = /^ND(\d+):([AIW]):([a-f0-9]{6,24})$/i.exec(name.trim());
  if (!match) return null;
  const version = Number(match[1]);
  const p = (match[2] ?? "").toUpperCase();
  const platform = p === "A" ? "android" : p === "I" ? "ios" : p === "W" ? "web" : "unknown";
  return {
    version,
    platform,
    beaconTag: (match[3] ?? "").toLowerCase(),
  };
}

/** Maps platform error codes into one normalized actionable error structure. */
export function normalizeNearbyError(
  code: NormalizedNearbyErrorCode,
  platformDetail?: string
): NormalizedNearbyError {
  switch (code) {
    case "PERMISSION_DENIED":
      return {
        code,
        message: "Nearby radio permissions are required to discover or connect to nearby devices.",
        recoverable: true,
        requiresUserAction: "grant_permission",
        platformDetail,
      };
    case "BLUETOOTH_DISABLED":
      return {
        code,
        message: "Bluetooth is turned off. Please enable Bluetooth in system settings to continue.",
        recoverable: true,
        requiresUserAction: "enable_bluetooth",
        platformDetail,
      };
    case "WIFI_DISABLED":
      return {
        code,
        message: "Wi-Fi is turned off. Please enable Wi-Fi for high-bandwidth nearby communication.",
        recoverable: true,
        requiresUserAction: "enable_wifi",
        platformDetail,
      };
    case "LOCATION_DISABLED":
      return {
        code,
        message: "Location services are required by this Android version for nearby scanning.",
        recoverable: true,
        requiresUserAction: "open_settings",
        platformDetail,
      };
    case "LOCAL_NETWORK_DENIED":
      return {
        code,
        message: "Local Network permission is denied. Enable it in iOS Settings → Nodus.",
        recoverable: true,
        requiresUserAction: "open_settings",
        platformDetail,
      };
    case "WIFI_AWARE_UNSUPPORTED":
      return {
        code,
        message: "Wi-Fi Aware is not supported or entitled on this device. Falling back to Network.framework P2P.",
        recoverable: true,
        requiresUserAction: "none",
        platformDetail,
      };
    case "PLAY_SERVICES_UNAVAILABLE":
      return {
        code,
        message: "Google Play Services Nearby Connections is unavailable on this Android device.",
        recoverable: false,
        requiresUserAction: "none",
        platformDetail,
      };
    case "PROTOCOL_MISMATCH":
      return {
        code,
        message: "The nearby device uses an incompatible Nodus protocol version.",
        recoverable: false,
        requiresUserAction: "none",
        platformDetail,
      };
    case "PEER_REVOKED":
    case "AUTH_FAILED":
      return {
        code,
        message: "Device identity verification failed or pairing was revoked.",
        recoverable: false,
        requiresUserAction: "none",
        platformDetail,
      };
    case "BACKGROUND_SUSPENDED":
      return {
        code,
        message: "Nearby radio discovery was paused by the operating system in the background.",
        recoverable: true,
        requiresUserAction: "retry",
        platformDetail,
      };
    case "TRANSFER_TOO_LARGE":
      return {
        code,
        message: "Payload exceeds the nearby transfer size limit.",
        recoverable: false,
        requiresUserAction: "none",
        platformDetail,
      };
    case "INTEGRITY_MISMATCH":
      return {
        code,
        message: "Received data failed SHA-256 integrity verification and was rejected.",
        recoverable: true,
        requiresUserAction: "retry",
        platformDetail,
      };
    case "NATIVE_MODULE_MISSING":
      return {
        code,
        message: "Native nearby module is unavailable in Expo Go. Use an Expo development build.",
        recoverable: false,
        requiresUserAction: "none",
        platformDetail,
      };
    default:
      return {
        code,
        message: platformDetail || "Nearby communication encountered an error.",
        recoverable: code === "CONNECTION_LOST" || code === "TRANSFER_CANCELLED" || code === "RATE_LIMITED",
        requiresUserAction: "retry",
        platformDetail,
      };
  }
}

/**
 * Validates that an incoming attachment transfer stays within native limits
 * and computes chunk metadata.
 */
export function validateAttachmentTransfer(sizeBytes: number): {
  valid: boolean;
  totalChunks: number;
  chunkSizeBytes: number;
  error?: NormalizedNearbyErrorCode;
} {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, totalChunks: 0, chunkSizeBytes: NEARBY_ATTACHMENT_CHUNK_BYTES, error: "UNKNOWN_ERROR" };
  }
  if (sizeBytes > NEARBY_MAX_ATTACHMENT_BYTES) {
    return { valid: false, totalChunks: 0, chunkSizeBytes: NEARBY_ATTACHMENT_CHUNK_BYTES, error: "TRANSFER_TOO_LARGE" };
  }
  return {
    valid: true,
    totalChunks: Math.ceil(sizeBytes / NEARBY_ATTACHMENT_CHUNK_BYTES),
    chunkSizeBytes: NEARBY_ATTACHMENT_CHUNK_BYTES,
  };
}
