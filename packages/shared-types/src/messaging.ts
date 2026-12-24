import { z } from "zod";

// -----------------------------------------------------------------------------
// API & Messaging Shared Schemas (Phase 2)
// -----------------------------------------------------------------------------
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_PAGE_LIMIT = 100;

export const MessageTypeSchema = z.enum([
  "text",
  "image",
  "video",
  "audio",
  "voice",
  "file",
  "system",
  "event_card",
  "task_card",
]);
export type SharedMessageType = z.infer<typeof MessageTypeSchema>;

export const OriginTransportSchema = z.enum([
  "cloud",
  "webrtc_p2p",
  "nearby_native",
  "mesh_relay",
]);
export type OriginTransport = z.infer<typeof OriginTransportSchema>;

export const ReceiptStateSchema = z.enum([
  "relay_accepted",
  "server_stored",
  "delivered",
  "read",
]);
export type ReceiptState = z.infer<typeof ReceiptStateSchema>;

export const PresenceStatusSchema = z.enum(["online", "offline"]);
export type PresenceStatus = z.infer<typeof PresenceStatusSchema>;

export interface UserPresenceInfo {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string | null;
}

export interface ContactRecord {
  id: string;
  ownerId: string;
  contactId: string;
  nickname: string | null;
  status: "pending" | "accepted" | "declined";
  requestedBy: string;
  isOutgoing: boolean;
  createdAt: string;
  updatedAt: string;
  peer: {
    id: string;
    username: string;
    displayName: string;
    bio: string;
    statusText: string;
    avatarUrl: string | null;
    lastSeenAt: string | null;
    isOnline?: boolean;
  };
}

export interface BlockedUserRecord {
  blockerId: string;
  blockedId: string;
  reason: string | null;
  createdAt: string;
  user: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  };
}

export interface ReportRecord {
  id: string;
  reporterId: string;
  targetType: "user" | "message" | "space" | "channel";
  targetId: string;
  reason: string;
  details: string | null;
  status: "open" | "reviewing" | "resolved" | "dismissed";
  createdAt: string;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  userIds: string[];
  reactedByMe: boolean;
}

export interface ReplyPreview {
  id: string;
  senderId: string;
  senderName: string;
  body: string | null;
  isDeleted: boolean;
}

export type MessageDeliveryStatus =
  | "saving_local"
  | "saved_local"
  | "waiting_connection"
  | "waiting_nearby"
  | "establishing_direct"
  | "sending_direct"
  | "accepted_nearby"
  | "waiting_server_sync"
  | "server_synced"
  | "syncing"
  | "sending"
  | "pending"
  | "server_stored"
  | "delivered"
  | "read"
  | "failed";

export type ConnectionState =
  | "online_synced"
  | "online_syncing"
  | "connected_pending"
  | "offline"
  | "reconnecting"
  | "server_unavailable";

export interface MessageRecord {
  id: string;
  clientMsgId: string;
  conversationId: string;
  senderId: string;
  senderDeviceId: string | null;
  messageType: SharedMessageType;
  body: string | null;
  isEncrypted: boolean;
  originTransport: OriginTransport;
  replyToId: string | null;
  replyPreview: ReplyPreview | null;
  forwardedFromId: string | null;
  isPinned: boolean;
  isBookmarked: boolean;
  editedAt: string | null;
  deletedForAllAt: string | null;
  clientCreatedAt: string;
  createdAt: string;
  updatedAt?: string;
  serverSeq?: number;
  rev?: number;
  reactions: MessageReactionSummary[];
  /** Aggregate state for sender's own messages (never faked as delivered!) */
  deliveryStatus: MessageDeliveryStatus;
  /** Optional local failure reason when deliveryStatus === "failed" */
  failureReason?: string | null;
}

export interface ConversationPeer {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  statusText: string;
  avatarUrl: string | null;
  lastSeenAt: string | null;
  isOnline: boolean;
  isBlockedByMe: boolean;
  hasBlockedMe: boolean;
}

export interface ConversationSummary {
  id: string;
  type: "direct" | "group" | "channel" | "saved";
  title: string | null;
  description: string | null;
  avatarUrl: string | null;
  isE2ee: boolean;
  workspaceEnabled: boolean;
  unreadCount: number;
  isArchived: boolean;
  isPinned: boolean;
  isMarkedUnread: boolean;
  mutedUntil: string | null;
  draftText: string | null;
  clearedBeforeAt: string | null;
  lastMessageAt: string;
  lastMessage: {
    id: string;
    senderId: string;
    body: string | null;
    messageType: SharedMessageType;
    deletedForAllAt: string | null;
    createdAt: string;
    deliveryStatus: MessageRecord["deliveryStatus"];
  } | null;
  peer: ConversationPeer | null;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  actorId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

// -----------------------------------------------------------------------------
// Zod Request Validation Schemas
// -----------------------------------------------------------------------------
export const CreateDirectConversationSchema = z.object({
  peerUserId: z.string().uuid("Invalid recipient user ID."),
});

export const UpdateConversationPrefsSchema = z
  .object({
    isArchived: z.boolean().optional(),
    isPinned: z.boolean().optional(),
    mutedUntil: z.string().datetime().nullable().optional(),
    draftText: z.string().max(MAX_MESSAGE_LENGTH).nullable().optional(),
    isMarkedUnread: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "Provide at least one preference to update.",
  });

export const SendMessageSchema = z.object({
  clientMsgId: z.string().uuid("clientMsgId must be a valid UUID."),
  messageType: MessageTypeSchema.default("text"),
  body: z
    .string()
    .trim()
    .min(1, "Message cannot be empty.")
    .max(MAX_MESSAGE_LENGTH, `Message exceeds ${MAX_MESSAGE_LENGTH} characters.`),
  originTransport: OriginTransportSchema.default("cloud"),
  replyToId: z.string().uuid().nullable().optional(),
  clientCreatedAt: z.string().datetime().optional(),
});

export type SendMessageInput = z.infer<typeof SendMessageSchema>;

export const EditMessageSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, "Message cannot be empty.")
    .max(MAX_MESSAGE_LENGTH, `Message exceeds ${MAX_MESSAGE_LENGTH} characters.`),
});

