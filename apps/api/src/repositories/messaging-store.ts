import type {
  BlockedUserRecord,
  ContactRecord,
  ConversationSummary,
  MessageReactionSummary,
  MessageRecord,
  NotificationRecord,
  OriginTransport,
  ReportRecord,
  SendMessageInput,
  SyncBatchItem,
  SyncMessageResultItem,
} from "@nodus/shared-types";

export interface DiscoverUserResult {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  statusText: string;
  avatarUrl: string | null;
  lastSeenAt: string | null;
  contactStatus: "none" | "pending_outgoing" | "pending_incoming" | "accepted";
  contactRecordId: string | null;
  isBlockedByMe: boolean;
}

export interface SendMessageResult {
  message: MessageRecord;
  duplicate: boolean;
  memberUserIds: string[];
}

export interface ListMessagesResult {
  messages: MessageRecord[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ReceiptUpdateResult {
  conversationId: string;
  messageId: string;
  userId: string;
  state: "delivered" | "read";
  transport: OriginTransport;
  notifyUserIds: string[];
  suppressedByPrivacy?: boolean;
}

export interface MessagingStore {
  // Discovery & Contacts
  discoverUsers(currentUserId: string, query: string, limit: number): Promise<DiscoverUserResult[]>;
  listContacts(userId: string, status?: "accepted" | "pending"): Promise<ContactRecord[]>;
  sendContactRequest(ownerId: string, targetUserId: string, nickname?: string): Promise<ContactRecord>;
  respondContactRequest(userId: string, requestId: string, action: "accept" | "decline"): Promise<ContactRecord>;
  removeContact(userId: string, contactRecordId: string): Promise<boolean>;
  listAcceptedPeerIds(userId: string): Promise<string[]>;

  // Blocks & Reports
  listBlocks(userId: string): Promise<BlockedUserRecord[]>;
  blockUser(blockerId: string, blockedId: string, reason?: string): Promise<BlockedUserRecord>;
  unblockUser(blockerId: string, blockedId: string): Promise<boolean>;
  isBlockedBetween(userA: string, userB: string): Promise<{ aBlockedB: boolean; bBlockedA: boolean }>;
  createReport(
    reporterId: string,
    input: { targetType: ReportRecord["targetType"]; targetId: string; reason: string; details?: string }
  ): Promise<ReportRecord>;

  // Conversations
  getOrCreateDirectConversation(userA: string, userB: string): Promise<ConversationSummary>;
  listConversations(userId: string, filter: "all" | "unread" | "archived"): Promise<ConversationSummary[]>;
  getConversationForUser(conversationId: string, userId: string): Promise<ConversationSummary | null>;
  isConversationMember(conversationId: string, userId: string): Promise<boolean>;
  listConversationMemberIds(conversationId: string): Promise<string[]>;
  updateConversationPrefs(
    conversationId: string,
    userId: string,
    patch: {
      isArchived?: boolean;
      isPinned?: boolean;
      mutedUntil?: string | null;
      draftText?: string | null;
      isMarkedUnread?: boolean;
    }
  ): Promise<ConversationSummary>;
  clearConversationHistory(conversationId: string, userId: string): Promise<void>;
  hideConversationForUser(conversationId: string, userId: string): Promise<void>;

  // Messages
  listMessages(
    conversationId: string,
    userId: string,
    beforeCursor?: string,
    limit?: number
  ): Promise<ListMessagesResult>;
  listPinnedMessages(conversationId: string, userId: string): Promise<MessageRecord[]>;
  sendMessage(
    conversationId: string,
    senderId: string,
    senderDeviceId: string | null,
    input: SendMessageInput
  ): Promise<SendMessageResult>;
  editMessage(
    messageId: string,
    userId: string,
    body: string
  ): Promise<{ message: MessageRecord; memberUserIds: string[] }>;
  deleteMessage(
    messageId: string,
    userId: string,
    scope: "me" | "everyone"
  ): Promise<{ conversationId: string; messageId: string; scope: "me" | "everyone"; memberUserIds: string[] }>;
  forwardMessage(
    sourceMessageId: string,
    senderId: string,
    senderDeviceId: string | null,
    targetConversationIds: string[]
  ): Promise<SendMessageResult[]>;
  toggleReaction(
    messageId: string,
    userId: string,
    emoji: string
  ): Promise<{ conversationId: string; messageId: string; reactions: MessageReactionSummary[]; memberUserIds: string[] }>;
  setPinState(
    messageId: string,
    userId: string,
    pinned: boolean
  ): Promise<{ conversationId: string; messageId: string; isPinned: boolean; memberUserIds: string[] }>;
  setBookmark(userId: string, messageId: string, bookmarked: boolean, note?: string, tags?: string[]): Promise<boolean>;
  listBookmarks(userId: string): Promise<MessageRecord[]>;
  searchMessages(userId: string, query: string, conversationId?: string, limit?: number): Promise<MessageRecord[]>;

  // Receipts (true recipient-device confirmation!)
  recordDelivered(
    messageId: string,
    recipientUserId: string,
    deviceId: string | null,
    transport: OriginTransport
  ): Promise<ReceiptUpdateResult | null>;
  markConversationRead(
    conversationId: string,
    readerUserId: string,
    deviceId: string | null,
    lastReadMessageId?: string
  ): Promise<{ updatedMessageIds: string[]; notifyUserIds: string[]; suppressedByPrivacy: boolean }>;

  // Notifications
  listNotifications(userId: string, limit?: number): Promise<NotificationRecord[]>;
  markNotificationRead(userId: string, notificationId: string): Promise<boolean>;
  markAllNotificationsRead(userId: string): Promise<void>;

  // Phase 3: Offline Outbox Batch Sync & Incremental Delta Pull
  syncBatchMessages(
    senderId: string,
    senderDeviceId: string | null,
    items: SyncBatchItem[]
  ): Promise<{ results: SyncMessageResultItem[]; notifyQueue: Array<{ memberUserIds: string[]; message: MessageRecord }> }>;
  pullSyncDelta(
    userId: string,
    options: { since?: string; sinceSeq?: number; conversationId?: string; limit?: number }
  ): Promise<{ messages: MessageRecord[]; serverTime: string; nextSeq: number; hasMore: boolean }>;
}
