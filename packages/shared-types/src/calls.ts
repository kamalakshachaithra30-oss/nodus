import { z } from "zod";

// -----------------------------------------------------------------------------
// Phase 8: Voice & Video Communication (1:1 WebRTC + Group SFU Architecture)
//
// Core invariant:
//   Every call carries its own `call_id` referencing the canonical existing
//   `conversation_id` — NEVER creates separate conversations or identities!
// -----------------------------------------------------------------------------

export const CALL_STATES = [
  "IDLE",
  "INITIATING",
  "RINGING",
  "ACCEPTED",
  "CONNECTING",
  "CONNECTED",
  "RECONNECTING",
  "ON_HOLD",
  "ENDING",
  "ENDED",
  "DECLINED",
  "MISSED",
  "BUSY",
  "FAILED",
  "EXPIRED",
] as const;
export const CallStateSchema = z.enum(CALL_STATES);
export type CallState = z.infer<typeof CallStateSchema>;

export const TERMINAL_CALL_STATES = new Set<CallState>([
  "ENDED",
  "DECLINED",
  "MISSED",
  "BUSY",
  "FAILED",
  "EXPIRED",
]);

const ALLOWED_CALL_TRANSITIONS: Readonly<Record<CallState, readonly CallState[]>> = {
  IDLE: ["INITIATING", "RINGING"],
  INITIATING: ["RINGING", "BUSY", "FAILED", "ENDED", "EXPIRED"],
  RINGING: ["ACCEPTED", "DECLINED", "MISSED", "BUSY", "ENDED", "FAILED", "EXPIRED"],
  ACCEPTED: ["CONNECTING", "CONNECTED", "RECONNECTING", "ENDING", "ENDED", "FAILED"],
  CONNECTING: ["CONNECTED", "RECONNECTING", "ENDING", "ENDED", "FAILED"],
  CONNECTED: ["RECONNECTING", "ON_HOLD", "ENDING", "ENDED", "FAILED"],
  RECONNECTING: ["CONNECTED", "ENDING", "ENDED", "FAILED"],
  ON_HOLD: ["CONNECTED", "ENDING", "ENDED", "FAILED"],
  ENDING: ["ENDED", "FAILED"],
  ENDED: [],
  DECLINED: [],
  MISSED: [],
  BUSY: [],
  FAILED: [],
  EXPIRED: [],
};

/** Enforces valid call lifecycle transitions (declined/ended calls can NEVER reactivate). */
export function canTransitionCallState(from: CallState, to: CallState): boolean {
  if (from === to) return true;
  return ALLOWED_CALL_TRANSITIONS[from]?.includes(to) ?? false;
}

export const CALL_MEDIA_KINDS = ["audio", "video"] as const;
export const CallMediaKindSchema = z.enum(CALL_MEDIA_KINDS);
export type CallMediaKind = z.infer<typeof CallMediaKindSchema>;

export const CALL_TYPES = ["direct", "group", "channel"] as const;
export const CallTypeSchema = z.enum(CALL_TYPES);
export type CallType = z.infer<typeof CallTypeSchema>;

export const CALL_PRIVACY_OPTIONS = [
  "everyone",
  "contacts",
  "conversation_members",
  "nobody",
] as const;
export const CallPrivacyOptionSchema = z.enum(CALL_PRIVACY_OPTIONS);
export type CallPrivacyOption = z.infer<typeof CallPrivacyOptionSchema>;

export type CallQualityLevel = "excellent" | "good" | "fair" | "poor" | "reconnecting";

/**
 * Classifies real WebRTC `getStats()` measurements into honest user-facing labels.
 * NEVER fabricates percentages when metrics are unavailable.
 */
export function classifyCallQuality(params: {
  rttMs: number | null;
  packetLossPct: number | null;
  reconnecting?: boolean;
}): CallQualityLevel {
  if (params.reconnecting) return "reconnecting";
  const rtt = params.rttMs ?? 0;
  const loss = params.packetLossPct ?? 0;
  if (rtt <= 80 && loss <= 1) return "excellent";
  if (rtt <= 180 && loss <= 3) return "good";
  if (rtt <= 350 && loss <= 7) return "fair";
  return "poor";
}

