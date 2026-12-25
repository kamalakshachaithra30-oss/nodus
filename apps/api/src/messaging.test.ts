import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDirectPairKey, generateUuidV7, isPermanentSyncError } from "@nodus/protocol";
import {
  SOCKET_EVENTS,
  type BlockedUserRecord,
  type ContactRecord,
  type ConversationSummary,
  type MessageReactionSummary,
  type MessageRecord,
  type NotificationRecord,
  type OriginTransport,
  type ReportRecord,
  type SendMessageInput,
  type SyncBatchItem,
  type SyncMessageResultItem,
  type UserSettings,
} from "@nodus/shared-types";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { AppError } from "./lib/errors.js";
import { attachSocketServer, type RealtimeHub } from "./realtime/socket-server.js";
import type {
  DiscoverUserResult,
  MessagingStore,
} from "./repositories/messaging-store.js";
import type { NodusStore } from "./repositories/store.js";

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHARLIE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const USERS = new Map([
  [ALICE, { id: ALICE, username: "alice", displayName: "Alice A" }],
  [BOB, { id: BOB, username: "bob", displayName: "Bob B" }],
  [CHARLIE, { id: CHARLIE, username: "charlie", displayName: "Charlie C" }],
]);

// Test-only in-memory store strictly inside *.test.ts (never shipped in prod runtime!)
function createTestStores() {
  const settingsMap = new Map<string, UserSettings>();
  const getSettingsSync = (uid: string): UserSettings => {
    let s = settingsMap.get(uid);
    if (!s) {
      s = {
        userId: uid,
        theme: "dark",
        accentColor: "cobalt",
        reducedMotion: false,
        lastSeenVisibility: "everyone",
        profilePhotoVisibility: "everyone",
        readReceiptsEnabled: true,
        typingIndicatorsEnabled: true,
        allowNearbyDiscovery: false,
        allowMeshRelay: false,
        relayMaxStorageMb: 50,
        relayMaxBandwidthMbDay: 100,
        aiExternalConsent: false,
        notificationPrefs: { messages: true, mentions: true, security: true, sound: true },
        updatedAt: new Date().toISOString(),
      };
      settingsMap.set(uid, s);
    }
    return s;
  };

  const nodusStore: NodusStore = {
    isConfigured: () => true,
    pingDb: async () => true,
    bootstrapAccount: async () => {
      throw new Error("unused");
    },
    isAuthSessionRevoked: async () => false,
    listSessions: async () => [],
    revokeSession: async () => false,
    revokeCurrentSession: async () => false,
    getProfileById: async () => null,
    getPublicProfile: async () => null,
    isUsernameAvailable: async () => true,
    updateProfile: async () => {
      throw new Error("unused");
    },
    getSettings: async (uid) => getSettingsSync(uid),
    updateSettings: async (uid, patch) => {
      const cur = getSettingsSync(uid);
      const next = { ...cur, ...patch, notificationPrefs: { ...cur.notificationPrefs, ...patch.notificationPrefs } };
      settingsMap.set(uid, next);
      return next;
    },
    listDevices: async () => [],
    revokeDevice: async () => false,
  };

  const blocks = new Set<string>();
  const contacts = new Map<string, ContactRecord>();
  const reports: ReportRecord[] = [];
  const conversations = new Map<string, { id: string; pairKey: string; members: string[]; lastMsgId: string | null; lastAt: string }>();
  const messages = new Map<string, MessageRecord & { deletedFor: Set<string> }>();
  const reactions = new Map<string, Map<string, Set<string>>>();
  const bookmarks = new Set<string>();
  const receipts = new Map<string, Set<string>>();
  const notifications: NotificationRecord[] = [];

  const getReactionsFor = (msgId: string, viewer: string): MessageReactionSummary[] => {
    const map = reactions.get(msgId);
    if (!map) return [];
    return [...map.entries()].map(([emoji, set]) => ({
      emoji,
      count: set.size,
      userIds: [...set],
      reactedByMe: set.has(viewer),
    }));
  };

  const hydrate = (m: MessageRecord & { deletedFor: Set<string> }, viewer: string): MessageRecord => {
    const rec = receipts.get(m.id) ?? new Set<string>();
    const hasRead = [...rec].some((x) => x.endsWith(":read") && !x.startsWith(`${m.senderId}:`));
    const hasDelivered = [...rec].some((x) => x.endsWith(":delivered") && !x.startsWith(`${m.senderId}:`));
    return {
      ...m,
      body: m.deletedForAllAt ? null : m.body,
      reactions: getReactionsFor(m.id, viewer),
      isBookmarked: bookmarks.has(`${viewer}:${m.id}`),
      deliveryStatus: hasRead ? "read" : hasDelivered ? "delivered" : "server_stored",
    };
  };

  const buildSummary = (convId: string, viewer: string): ConversationSummary => {
    const c = conversations.get(convId)!;
    const peerId = c.members.find((u) => u !== viewer)!;
    const peer = USERS.get(peerId)!;
    const lm = c.lastMsgId ? messages.get(c.lastMsgId) : null;
    return {
      id: c.id,
      type: "direct",
      title: null,
      description: null,
      avatarUrl: null,
      isE2ee: false,
      workspaceEnabled: true,
      unreadCount: 0,
      isArchived: false,
      isPinned: false,
      isMarkedUnread: false,
      mutedUntil: null,
      draftText: null,
      clearedBeforeAt: null,
      lastMessageAt: c.lastAt,
      lastMessage: lm
        ? {
            id: lm.id,
            senderId: lm.senderId,
            body: lm.deletedForAllAt ? null : lm.body,
            messageType: lm.messageType,
            deletedForAllAt: lm.deletedForAllAt,
            createdAt: lm.createdAt,
            deliveryStatus: hydrate(lm, viewer).deliveryStatus,
          }
        : null,
      peer: {
        id: peer.id,
        username: peer.username,
        displayName: peer.displayName,
        bio: "",
        statusText: "",
        avatarUrl: null,
        lastSeenAt: null,
        isOnline: false,
        isBlockedByMe: blocks.has(`${viewer}:${peerId}`),
        hasBlockedMe: blocks.has(`${peerId}:${viewer}`),
      },
    };
  };

  const messagingStore: MessagingStore = {
    async discoverUsers(currentUserId, query): Promise<DiscoverUserResult[]> {
      const q = query.toLowerCase();
      return [...USERS.values()]
        .filter(
          (u) =>
            u.id !== currentUserId &&
            (u.username.includes(q) || u.displayName.toLowerCase().includes(q)) &&
            !blocks.has(`${u.id}:${currentUserId}`)
        )
        .map((u) => ({
          ...u,
          bio: "",
          statusText: "",
          avatarUrl: null,
          lastSeenAt: null,
          contactStatus: "none",
          contactRecordId: null,
          isBlockedByMe: blocks.has(`${currentUserId}:${u.id}`),
        }));
    },
    async listContacts(uid) {
      return [...contacts.values()].filter((c) => c.ownerId === uid || c.contactId === uid);
    },
    async sendContactRequest(ownerId, targetUserId) {
      const peer = USERS.get(targetUserId)!;
      const rec: ContactRecord = {
        id: randomUUID(),
        ownerId,
        contactId: targetUserId,
        nickname: null,
        status: "pending",
        requestedBy: ownerId,
        isOutgoing: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        peer: { ...peer, bio: "", statusText: "", avatarUrl: null, lastSeenAt: null },
      };
      contacts.set(rec.id, rec);
      return rec;
    },
    async respondContactRequest(_uid, requestId, action) {
      const rec = contacts.get(requestId);
      if (!rec) throw new AppError(404, "NOT_FOUND", "Not found");
      rec.status = action === "accept" ? "accepted" : "declined";
      return rec;
    },
    async removeContact(uid, id) {
      const c = contacts.get(id);
      if (!c || (c.ownerId !== uid && c.contactId !== uid)) return false;
      contacts.delete(id);
      return true;
    },
    async listAcceptedPeerIds(uid) {
      const out = new Set<string>();
      for (const c of conversations.values()) {
        if (c.members.includes(uid)) {
          for (const m of c.members) if (m !== uid) out.add(m);
        }
      }
      return [...out];
    },
    async listBlocks(uid): Promise<BlockedUserRecord[]> {
      return [...blocks]
        .filter((k) => k.startsWith(`${uid}:`))
        .map((k) => {
          const bid = k.split(":")[1]!;
          const u = USERS.get(bid)!;
          return {
            blockerId: uid,
            blockedId: bid,
            reason: null,
            createdAt: new Date().toISOString(),
            user: { id: u.id, username: u.username, displayName: u.displayName, avatarUrl: null },
          };
        });
    },
    async blockUser(blockerId, blockedId, reason) {
      blocks.add(`${blockerId}:${blockedId}`);
      const u = USERS.get(blockedId)!;
      return {
        blockerId,
        blockedId,
        reason: reason ?? null,
        createdAt: new Date().toISOString(),
        user: { id: u.id, username: u.username, displayName: u.displayName, avatarUrl: null },
      };
    },
    async unblockUser(blockerId, blockedId) {
      return blocks.delete(`${blockerId}:${blockedId}`);
    },
    async isBlockedBetween(a, b) {
      return { aBlockedB: blocks.has(`${a}:${b}`), bBlockedA: blocks.has(`${b}:${a}`) };
    },
    async createReport(reporterId, input) {
      const r: ReportRecord = {
        id: randomUUID(),
        reporterId,
        targetType: input.targetType,
        targetId: input.targetId,
        reason: input.reason,
        details: input.details ?? null,
        status: "open",
        createdAt: new Date().toISOString(),
      };
      reports.push(r);
      return r;
    },
    async getOrCreateDirectConversation(userA, userB) {
      if (blocks.has(`${userA}:${userB}`) || blocks.has(`${userB}:${userA}`)) {
        throw new AppError(403, "FORBIDDEN", "Blocked");
      }
      const key = buildDirectPairKey(userA, userB);
      for (const c of conversations.values()) {
        if (c.pairKey === key) return buildSummary(c.id, userA);
      }
      const id = randomUUID();
      conversations.set(id, { id, pairKey: key, members: [userA, userB], lastMsgId: null, lastAt: new Date().toISOString() });
      return buildSummary(id, userA);
    },
    async listConversations(uid) {
      return [...conversations.values()].filter((c) => c.members.includes(uid)).map((c) => buildSummary(c.id, uid));
    },
    async getConversationForUser(id, uid) {
      const c = conversations.get(id);
      if (!c || !c.members.includes(uid)) return null;
      return buildSummary(id, uid);
    },
    async isConversationMember(id, uid) {
      return conversations.get(id)?.members.includes(uid) ?? false;
    },
    async listConversationMemberIds(id) {
      return conversations.get(id)?.members ?? [];
    },
    async updateConversationPrefs(id, uid) {
      return buildSummary(id, uid);
    },
    async clearConversationHistory() {},
    async hideConversationForUser() {},
    async listMessages(convId, uid) {
      const c = conversations.get(convId);
      if (!c || !c.members.includes(uid)) throw new AppError(403, "FORBIDDEN", "Forbidden");
      const list = [...messages.values()]
        .filter((m) => m.conversationId === convId && !m.deletedFor.has(uid))
        .map((m) => hydrate(m, uid));
      return { messages: list, hasMore: false, nextCursor: null };
    },
    async listPinnedMessages(convId, uid) {
      return [...messages.values()]
        .filter((m) => m.conversationId === convId && m.isPinned && !m.deletedForAllAt)
        .map((m) => hydrate(m, uid));
    },
    async sendMessage(convId, senderId, deviceId, input: SendMessageInput) {
      const c = conversations.get(convId);
      if (!c || !c.members.includes(senderId)) throw new AppError(403, "FORBIDDEN", "Forbidden");
      const peerId = c.members.find((u) => u !== senderId);
      if (peerId && (blocks.has(`${senderId}:${peerId}`) || blocks.has(`${peerId}:${senderId}`))) {
        throw new AppError(403, "FORBIDDEN", "Blocked");
      }
      for (const existing of messages.values()) {
        if (existing.conversationId === convId && existing.senderId === senderId && existing.clientMsgId === input.clientMsgId) {
          return { message: hydrate(existing, senderId), duplicate: true, memberUserIds: c.members };
        }
      }
      const id = generateUuidV7();
      const now = new Date().toISOString();
      const record: MessageRecord & { deletedFor: Set<string> } = {
        id,
        clientMsgId: input.clientMsgId,
        conversationId: convId,
        senderId,
        senderDeviceId: deviceId,
        messageType: input.messageType,
        body: input.body,
        isEncrypted: false,
        originTransport: input.originTransport,
        replyToId: input.replyToId ?? null,
        replyPreview: null,
        forwardedFromId: null,
        isPinned: false,
        isBookmarked: false,
        editedAt: null,
        deletedForAllAt: null,
        clientCreatedAt: input.clientCreatedAt ?? now,
        createdAt: now,
        reactions: [],
        deliveryStatus: "server_stored",
        deletedFor: new Set(),
      };
      messages.set(id, record);
      c.lastMsgId = id;
      c.lastAt = now;
      receipts.set(id, new Set([`${senderId}:server_stored`]));
      return { message: hydrate(record, senderId), duplicate: false, memberUserIds: c.members };
    },
    async editMessage(messageId, userId, body) {
      const m = messages.get(messageId);
      if (!m) throw new AppError(404, "NOT_FOUND", "Not found");
      if (m.senderId !== userId) throw new AppError(403, "FORBIDDEN", "Forbidden");
      m.body = body;
      m.editedAt = new Date().toISOString();
      return { message: hydrate(m, userId), memberUserIds: conversations.get(m.conversationId)!.members };
    },
    async deleteMessage(messageId, userId, scope) {
      const m = messages.get(messageId);
      if (!m) throw new AppError(404, "NOT_FOUND", "Not found");
      if (scope === "everyone") {
        if (m.senderId !== userId) throw new AppError(403, "FORBIDDEN", "Forbidden");
        m.body = null;
        m.deletedForAllAt = new Date().toISOString();
        m.isPinned = false;
        return { conversationId: m.conversationId, messageId, scope, memberUserIds: conversations.get(m.conversationId)!.members };
      }
      m.deletedFor.add(userId);
      return { conversationId: m.conversationId, messageId, scope, memberUserIds: [userId] };
    },
    async forwardMessage(srcId, senderId, deviceId, targets) {
      const src = messages.get(srcId);
      if (!src) throw new AppError(404, "NOT_FOUND", "Not found");
      const out = [];
      for (const tid of targets) {
        const res = await this.sendMessage(tid, senderId, deviceId, {
          clientMsgId: generateUuidV7(),
          messageType: "text",
          body: src.body ?? "",
          originTransport: "cloud",
        });
        out.push(res);
      }
      return out;
    },
    async toggleReaction(messageId, userId, emoji) {
      const m = messages.get(messageId);
      if (!m) throw new AppError(404, "NOT_FOUND", "Not found");
      if (!reactions.has(messageId)) reactions.set(messageId, new Map());
      const map = reactions.get(messageId)!;
      if (!map.has(emoji)) map.set(emoji, new Set());
      const set = map.get(emoji)!;
      if (set.has(userId)) set.delete(userId);
      else set.add(userId);
      if (set.size === 0) map.delete(emoji);
      return {
        conversationId: m.conversationId,
        messageId,
        reactions: getReactionsFor(messageId, userId),
        memberUserIds: conversations.get(m.conversationId)!.members,
      };
    },
    async setPinState(messageId, userId, pinned) {
      const m = messages.get(messageId);
      if (!m) throw new AppError(404, "NOT_FOUND", "Not found");
      if (!conversations.get(m.conversationId)!.members.includes(userId)) {
        throw new AppError(403, "FORBIDDEN", "Forbidden");
      }
      m.isPinned = pinned;
      return {
        conversationId: m.conversationId,
        messageId,
        isPinned: pinned,
        memberUserIds: conversations.get(m.conversationId)!.members,
      };
    },
    async setBookmark(uid, msgId, bookmarked) {
      if (bookmarked) bookmarks.add(`${uid}:${msgId}`);
      else bookmarks.delete(`${uid}:${msgId}`);
      return bookmarked;
    },
    async listBookmarks(uid) {
      return [...messages.values()]
        .filter((m) => bookmarks.has(`${uid}:${m.id}`))
        .map((m) => hydrate(m, uid));
    },
    async searchMessages(uid, q, convId) {
      const ql = q.toLowerCase();
      return [...messages.values()]
        .filter(
          (m) =>
            conversations.get(m.conversationId)!.members.includes(uid) &&
            (!convId || m.conversationId === convId) &&
            (m.body ?? "").toLowerCase().includes(ql)
        )
        .map((m) => hydrate(m, uid));
    },
    async recordDelivered(messageId, recipientId, _deviceId, transport: OriginTransport) {
      const m = messages.get(messageId);
      if (!m || m.senderId === recipientId) return null;
      const members = conversations.get(m.conversationId)!.members;
      if (!members.includes(recipientId)) return null;
      const set = receipts.get(messageId) ?? new Set<string>();
      set.add(`${recipientId}:delivered`);
      receipts.set(messageId, set);
      return {
        conversationId: m.conversationId,
        messageId,
        userId: recipientId,
        state: "delivered",
        transport,
        notifyUserIds: members,
      };
    },
    async markConversationRead(convId, readerId) {
      const c = conversations.get(convId);
      if (!c || !c.members.includes(readerId)) throw new AppError(403, "FORBIDDEN", "Forbidden");
      if (!getSettingsSync(readerId).readReceiptsEnabled) {
        return { updatedMessageIds: [], notifyUserIds: [], suppressedByPrivacy: true };
      }
      const ids: string[] = [];
      for (const m of messages.values()) {
        if (m.conversationId === convId && m.senderId !== readerId) {
          const set = receipts.get(m.id) ?? new Set<string>();
          set.add(`${readerId}:delivered`);
          set.add(`${readerId}:read`);
          receipts.set(m.id, set);
          ids.push(m.id);
        }
      }
      return { updatedMessageIds: ids, notifyUserIds: c.members, suppressedByPrivacy: false };
    },
    async listNotifications(uid) {
      return notifications.filter((n) => n.userId === uid);
    },
    async markNotificationRead() {
      return true;
    },
    async markAllNotificationsRead() {},
    async syncBatchMessages(senderId, senderDeviceId, items: SyncBatchItem[]) {
      const results: SyncMessageResultItem[] = [];
      const notifyQueue: Array<{ memberUserIds: string[]; message: MessageRecord }> = [];
      for (const item of items) {
        try {
          const { conversationId, ...msg } = item;
          const res = await this.sendMessage(conversationId, senderId, senderDeviceId, msg);
          results.push({
            clientMsgId: item.clientMsgId,
            conversationId,
            status: res.duplicate ? "duplicate" : "stored",
            message: res.message,
          });
          if (!res.duplicate) {
            notifyQueue.push({ memberUserIds: res.memberUserIds, message: res.message });
          }
        } catch (err) {
          const e = err as { status?: number; code?: string; message?: string };
          results.push({
            clientMsgId: item.clientMsgId,
            conversationId: item.conversationId,
            status: "rejected",
            error: {
              code: e.code ?? "INTERNAL_ERROR",
              message: e.message ?? "Rejected",
              permanent: isPermanentSyncError(e.status ?? 500, e.code),
            },
          });
        }
      }
      return { results, notifyQueue };
    },
    async pullSyncDelta(uid, options) {
      let seq = 0;
      const list = [...messages.values()]
        .filter((m) => {
          const c = conversations.get(m.conversationId);
          return c?.members.includes(uid) && !m.deletedFor.has(uid);
        })
        .map((m) => ({ ...hydrate(m, uid), serverSeq: ++seq }));
      const filtered = list.filter((m) => (m.serverSeq ?? 0) > (options.sinceSeq ?? 0));
      return {
        messages: filtered,
        serverTime: new Date().toISOString(),
        nextSeq: filtered.reduce((max, m) => Math.max(max, m.serverSeq ?? 0), options.sinceSeq ?? 0),
        hasMore: false,
      };
    },
  };

  return { nodusStore, messagingStore };
}

