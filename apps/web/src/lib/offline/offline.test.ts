import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { generateUuidV7 } from "@nodus/protocol";
import type { MessageRecord, SyncBatchItem } from "@nodus/shared-types";
import { validateAttachmentDraft } from "./attachment-store";
import { deriveConnectionState } from "./connectivity";
import { clearSafeLocalCache, NodusOfflineDb } from "./db";
import {
  cacheConversations,
  loadCachedMessages,
  OutboxSyncEngine,
  queueOutgoingMessage,
  searchLocalCache,
} from "./sync-engine";

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONV = "11111111-1111-4111-8111-111111111111";

function makeServerAck(item: SyncBatchItem): MessageRecord {
  const now = new Date().toISOString();
  return {
    id: generateUuidV7(),
    clientMsgId: item.clientMsgId,
    conversationId: item.conversationId,
    senderId: ALICE,
    senderDeviceId: null,
    messageType: item.messageType,
    body: item.body,
    isEncrypted: false,
    originTransport: item.originTransport,
    replyToId: item.replyToId ?? null,
    replyPreview: null,
    forwardedFromId: null,
    isPinned: false,
    isBookmarked: false,
    editedAt: null,
    deletedForAllAt: null,
    clientCreatedAt: item.clientCreatedAt ?? now,
    createdAt: now,
    serverSeq: 1,
    reactions: [],
    deliveryStatus: "server_stored",
  };
}

