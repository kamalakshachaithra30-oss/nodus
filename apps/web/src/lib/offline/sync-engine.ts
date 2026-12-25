import {
  compareMessagesChronologically,
  computeRetryDelayMs,
  generateUuidV7,
  isPermanentSyncError,
} from "@nodus/protocol";
import type {
  ConversationSummary,
  MessageRecord,
  SyncBatchItem,
  SyncMessageResultItem,
} from "@nodus/shared-types";
import type { LocalMessage, NodusOfflineDb, OutboxEntry } from "./db";

export interface SyncTransport {
  uploadBatch(
    items: SyncBatchItem[]
  ): Promise<{ results: SyncMessageResultItem[]; serverTime: string }>;
  pullDelta(params: {
    since?: string;
    sinceSeq: number;
    limit?: number;
  }): Promise<{
    messages: MessageRecord[];
    serverTime: string;
    nextSeq: number;
    hasMore: boolean;
  }>;
}

export interface FlushSummary {
  attempted: number;
  stored: number;
  duplicates: number;
  failedPermanent: number;
  retriedLater: number;
  skippedLocked: boolean;
}

const MAX_AUTO_RETRIES = 6;

/**
 * Atomically persists an outgoing message into BOTH `messages` and `outbox`
 * inside a single IndexedDB transaction so partial writes cannot happen.
 */
export async function queueOutgoingMessage(
  db: NodusOfflineDb,
  params: {
    ownerUserId: string;
    conversationId: string;
    senderDeviceId: string | null;
    body: string;
    messageType?: MessageRecord["messageType"];
    originTransport?: MessageRecord["originTransport"];
    replyToId?: string | null;
    replyPreview?: MessageRecord["replyPreview"];
    clientMsgId?: string;
    isOnlineRouteLikely: boolean;
  }
): Promise<LocalMessage> {
  const clientMsgId = params.clientMsgId ?? generateUuidV7();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const localMessage: LocalMessage = {
    ownerUserId: params.ownerUserId,
    id: clientMsgId, // Replaced by canonical server ID once accepted; deduped via clientMsgId
    clientMsgId,
    conversationId: params.conversationId,
    senderId: params.ownerUserId,
    senderDeviceId: params.senderDeviceId,
    messageType: params.messageType ?? "text",
    body: params.body,
    isEncrypted: false,
    originTransport: params.originTransport ?? "cloud",
    replyToId: params.replyToId ?? null,
    replyPreview: params.replyPreview ?? null,
    forwardedFromId: null,
    isPinned: false,
    isBookmarked: false,
    editedAt: null,
    deletedForAllAt: null,
    clientCreatedAt: nowIso,
    createdAt: nowIso,
    reactions: [],
    deliveryStatus: params.isOnlineRouteLikely
      ? "saved_local"
      : "waiting_connection",
    isLocalOnly: true,
    cachedAt: nowIso,
  };

  await db.transaction("rw", [db.messages, db.outbox, db.drafts, db.conversations], async () => {
    const existingCount = await db.outbox
      .where("ownerUserId")
      .equals(params.ownerUserId)
      .count();

    const entry: OutboxEntry = {
      ownerUserId: params.ownerUserId,
      clientMsgId,
      conversationId: params.conversationId,
      messageType: localMessage.messageType,
      body: params.body,
      originTransport: localMessage.originTransport,
      replyToId: localMessage.replyToId,
      clientCreatedAt: nowIso,
      status: "queued",
      attempts: 0,
      nextRetryAt: 0,
      lastError: null,
      createdAt: nowMs,
      seq: existingCount + 1,
    };

    await db.messages.put(localMessage);
    await db.outbox.put(entry);
    await db.drafts.delete([params.ownerUserId, params.conversationId]);

    const conv = await db.conversations.get([params.ownerUserId, params.conversationId]);
    if (conv) {
      await db.conversations.put({
        ...conv,
        draftText: null,
        lastMessageAt: nowIso,
        lastMessage: {
          id: localMessage.id,
          senderId: localMessage.senderId,
          body: localMessage.body,
          messageType: localMessage.messageType,
          deletedForAllAt: null,
          createdAt: nowIso,
          deliveryStatus: localMessage.deliveryStatus,
        },
        cachedAt: nowIso,
      });
    }
  });

  return localMessage;
}