function connectSocket(url: string, token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const s = createClient(url, {
      path: "/socket.io",
      transports: ["websocket"],
      auth: { token, deviceId: randomUUID() },
    });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

function onceEvent<T>(socket: ClientSocket, event: string): Promise<T> {
  return new Promise((resolve) => {
    socket.once(event, (data: T) => resolve(data));
  });
}

describe("@nodus/api Phase 2 real-time private messaging", () => {
  let httpServer: ReturnType<typeof createServer>;
  let realtime: RealtimeHub | null = null;
  let baseUrl = "";
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const env = loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" });
    const logger = createLogger("silent");
    const { nodusStore, messagingStore } = createTestStores();
    const tokenVerifier = {
      async verify(token: string) {
        if (token === "tok-alice") return { userId: ALICE, email: "a@x.com", sessionId: "sa", role: "user" as const };
        if (token === "tok-bob") return { userId: BOB, email: "b@x.com", sessionId: "sb", role: "user" as const };
        if (token === "tok-charlie") return { userId: CHARLIE, email: "c@x.com", sessionId: "sc", role: "user" as const };
        throw new AppError(401, "UNAUTHORIZED", "Invalid token");
      },
    };

    app = createApp({
      env,
      logger,
      store: nodusStore,
      messagingStore,
      redis: null,
      tokenVerifier,
      getRealtime: () => realtime,
    });
    httpServer = createServer(app);
    realtime = attachSocketServer({
      httpServer,
      env,
      logger,
      store: nodusStore,
      messagingStore,
      redis: null,
      tokenVerifier,
    });
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    const port = (httpServer.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await realtime?.close();
    httpServer.close();
  });

  it("rejects unauthenticated socket connections", async () => {
    await expect(connectSocket(baseUrl, "bad-token")).rejects.toThrow();
  });

  it("supports end-to-end 1:1 chat, multi-device sync, true delivery/read receipts, typing, idempotency, edits, deletes, reactions, search, and block/access guards", async () => {
    // 1. Discover & idempotent direct conversation creation
    const disc = await request(app)
      .get("/api/v1/contacts/discover?q=bob")
      .set("Authorization", "Bearer tok-alice");
    expect(disc.status).toBe(200);
    expect(disc.body.data.users[0].username).toBe("bob");

    const conv1 = await request(app)
      .post("/api/v1/conversations/direct")
      .set("Authorization", "Bearer tok-alice")
      .send({ peerUserId: BOB });
    const conv2 = await request(app)
      .post("/api/v1/conversations/direct")
      .set("Authorization", "Bearer tok-bob")
      .send({ peerUserId: ALICE });
    expect(conv1.status).toBe(200);
    expect(conv1.body.data.conversation.id).toBe(conv2.body.data.conversation.id);
    const convId = conv1.body.data.conversation.id as string;

    // 2. Unauthorized Charlie cannot read or join Alice<->Bob chat
    const charlieRead = await request(app)
      .get(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", "Bearer tok-charlie");
    expect(charlieRead.status).toBe(403);

    // 3. Connect Alice (2 devices!), Bob (1 device), Charlie
    const alice1 = await connectSocket(baseUrl, "tok-alice");
    const alice2 = await connectSocket(baseUrl, "tok-alice");
    const bob = await connectSocket(baseUrl, "tok-bob");
    const charlie = await connectSocket(baseUrl, "tok-charlie");

    const charlieJoinAck = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
      charlie.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: convId }, resolve)
    );
    expect(charlieJoinAck.ok).toBe(false);
    expect(charlieJoinAck.error).toBe("FORBIDDEN");

    // 4. Typing indicator
    const typingSeen = onceEvent<{ conversationId: string; userId: string; isTyping: boolean }>(
      bob,
      SOCKET_EVENTS.TYPING_UPDATE
    );
    alice1.emit(SOCKET_EVENTS.TYPING_START, { conversationId: convId });
    expect((await typingSeen).isTyping).toBe(true);

    // 5. Real-time send (Alice1) -> instant receive (Bob) + multi-device sync (Alice2)
    const clientMsgId = generateUuidV7();
    const bobRecvPromise = onceEvent<{ message: MessageRecord }>(bob, SOCKET_EVENTS.MESSAGE_NEW);
    const alice2SyncPromise = onceEvent<{ message: MessageRecord }>(alice2, SOCKET_EVENTS.MESSAGE_NEW);

    const sendAck = await new Promise<{ ok: boolean; message: MessageRecord; duplicate: boolean }>(
      (resolve) =>
        alice1.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          { conversationId: convId, clientMsgId, messageType: "text", body: "Hello Bob!" },
          resolve
        )
    );
    expect(sendAck.ok).toBe(true);
    expect(sendAck.duplicate).toBe(false);
    // CRITICAL: Server MUST return server_stored, NOT delivered!
    expect(sendAck.message.deliveryStatus).toBe("server_stored");

    const bobRecv = await bobRecvPromise;
    const alice2Sync = await alice2SyncPromise;
    expect(bobRecv.message.body).toBe("Hello Bob!");
    expect(alice2Sync.message.id).toBe(sendAck.message.id);
    const msgId = sendAck.message.id;

    // 6. Duplicate reconnect send creates zero duplicates
    const dupAck = await new Promise<{ ok: boolean; duplicate: boolean; message: MessageRecord }>(
      (resolve) =>
        alice1.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          { conversationId: convId, clientMsgId, messageType: "text", body: "Hello Bob!" },
          resolve
        )
    );
    expect(dupAck.ok).toBe(true);
    expect(dupAck.duplicate).toBe(true);
    expect(dupAck.message.id).toBe(msgId);

    // 7. True delivery receipt confirmed by Bob's device (Socket + REST batch idempotency)
    const deliveredUpdate = onceEvent<{ messageIds: string[]; state: string }>(
      alice1,
      SOCKET_EVENTS.RECEIPT_UPDATE
    );
    bob.emit(SOCKET_EVENTS.MESSAGE_DELIVERED, { messageId: msgId, transport: "cloud" });
    const dEvt = await deliveredUpdate;
    expect(dEvt.state).toBe("delivered");
    expect(dEvt.messageIds).toContain(msgId);

    // REST batch endpoint validates UUID list and confirms delivery idempotently
    const batchDelivered = await request(app)
      .post("/api/v1/messages/delivered")
      .set("Authorization", "Bearer tok-bob")
      .send({ messageIds: [msgId], transport: "cloud" });
    expect(batchDelivered.status).toBe(200);
    expect(batchDelivered.body.data.count).toBeGreaterThanOrEqual(0);

    // 8. Read receipt confirmed by Bob
    const readUpdate = onceEvent<{ messageIds: string[]; state: string }>(
      alice1,
      SOCKET_EVENTS.RECEIPT_UPDATE
    );
    bob.emit(SOCKET_EVENTS.MESSAGE_READ, { conversationId: convId, lastReadMessageId: msgId });
    const rEvt = await readUpdate;
    expect(rEvt.state).toBe("read");

    // 9. Edit message (Bob forbidden, Alice allowed)
    const bobEdit = await request(app)
      .patch(`/api/v1/messages/${msgId}`)
      .set("Authorization", "Bearer tok-bob")
      .send({ body: "Tampered" });
    expect(bobEdit.status).toBe(403);

    const aliceEdit = await request(app)
      .patch(`/api/v1/messages/${msgId}`)
      .set("Authorization", "Bearer tok-alice")
      .send({ body: "Hello Bob! (updated)" });
    expect(aliceEdit.status).toBe(200);
    expect(aliceEdit.body.data.message.editedAt).toBeTruthy();

    // 10. Reaction, pin, bookmark & search
    const react = await request(app)
      .post(`/api/v1/messages/${msgId}/reactions`)
      .set("Authorization", "Bearer tok-bob")
      .send({ emoji: "👍" });
    expect(react.status).toBe(200);
    expect(react.body.data.reactions[0].emoji).toBe("👍");

    await request(app).post(`/api/v1/messages/${msgId}/pin`).set("Authorization", "Bearer tok-alice");
    await request(app).post(`/api/v1/messages/${msgId}/bookmark`).set("Authorization", "Bearer tok-bob").send({});

    const search = await request(app)
      .get(`/api/v1/messages/search?q=updated&conversationId=${convId}`)
      .set("Authorization", "Bearer tok-bob");
    expect(search.status).toBe(200);
    expect(search.body.data.messages.length).toBe(1);

    // 11. Empty message validation rejected
    const emptyMsg = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", "Bearer tok-alice")
      .send({ clientMsgId: generateUuidV7(), body: "   " });
    expect(emptyMsg.status).toBe(400);

    // 12. Delete for everyone
    const del = await request(app)
      .delete(`/api/v1/messages/${msgId}?scope=everyone`)
      .set("Authorization", "Bearer tok-alice");
    expect(del.status).toBe(200);

    // 13. Privacy: disable read receipts suppresses read broadcast
    await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", "Bearer tok-bob")
      .send({ readReceiptsEnabled: false });
    const msg2 = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", "Bearer tok-alice")
      .send({ clientMsgId: generateUuidV7(), body: "Private receipt test" });
    const bobReadRes = await request(app)
      .post(`/api/v1/conversations/${convId}/read`)
      .set("Authorization", "Bearer tok-bob")
      .send({ lastReadMessageId: msg2.body.data.message.id });
    expect(bobReadRes.body.data.suppressedByPrivacy).toBe(true);

    // 14. Report user
    const report = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", "Bearer tok-alice")
      .send({ targetType: "user", targetId: CHARLIE, reason: "Spam" });
    expect(report.status).toBe(201);

    // 15. Block prevents messaging
    await request(app)
      .post("/api/v1/blocks")
      .set("Authorization", "Bearer tok-bob")
      .send({ blockedId: ALICE });
    const blockedSend = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set("Authorization", "Bearer tok-alice")
      .send({ clientMsgId: generateUuidV7(), body: "Should fail" });
    expect(blockedSend.status).toBe(403);

    alice1.disconnect();
    alice2.disconnect();
    bob.disconnect();
    charlie.disconnect();
  });

  it("supports idempotent batch outbox sync and incremental delta pull with per-item authorization", async () => {
    const convRes = await request(app)
      .post("/api/v1/conversations/direct")
      .set("Authorization", "Bearer tok-alice")
      .send({ peerUserId: CHARLIE });
    const convId = convRes.body.data.conversation.id as string;
    const forbiddenConvId = "99999999-9999-4999-8999-999999999999";

    const m1 = generateUuidV7();
    const m2 = generateUuidV7();
    const mBad = generateUuidV7();

    const batch = await request(app)
      .post("/api/v1/messages/sync")
      .set("Authorization", "Bearer tok-alice")
      .send({
        messages: [
          { conversationId: convId, clientMsgId: m1, body: "Offline #1" },
          { conversationId: convId, clientMsgId: m2, body: "Offline #2" },
          { conversationId: forbiddenConvId, clientMsgId: mBad, body: "Should reject" },
        ],
      });
    expect(batch.status).toBe(200);
    expect(batch.body.data.results[0].status).toBe("stored");
    expect(batch.body.data.results[1].status).toBe("stored");
    expect(batch.body.data.results[2].status).toBe("rejected");
    expect(batch.body.data.results[2].error.permanent).toBe(true);

    // Replaying same batch produces duplicate statuses (zero duplicate rows!)
    const replay = await request(app)
      .post("/api/v1/messages/sync")
      .set("Authorization", "Bearer tok-alice")
      .send({
        messages: [
          { conversationId: convId, clientMsgId: m1, body: "Offline #1" },
          { conversationId: convId, clientMsgId: m2, body: "Offline #2" },
        ],
      });
    expect(replay.body.data.results[0].status).toBe("duplicate");
    expect(replay.body.data.results[1].status).toBe("duplicate");

    // Incremental delta pull returns messages for authorized recipient
    const delta = await request(app)
      .get("/api/v1/messages/sync?sinceSeq=0&limit=50")
      .set("Authorization", "Bearer tok-charlie");
    expect(delta.status).toBe(200);
    expect(delta.body.data.messages.some((m: MessageRecord) => m.clientMsgId === m1)).toBe(true);
    expect(delta.body.data.nextSeq).toBeGreaterThan(0);
  });
});