export const DeleteMessageQuerySchema = z.object({
  scope: z.enum(["me", "everyone"]).default("me"),
});

export const ForwardMessageSchema = z.object({
  targetConversationIds: z
    .array(z.string().uuid())
    .min(1, "Select at least one conversation.")
    .max(10, "You can forward to at most 10 conversations at once."),
});

export const ToggleReactionSchema = z.object({
  emoji: z
    .string()
    .trim()
    .min(1, "Emoji is required.")
    .max(16, "Invalid emoji."),
});

export const BookmarkMessageSchema = z.object({
  note: z.string().max(280).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
});

export const MarkReadSchema = z.object({
  lastReadMessageId: z.string().uuid().optional(),
});

export const ContactRequestSchema = z.object({
  targetUserId: z.string().uuid(),
  nickname: z.string().trim().max(64).optional(),
});

export const ContactActionSchema = z.object({
  action: z.enum(["accept", "decline"]),
});

export const BlockUserSchema = z.object({
  blockedId: z.string().uuid(),
  reason: z.string().trim().max(280).optional(),
});

export const CreateReportSchema = z.object({
  targetType: z.enum(["user", "message", "space", "channel"]),
  targetId: z.string().uuid(),
  reason: z.string().trim().min(3, "Select or enter a reason.").max(120),
  details: z.string().trim().max(1000).optional(),
});

export const MessageSearchQuerySchema = z.object({
  q: z.string().trim().min(1, "Enter a search query.").max(120),
  conversationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export const ListMessagesQuerySchema = z.object({
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(40),
});

// -----------------------------------------------------------------------------
// Phase 3: Offline Outbox Batch Sync & Incremental Delta Pull
// -----------------------------------------------------------------------------
export const SyncBatchItemSchema = SendMessageSchema.extend({
  conversationId: z.string().uuid("conversationId must be a valid UUID."),
});
export type SyncBatchItem = z.infer<typeof SyncBatchItemSchema>;

export const SyncMessagesBatchSchema = z.object({
  messages: z
    .array(SyncBatchItemSchema)
    .min(1, "Provide at least one message to sync.")
    .max(100, "Maximum 100 messages per sync batch."),
});
export type SyncMessagesBatchInput = z.infer<typeof SyncMessagesBatchSchema>;

export interface SyncMessageResultItem {
  clientMsgId: string;
  conversationId: string;
  status: "stored" | "duplicate" | "rejected";
  message?: MessageRecord;
  error?: {
    code: string;
    message: string;
    permanent: boolean;
  };
}

export const SyncDeltaQuerySchema = z.object({
  since: z.string().datetime().optional(),
  sinceSeq: z.coerce.number().int().min(0).default(0),
  conversationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type SyncDeltaQuery = z.infer<typeof SyncDeltaQuerySchema>;

export interface AttachmentUploadMeta {
  id: string;
  conversationId: string;
  messageClientId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  uploadStatus: "pending_upload" | "uploading" | "uploaded" | "failed";
  createdAt: string;
}

export const SOCKET_EVENTS = {
  // Client -> Server
  CONVERSATION_JOIN: "conversation:join",
  CONVERSATION_LEAVE: "conversation:leave",
  MESSAGE_SEND: "message:send",
  MESSAGE_EDIT: "message:edit",
  MESSAGE_DELETE: "message:delete",
  MESSAGE_DELIVERED: "message:delivered",
  MESSAGE_READ: "message:read",
  TYPING_START: "typing:start",
  TYPING_STOP: "typing:stop",
  PRESENCE_HEARTBEAT: "presence:heartbeat",

  // Server -> Client
  MESSAGE_NEW: "message:new",
  MESSAGE_UPDATED: "message:updated",
  MESSAGE_DELETED: "message:deleted",
  MESSAGE_REACTION: "message:reaction",
  MESSAGE_PINNED: "message:pinned",
  RECEIPT_UPDATE: "receipt:update",
  TYPING_UPDATE: "typing:update",
  PRESENCE_UPDATE: "presence:update",
  CONVERSATION_UPDATED: "conversation:updated",
  NOTIFICATION_NEW: "notification:new",
  SESSION_REVOKED: "session:revoked",
} as const;