export const CALL_SOCKET_EVENTS = {
  INVITE: "call:invite",
  RINGING: "call:ringing",
  ACCEPTED: "call:accepted",
  REJECTED: "call:rejected",
  CANCELLED: "call:cancelled",
  BUSY: "call:busy",
  TIMEOUT: "call:timeout",
  ENDED: "call:ended",
  FAILED: "call:failed",
  SIGNAL: "call:signal",
  MEDIA_UPDATED: "call:media_updated",
  PARTICIPANT_JOINED: "call:participant_joined",
  PARTICIPANT_LEFT: "call:participant_left",
  SCREEN_SHARE_STARTED: "call:screen_share_started",
  SCREEN_SHARE_STOPPED: "call:screen_share_stopped",
  QUALITY_UPDATED: "call:quality_updated",
  STATE_UPDATED: "call:state_updated",
} as const;

// -----------------------------------------------------------------------------
// API & Signaling Schemas
// -----------------------------------------------------------------------------
export const InitiateCallSchema = z.object({
  conversationId: z.string().uuid(),
  mediaKind: CallMediaKindSchema.default("audio"),
  callType: CallTypeSchema.default("direct"),
  recipientUserId: z.string().uuid().optional(),
  route: z.enum(["internet_webrtc", "nearby_local", "sfu_livekit"]).default("internet_webrtc"),
});

export const CallActionSchema = z.object({
  reason: z.string().max(160).optional(),
});

export const UpdateCallPrivacySchema = z
  .object({
    allowCallsFrom: CallPrivacyOptionSchema.optional(),
    allowGroupCalls: z.boolean().optional(),
    allowCommunityCalls: z.boolean().optional(),
    silenceUnknownCallers: z.boolean().optional(),
    doNotDisturb: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one setting." });

export const CallSignalSchema = z.object({
  callId: z.string().uuid(),
  targetUserId: z.string().uuid(),
  signal: z.object({
    type: z.enum(["offer", "answer", "ice", "media_update", "screen_share", "renegotiate"]),
    sdp: z.string().max(64_000).optional(),
    candidate: z
      .object({
        candidate: z.string().max(2048),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(16).nullable().optional(),
      })
      .nullable()
      .optional(),
    audioEnabled: z.boolean().optional(),
    videoEnabled: z.boolean().optional(),
    screenSharing: z.boolean().optional(),
  }),
});
export type CallSignalPayload = z.infer<typeof CallSignalSchema>;

export const CreateGroupCallRoomSchema = z.object({
  conversationId: z.string().uuid(),
  mediaKind: CallMediaKindSchema.default("audio"),
  title: z.string().trim().max(120).optional(),
  locked: z.boolean().default(false),
});

export interface CallSessionRecord {
  id: string;
  conversationId: string;
  callType: CallType;
  mediaKind: CallMediaKind;
  route: "internet_webrtc" | "nearby_local" | "sfu_livekit";
  initiatorUserId: string;
  peerUserId: string | null;
  state: CallState;
  startedAt: string;
  connectedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  endReason: string | null;
  peerDisplayName?: string;
  peerUsername?: string;
}

export interface CallPrivacySettingsRecord {
  userId: string;
  allowCallsFrom: CallPrivacyOption;
  allowGroupCalls: boolean;
  allowCommunityCalls: boolean;
  silenceUnknownCallers: boolean;
  doNotDisturb: boolean;
  updatedAt: string;
}

export interface GroupCallRoomRecord {
  id: string;
  conversationId: string;
  callSessionId: string;
  title: string;
  mediaKind: CallMediaKind;
  hostUserId: string;
  locked: boolean;
  participantCount: number;
  status: "active" | "ended";
  sfuProvider: "livekit";
  createdAt: string;
}

export interface SfuStatusResponse {
  provider: "livekit";
  configured: boolean;
  url: string | null;
  e2eeNote: string;
  note: string;
}