/**
 * Reconciles a single server-acknowledged message into IndexedDB without losing
 * local state or duplicating entries.
 */
export async function upsertServerMessage(
  db: NodusOfflineDb,
  ownerUserId: string,
  serverMsg: MessageRecord
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.transaction("rw", [db.messages, db.outbox, db.conversations], async () => {
    const existing = await db.messages.get([
      ownerUserId,
      serverMsg.conversationId,
      serverMsg.clientMsgId,
    ]);

    // Preserve higher delivery status if already confirmed delivered/read locally
    let deliveryStatus = serverMsg.deliveryStatus;
    if (existing?.deliveryStatus === "read") {
      deliveryStatus = "read";
    } else if (
      existing?.deliveryStatus === "delivered" &&
      deliveryStatus === "server_stored"
    ) {
      deliveryStatus = "delivered";
    }

    await db.messages.put({
      ...serverMsg,
      ownerUserId,
      deliveryStatus,
      isLocalOnly: false,
      cachedAt: nowIso,
    });

    // Clear matching outbox entry once server confirmed ownership
    await db.outbox.delete([ownerUserId, serverMsg.clientMsgId]);

    // Keep cached conversation preview & ordering up-to-date for offline reloads
    const conv = await db.conversations.get([ownerUserId, serverMsg.conversationId]);
    if (conv) {
      const existingTs = new Date(conv.lastMessageAt).getTime();
      const incomingTs = new Date(serverMsg.clientCreatedAt).getTime();
      const isSameLast =
        conv.lastMessage?.id === serverMsg.id ||
        conv.lastMessage?.id === serverMsg.clientMsgId;
      if (incomingTs >= existingTs || isSameLast) {
        await db.conversations.put({
          ...conv,
          lastMessageAt:
            incomingTs >= existingTs ? serverMsg.clientCreatedAt : conv.lastMessageAt,
          lastMessage: {
            id: serverMsg.id,
            senderId: serverMsg.senderId,
            body: serverMsg.body,
            messageType: serverMsg.messageType,
            deletedForAllAt: serverMsg.deletedForAllAt,
            createdAt: serverMsg.createdAt,
            deliveryStatus,
          },
          cachedAt: nowIso,
        });
      }
    }
  });
}

