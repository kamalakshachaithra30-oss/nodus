import { z } from "zod";

const DevicePlatformSchema = z.enum(["web", "pwa", "android", "ios", "desktop"]);

// -----------------------------------------------------------------------------
// Phase 4: Web-Based Nearby Communication (WebRTC Data Channels + QR Pairing)
// -----------------------------------------------------------------------------

export const PeerConnectionStatusSchema = z.enum([
  "available",
  "pairing_requested",
  "awaiting_approval",
  "establishing",
  "connected",
  "unstable",
  "disconnected",
  "unavailable",
]);
export type PeerConnectionStatus = z.infer<typeof PeerConnectionStatusSchema>;

export const TrustStatusSchema = z.enum(["trusted", "blocked", "revoked"]);
export type TrustStatus = z.infer<typeof TrustStatusSchema>;

export interface PairedDeviceRecord {
  id: string;
  userId: string;
  localDeviceId: string;
  peerUserId: string;
  peerDeviceId: string;
  peerUsername?: string;
  peerDisplayName?: string;
  peerDeviceName: string;
  peerPlatform: z.infer<typeof DevicePlatformSchema>;
  peerPublicKeySpki: string | null;
  safetyFingerprint: string;
  trustStatus: TrustStatus;
  lastConnectedAt: string | null;
  pairedAt: string;
  revokedAt: string | null;
}

export interface PairingRequestRecord {
  id: string;
  inviterUserId: string;
  inviterDeviceId: string;
  inviterDeviceName: string;
  inviterUsername?: string;
  inviterDisplayName?: string;
  inviterPublicKeySpki: string | null;
  inviterFingerprint: string;
  inviteeUserId: string | null;
  inviteeDeviceId: string | null;
  inviteeDeviceName: string | null;
  inviteePublicKeySpki: string | null;
  inviteeFingerprint: string | null;
  nonce: string;
  status: "pending" | "approved" | "rejected" | "expired" | "consumed";
  expiresAt: string;
  createdAt: string;
}

export interface PeerConnectionSessionRecord {
  id: string;
  userId: string;
  pairedDeviceId: string | null;
  peerDeviceId: string;
  connectionType: "webrtc_p2p";
  candidateType: string | null;
  rttMs: number | null;
  bytesSent: number;
  bytesReceived: number;
  disconnectReason: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceConfigurationResponse {
  iceServers: IceServerEntry[];
  hasTurn: boolean;
  expiresAt: string | null;
  note: string;
}

export const CreatePairingRequestSchema = z.object({
  deviceId: z.string().uuid(),
  deviceName: z.string().trim().min(1).max(120),
  publicKeySpki: z.string().min(32).max(2048).optional(),
  safetyFingerprint: z.string().trim().min(8).max(128),
  ttlSeconds: z.number().int().min(60).max(900).default(300),
});

export const RespondPairingRequestSchema = z.object({
  action: z.enum(["approve", "reject"]),
  deviceId: z.string().uuid(),
  deviceName: z.string().trim().min(1).max(120),
  platform: DevicePlatformSchema.default("web"),
  publicKeySpki: z.string().min(32).max(2048).optional(),
  safetyFingerprint: z.string().trim().min(8).max(128),
  nonce: z.string().min(16).max(128),
});

export const UpdatePairedDeviceSchema = z
  .object({
    peerDeviceName: z.string().trim().min(1).max(120).optional(),
    trustStatus: z.enum(["trusted", "blocked"]).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "Provide at least one field to update.",
  });

export const LogPeerSessionSchema = z.object({
  pairedDeviceId: z.string().uuid().nullable().optional(),
  peerDeviceId: z.string().uuid(),
  candidateType: z.string().max(40).nullable().optional(),
  rttMs: z.number().int().min(0).max(60000).nullable().optional(),
  bytesSent: z.number().int().min(0).default(0),
  bytesReceived: z.number().int().min(0).default(0),
  disconnectReason: z.string().max(120).nullable().optional(),
  endedAt: z.string().datetime().nullable().optional(),
});

export const DirectReceiptSyncSchema = z.object({
  messageId: z.string().uuid(),
  conversationId: z.string().uuid(),
  peerDeviceId: z.string().uuid(),
  state: z.enum(["accepted_nearby", "delivered", "read"]),
  recordedAt: z.string().datetime().optional(),
});

// WebRTC Socket.IO signaling (SDP/ICE only — NEVER chat messages!)
export const WebRtcSignalSchema = z.object({
  targetUserId: z.string().uuid(),
  targetDeviceId: z.string().uuid().optional(),
  sessionId: z.string().min(8).max(128),
  pairingId: z.string().uuid().optional(),
  signal: z.object({
    type: z.enum(["offer", "answer", "ice", "bye"]),
    sdp: z.string().max(48_000).optional(),
    candidate: z
      .object({
        candidate: z.string().max(2048),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(16).nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});
export type WebRtcSignalPayload = z.infer<typeof WebRtcSignalSchema>;

// QR Pairing Payload (NO passwords, tokens, or private keys!)
export const QrPairingPayloadSchema = z.object({
  v: z.literal(1),
  mode: z.enum(["online", "offline_offer", "offline_answer"]),
  pairingId: z.string().uuid().optional(),
  nonce: z.string().min(16).max(128),
  userId: z.string().uuid(),
  deviceId: z.string().uuid(),
  deviceName: z.string().min(1).max(120),
  platform: DevicePlatformSchema.default("web"),
  publicKeySpki: z.string().max(2048).optional(),
  fingerprint: z.string().min(8).max(128),
  sdp: z.string().max(48_000).optional(),
  expiresAtMs: z.number().int().positive(),
  checksum: z.string().min(8).max(128),
});
export type QrPairingPayload = z.infer<typeof QrPairingPayloadSchema>;

// Direct RTCDataChannel wire frames
export const DirectFileMetaSchema = z.object({
  transferId: z.string().uuid(),
  conversationId: z.string().uuid(),
  clientMsgId: z.string().uuid(),
  fileName: z.string().min(1).max(180),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive().max(10 * 1024 * 1024), // 10 MB direct web cap
  totalChunks: z.number().int().positive(),
  sha256Hex: z.string().length(64),
});
export type DirectFileMeta = z.infer<typeof DirectFileMetaSchema>;

export const NEARBY_SOCKET_EVENTS = {
  SIGNAL: "webrtc:signal",
  PAIRING_REQUESTED: "nearby:pairing_requested",
  PAIRING_UPDATED: "nearby:pairing_updated",
  DEVICE_REVOKED: "nearby:device_revoked",
} as const;