describe("Phase 3 IndexedDB offline-first store & sync engine", () => {
  it("persists offline messages atomically, survives simulated restart, and syncs once without duplicates", async () => {
    const dbName = `nodus_test_${Date.now()}_1`;
    let db = new NodusOfflineDb(dbName);

    await cacheConversations(db, ALICE, [
      {
        id: CONV,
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
        lastMessageAt: new Date().toISOString(),
        lastMessage: null,
        peer: {
          id: BOB,
          username: "bob",
          displayName: "Bob Builder",
          bio: "",
          statusText: "",
          avatarUrl: null,
          lastSeenAt: null,
          isOnline: false,
          isBlockedByMe: false,
          hasBlockedMe: false,
        },
      },
    ]);

    const m1 = await queueOutgoingMessage(db, {
      ownerUserId: ALICE,
      conversationId: CONV,
      senderDeviceId: null,
      body: "First offline message",
      isOnlineRouteLikely: false,
    });
    const m2 = await queueOutgoingMessage(db, {
      ownerUserId: ALICE,
      conversationId: CONV,
      senderDeviceId: null,
      body: "Second offline message",
      isOnlineRouteLikely: false,
    });

    expect(m1.deliveryStatus).toBe("waiting_connection");
    expect(m2.conversationId).toBe(CONV);

    // Simulate full browser restart by closing and reopening a fresh Dexie instance
    db.close();
    db = new NodusOfflineDb(dbName);

    const restored = await loadCachedMessages(db, ALICE, CONV);
    expect(restored.map((m) => m.body)).toEqual([
      "First offline message",
      "Second offline message",
    ]);

    // Safe cache clear must NOT erase unsent local-only messages!
    await clearSafeLocalCache(db, ALICE);
    expect((await loadCachedMessages(db, ALICE, CONV)).length).toBe(2);

    // Single-flight concurrent flush must send the batch ONCE
    const uploadBatch = vi.fn(async (items: SyncBatchItem[]) => ({
      results: items.map((item) => ({
        clientMsgId: item.clientMsgId,
        conversationId: item.conversationId,
        status: "stored" as const,
        message: makeServerAck(item),
      })),
      serverTime: new Date().toISOString(),
    }));

    const engine = new OutboxSyncEngine(db, {
      uploadBatch,
      pullDelta: async () => ({
        messages: [],
        serverTime: new Date().toISOString(),
        nextSeq: 0,
        hasMore: false,
      }),
    });

    const [f1, f2] = await Promise.all([engine.flush(ALICE), engine.flush(ALICE)]);
    expect(uploadBatch).toHaveBeenCalledTimes(1);
    expect(f1.stored).toBe(2);
    expect(f2.stored).toBe(2); // Shared single-flight promise

    // Outbox is now empty and messages are server_stored (NOT falsely delivered!)
    expect(await db.outbox.where("ownerUserId").equals(ALICE).count()).toBe(0);
    const after = await loadCachedMessages(db, ALICE, CONV);
    expect(after.every((m) => m.deliveryStatus === "server_stored")).toBe(true);
    expect(after.every((m) => !m.isLocalOnly)).toBe(true);

    db.close();
  });

  it("handles transient failures with retry scheduling and permanent rejections in failedSync", async () => {
    const dbName = `nodus_test_${Date.now()}_2`;
    const db = new NodusOfflineDb(dbName);

    const transient = await queueOutgoingMessage(db, {
      ownerUserId: ALICE,
      conversationId: CONV,
      senderDeviceId: null,
      body: "Retry me",
      isOnlineRouteLikely: true,
    });
    const rejected = await queueOutgoingMessage(db, {
      ownerUserId: ALICE,
      conversationId: CONV,
      senderDeviceId: null,
      body: "Forbidden msg",
      isOnlineRouteLikely: true,
    });

    const engine = new OutboxSyncEngine(db, {
      uploadBatch: async () => ({
        results: [
          {
            clientMsgId: transient.clientMsgId,
            conversationId: CONV,
            status: "rejected",
            error: { code: "SERVICE_UNAVAILABLE", message: "Temp down", permanent: false },
          },
          {
            clientMsgId: rejected.clientMsgId,
            conversationId: CONV,
            status: "rejected",
            error: { code: "FORBIDDEN", message: "Blocked", permanent: true },
          },
        ],
        serverTime: new Date().toISOString(),
      }),
      pullDelta: async () => ({
        messages: [],
        serverTime: new Date().toISOString(),
        nextSeq: 0,
        hasMore: false,
      }),
    });

    const res = await engine.flush(ALICE);
    expect(res.retriedLater).toBe(1);
    expect(res.failedPermanent).toBe(1);

    const retryEntry = await db.outbox.get([ALICE, transient.clientMsgId]);
    expect(retryEntry?.status).toBe("retry_wait");
    expect(retryEntry?.nextRetryAt).toBeGreaterThan(Date.now());

    const failedRecord = await db.failedSync.get([ALICE, rejected.clientMsgId]);
    expect(failedRecord?.permanent).toBe(true);

    db.close();
  });

  it("isolates cached messages and local search strictly per account", async () => {
    const dbName = `nodus_test_${Date.now()}_3`;
    const db = new NodusOfflineDb(dbName);

    await queueOutgoingMessage(db, {
      ownerUserId: ALICE,
      conversationId: CONV,
      senderDeviceId: null,
      body: "Alice confidential secret",
      isOnlineRouteLikely: false,
    });

    const aliceHits = await searchLocalCache(db, ALICE, "confidential");
    const bobHits = await searchLocalCache(db, BOB, "confidential");

    expect(aliceHits.messages.length).toBe(1);
    expect(bobHits.messages.length).toBe(0);
    expect((await loadCachedMessages(db, BOB, CONV)).length).toBe(0);

    db.close();
  });

  it("derives honest connection states without trusting navigator.onLine alone and validates attachments", () => {
    expect(
      deriveConnectionState({
        browserOnline: true,
        serverReachable: false,
        socketConnected: false,
        syncing: false,
        pendingCount: 2,
        reconnecting: false,
      })
    ).toBe("server_unavailable");

    expect(
      deriveConnectionState({
        browserOnline: false,
        serverReachable: false,
        socketConnected: false,
        syncing: false,
        pendingCount: 0,
        reconnecting: false,
      })
    ).toBe("offline");

    expect(
      deriveConnectionState({
        browserOnline: true,
        serverReachable: true,
        socketConnected: true,
        syncing: false,
        pendingCount: 3,
        reconnecting: false,
      })
    ).toBe("connected_pending");

    const emptyFile = new File([], "empty.png", { type: "image/png" });
    expect(validateAttachmentDraft(emptyFile).ok).toBe(false);
    const okFile = new File(["hello"], "note.txt", { type: "text/plain" });
    expect(validateAttachmentDraft(okFile).ok).toBe(true);
  });
});