export async function cacheConversations(
  db: NodusOfflineDb,
  ownerUserId: string,
  conversations: ConversationSummary[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.transaction("rw", [db.conversations, db.profiles, db.participants], async () => {
    for (const c of conversations) {
      await db.conversations.put({ ...c, ownerUserId, cachedAt: nowIso });
      if (c.peer) {
        await db.profiles.put({
          ownerUserId,
          id: c.peer.id,
          username: c.peer.username,
          displayName: c.peer.displayName,
          bio: c.peer.bio,
          avatarUrl: c.peer.avatarUrl,
          cachedAt: nowIso,
        });
        await db.participants.put({
          ownerUserId,
          conversationId: c.id,
          userId: c.peer.id,
          username: c.peer.username,
          displayName: c.peer.displayName,
          avatarUrl: c.peer.avatarUrl,
          role: "member",
          cachedAt: nowIso,
        });
      }
    }
  });
}

export async function loadCachedMessages(
  db: NodusOfflineDb,
  ownerUserId: string,
  conversationId: string
): Promise<LocalMessage[]> {
  const rows = await db.messages
    .where("conversationId")
    .equals(conversationId)
    .and((m) => m.ownerUserId === ownerUserId)
    .toArray();
  return rows.sort(compareMessagesChronologically);
}

/**
 * Local offline search scoped strictly to cached data belonging to `ownerUserId`.
 */
export async function searchLocalCache(
  db: NodusOfflineDb,
  ownerUserId: string,
  query: string
): Promise<{
  messages: LocalMessage[];
  conversations: LocalConversation[];
  profiles: Array<{ id: string; username: string; displayName: string }>;
}> {
  const q = query.trim().toLowerCase();
  if (!q) return { messages: [], conversations: [], profiles: [] };

  const [msgs, convs, profs] = await Promise.all([
    db.messages
      .where("ownerUserId")
      .equals(ownerUserId)
      .filter((m) => !m.deletedForAllAt && (m.body ?? "").toLowerCase().includes(q))
      .toArray(),
    db.conversations
      .where("ownerUserId")
      .equals(ownerUserId)
      .filter((c) => {
        const name = (c.peer?.displayName ?? c.title ?? "").toLowerCase();
        const uname = (c.peer?.username ?? "").toLowerCase();
        return name.includes(q) || uname.includes(q);
      })
      .toArray(),
    db.profiles
      .where("ownerUserId")
      .equals(ownerUserId)
      .filter(
        (p) =>
          p.username.toLowerCase().includes(q) ||
          p.displayName.toLowerCase().includes(q)
      )
      .toArray(),
  ]);

  return {
    messages: msgs.sort(compareMessagesChronologically).reverse().slice(0, 50),
    conversations: convs,
    profiles: profs.map((p) => ({
      id: p.id,
      username: p.username,
      displayName: p.displayName,
    })),
  };
}

/**
 * Reliable, single-flight, idempotent Outbox Synchronization Engine.
 * Guards against concurrent flush calls in the same tab AND across tabs via
 * the Web Locks API when available.
 */
export class OutboxSyncEngine {
  private activeFlushes = new Map<string, Promise<FlushSummary>>();

  constructor(
    private readonly db: NodusOfflineDb,
    private readonly transport: SyncTransport
  ) {}

  async flush(
    ownerUserId: string,
    options: { forceRetry?: boolean; batchSize?: number } = {}
  ): Promise<FlushSummary> {
    const existing = this.activeFlushes.get(ownerUserId);
    if (existing) {
      return existing;
    }

    const runner = async (): Promise<FlushSummary> => {
      const locks = (
        typeof navigator !== "undefined" ? (navigator as { locks?: LockManager }).locks : undefined
      );
      if (locks?.request) {
        return locks.request(
          `nodus-outbox-${ownerUserId}`,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) {
              return {
                attempted: 0,
                stored: 0,
                duplicates: 0,
                failedPermanent: 0,
                retriedLater: 0,
                skippedLocked: true,
              };
            }
            return this.executeFlush(ownerUserId, options);
          }
        );
      }
      return this.executeFlush(ownerUserId, options);
    };

    const promise = runner().finally(() => {
      this.activeFlushes.delete(ownerUserId);
    });
    this.activeFlushes.set(ownerUserId, promise);
    return promise;
  }

  private async executeFlush(
    ownerUserId: string,
    options: { forceRetry?: boolean; batchSize?: number }
  ): Promise<FlushSummary> {
    const now = Date.now();
    const limit = Math.min(options.batchSize ?? 50, 100);
    const pending = await this.db.outbox
      .where("ownerUserId")
      .equals(ownerUserId)
      .filter(
        (e) =>
          e.status !== "failed" &&
          (Boolean(options.forceRetry) || e.nextRetryAt <= now)
      )
      .toArray();

    pending.sort((a, b) =>
      compareMessagesChronologically(
        { clientMsgId: a.clientMsgId, clientCreatedAt: a.clientCreatedAt },
        { clientMsgId: b.clientMsgId, clientCreatedAt: b.clientCreatedAt }
      )
    );

    const batch = pending.slice(0, limit);
    const summary: FlushSummary = {
      attempted: batch.length,
      stored: 0,
      duplicates: 0,
      failedPermanent: 0,
      retriedLater: 0,
      skippedLocked: false,
    };

    if (batch.length === 0) return summary;

    // Mark batch as syncing inside a single transaction
    await this.db.transaction("rw", [this.db.outbox, this.db.messages], async () => {
      for (const entry of batch) {
        await this.db.outbox.update([ownerUserId, entry.clientMsgId], {
          status: "syncing",
        });
        await this.db.messages.update(
          [ownerUserId, entry.conversationId, entry.clientMsgId],
          { deliveryStatus: "syncing" }
        );
      }
    });

    const payload: SyncBatchItem[] = batch.map((e) => ({
      conversationId: e.conversationId,
      clientMsgId: e.clientMsgId,
      messageType: e.messageType,
      body: e.body,
      originTransport: e.originTransport,
      replyToId: e.replyToId,
      clientCreatedAt: e.clientCreatedAt,
    }));

    try {
      const response = await this.transport.uploadBatch(payload);
      const resultMap = new Map(response.results.map((r) => [r.clientMsgId, r]));

      for (const entry of batch) {
        const res = resultMap.get(entry.clientMsgId);
        if (!res) {
          summary.retriedLater += 1;
          await this.scheduleRetry(entry, "Server omitted acknowledgement.");
          continue;
        }

        if ((res.status === "stored" || res.status === "duplicate") && res.message) {
          await upsertServerMessage(this.db, ownerUserId, res.message);
          if (res.status === "stored") summary.stored += 1;
          else summary.duplicates += 1;
          continue;
        }

        const permanent =
          res.error?.permanent ?? isPermanentSyncError(400, res.error?.code);
        if (permanent || entry.attempts + 1 >= MAX_AUTO_RETRIES) {
          summary.failedPermanent += 1;
          await this.markFailed(
            entry,
            res.error?.code ?? "REJECTED",
            res.error?.message ?? "Server rejected message.",
            permanent
          );
        } else {
          summary.retriedLater += 1;
          await this.scheduleRetry(entry, res.error?.message ?? "Temporary error");
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network unreachable";
      for (const entry of batch) {
        summary.retriedLater += 1;
        await this.scheduleRetry(entry, msg);
      }
    }

    return summary;
  }

  private async scheduleRetry(entry: OutboxEntry, reason: string): Promise<void> {
    const attempts = entry.attempts + 1;
    const delay = computeRetryDelayMs(attempts - 1);
    await this.db.transaction("rw", [this.db.outbox, this.db.messages], async () => {
      await this.db.outbox.update([entry.ownerUserId, entry.clientMsgId], {
        status: "retry_wait",
        attempts,
        nextRetryAt: Date.now() + delay,
        lastError: reason,
      });
      await this.db.messages.update(
        [entry.ownerUserId, entry.conversationId, entry.clientMsgId],
        { deliveryStatus: "waiting_connection", failureReason: reason }
      );
    });
  }

  private async markFailed(
    entry: OutboxEntry,
    code: string,
    message: string,
    permanent: boolean
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.transaction(
      "rw",
      [this.db.outbox, this.db.messages, this.db.failedSync],
      async () => {
        await this.db.outbox.update([entry.ownerUserId, entry.clientMsgId], {
          status: "failed",
          lastError: message,
        });
        await this.db.messages.update(
          [entry.ownerUserId, entry.conversationId, entry.clientMsgId],
          { deliveryStatus: "failed", failureReason: message }
        );
        await this.db.failedSync.put({
          ownerUserId: entry.ownerUserId,
          id: entry.clientMsgId,
          clientMsgId: entry.clientMsgId,
          conversationId: entry.conversationId,
          body: entry.body,
          errorCode: code,
          errorMessage: message,
          permanent,
          failedAt: nowIso,
        });
      }
    );
  }

  async pullIncrementalDelta(ownerUserId: string): Promise<number> {
    const checkpoint = await this.db.syncCheckpoints.get([ownerUserId, "global"]);
    let sinceSeq = checkpoint?.lastServerSeq ?? 0;
    const since = checkpoint?.lastSyncedAt;
    let totalMerged = 0;
    let hasMore = true;
    let safetyPages = 0;

    while (hasMore && safetyPages < 10) {
      safetyPages += 1;
      const delta = await this.transport.pullDelta({
        since,
        sinceSeq,
        limit: 100,
      });
      for (const msg of delta.messages) {
        await upsertServerMessage(this.db, ownerUserId, msg);
        totalMerged += 1;
      }
      sinceSeq = Math.max(sinceSeq, delta.nextSeq);
      await this.db.syncCheckpoints.put({
        ownerUserId,
        scope: "global",
        lastSyncedAt: delta.serverTime,
        lastServerSeq: sinceSeq,
      });
      hasMore = delta.hasMore;
    }

    return totalMerged;
  }
}

type LocalConversation = import("./db").LocalConversation;
