import Dexie, { type Table } from "dexie";
import type {
  AttachmentUploadMeta,
  CallSessionRecord,
  ConversationSummary,
  MessageRecord,
} from "@nodus/shared-types";

// -----------------------------------------------------------------------------
// User-Scoped IndexedDB Schema (Dexie v1)
//
// EVERY record carries `ownerUserId` as the leading compound key component so
// Account B can NEVER read Account A's cached chats, drafts, or outbox even
// on a shared browser profile.
// -----------------------------------------------------------------------------

export interface LocalConversation extends ConversationSummary {
  ownerUserId: string;
  cachedAt: string;
}

export interface LocalParticipant {
  ownerUserId: string;
  conversationId: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: "owner" | "admin" | "member";
  cachedAt: string;
}

export interface LocalMessage extends MessageRecord {
  ownerUserId: string;
  cachedAt: string;
  /** True when created locally & not yet acknowledged by server */
  isLocalOnly?: boolean;
}

export interface OutboxEntry {
  ownerUserId: string;
  clientMsgId: string;
  conversationId: string;
  messageType: MessageRecord["messageType"];
  body: string;
  originTransport: MessageRecord["originTransport"];
  replyToId: string | null;
  clientCreatedAt: string;
  status: "queued" | "syncing" | "retry_wait" | "failed";
  attempts: number;
  nextRetryAt: number;
  lastError: string | null;
  createdAt: number;
  seq: number;
}

export interface LocalDraft {
  ownerUserId: string;
  conversationId: string;
  text: string;
  replyToId: string | null;
  updatedAt: string;
}

export interface LocalPreference {
  ownerUserId: string;
  key: string;
  value: unknown;
  updatedAt: string;
}

export interface SyncCheckpoint {
  ownerUserId: string;
  scope: string; // e.g., "global" or "conv:<id>"
  lastSyncedAt: string;
  lastServerSeq: number;
}

export interface FailedSyncRecord {
  ownerUserId: string;
  id: string;
  clientMsgId: string;
  conversationId: string;
  body: string;
  errorCode: string;
  errorMessage: string;
  permanent: boolean;
  failedAt: string;
}

export interface LocalAttachment extends AttachmentUploadMeta {
  ownerUserId: string;
  /** Optional local Blob reference — omitted for huge files to prevent RAM pressure */
  localBlob?: Blob;
}

export interface LocalProfile {
  ownerUserId: string;
  id: string;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  cachedAt: string;
}

export interface LocalCallRecord extends CallSessionRecord {
  ownerUserId: string;
  cachedAt: string;
}

export class NodusOfflineDb extends Dexie {
  conversations!: Table<LocalConversation, [string, string]>;
  participants!: Table<LocalParticipant, [string, string, string]>;
  messages!: Table<LocalMessage, [string, string, string]>;
  outbox!: Table<OutboxEntry, [string, string]>;
  drafts!: Table<LocalDraft, [string, string]>;
  preferences!: Table<LocalPreference, [string, string]>;
  syncCheckpoints!: Table<SyncCheckpoint, [string, string]>;
  failedSync!: Table<FailedSyncRecord, [string, string]>;
  attachments!: Table<LocalAttachment, [string, string]>;
  profiles!: Table<LocalProfile, [string, string]>;
  callHistory!: Table<LocalCallRecord, [string, string]>;

  constructor(name: string = "nodus_offline_v1") {
    super(name);
    this.version(1).stores({
      conversations:
        "[ownerUserId+id], ownerUserId, lastMessageAt, isArchived",
      participants:
        "[ownerUserId+conversationId+userId], ownerUserId, conversationId",
      messages:
        "[ownerUserId+conversationId+clientMsgId], ownerUserId, id, conversationId, senderId, clientCreatedAt, deliveryStatus, serverSeq",
      outbox:
        "[ownerUserId+clientMsgId], ownerUserId, conversationId, status, nextRetryAt, createdAt, seq",
      drafts: "[ownerUserId+conversationId], ownerUserId, updatedAt",
      preferences: "[ownerUserId+key], ownerUserId",
      syncCheckpoints: "[ownerUserId+scope], ownerUserId",
      failedSync: "[ownerUserId+id], ownerUserId, clientMsgId, conversationId, failedAt",
      attachments:
        "[ownerUserId+id], ownerUserId, conversationId, messageClientId, uploadStatus",
      profiles: "[ownerUserId+id], ownerUserId, username",
    });
    // Non-destructive v2 upgrade: add user-scoped local call history cache
    this.version(2).stores({
      conversations:
        "[ownerUserId+id], ownerUserId, lastMessageAt, isArchived",
      participants:
        "[ownerUserId+conversationId+userId], ownerUserId, conversationId",
      messages:
        "[ownerUserId+conversationId+clientMsgId], ownerUserId, id, conversationId, senderId, clientCreatedAt, deliveryStatus, serverSeq",
      outbox:
        "[ownerUserId+clientMsgId], ownerUserId, conversationId, status, nextRetryAt, createdAt, seq",
      drafts: "[ownerUserId+conversationId], ownerUserId, updatedAt",
      preferences: "[ownerUserId+key], ownerUserId",
      syncCheckpoints: "[ownerUserId+scope], ownerUserId",
      failedSync: "[ownerUserId+id], ownerUserId, clientMsgId, conversationId, failedAt",
      attachments:
        "[ownerUserId+id], ownerUserId, conversationId, messageClientId, uploadStatus",
      profiles: "[ownerUserId+id], ownerUserId, username",
      callHistory:
        "[ownerUserId+id], ownerUserId, conversationId, startedAt",
    });
  }
}

let singletonDb: NodusOfflineDb | null = null;

export function getOfflineDb(): NodusOfflineDb | null {
  if (typeof indexedDB === "undefined") return null;
  if (!singletonDb) {
    singletonDb = new NodusOfflineDb();
  }
  return singletonDb;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; inner?: { name?: string } };
  return (
    e.name === "QuotaExceededError" ||
    e.inner?.name === "QuotaExceededError"
  );
}

export interface StorageStats {
  supported: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  cachedConversations: number;
  cachedMessages: number;
  cachedAttachments: number;
  cachedProfiles: number;
  pendingOutbox: number;
  failedSyncCount: number;
  lastSyncedAt: string | null;
  backgroundSyncSupported: boolean;
}

export async function collectStorageStats(
  db: NodusOfflineDb,
  ownerUserId: string
): Promise<StorageStats> {
  const [
    cachedConversations,
    cachedMessages,
    cachedAttachments,
    cachedProfiles,
    pendingOutbox,
    failedSyncCount,
    checkpoint,
  ] = await Promise.all([
    db.conversations.where("ownerUserId").equals(ownerUserId).count(),
    db.messages.where("ownerUserId").equals(ownerUserId).count(),
    db.attachments.where("ownerUserId").equals(ownerUserId).count(),
    db.profiles.where("ownerUserId").equals(ownerUserId).count(),
    db.outbox.where("ownerUserId").equals(ownerUserId).count(),
    db.failedSync.where("ownerUserId").equals(ownerUserId).count(),
    db.syncCheckpoints.get([ownerUserId, "global"]),
  ]);

  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage ?? null;
      quotaBytes = est.quota ?? null;
    } catch {
      // Ignore unsupported quota call
    }
  }

  const backgroundSyncSupported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "SyncManager" in window;

  return {
    supported: true,
    usageBytes,
    quotaBytes,
    cachedConversations,
    cachedMessages,
    cachedAttachments,
    cachedProfiles,
    pendingOutbox,
    failedSyncCount,
    lastSyncedAt: checkpoint?.lastSyncedAt ?? null,
    backgroundSyncSupported,
  };
}

/**
 * Clears cached synced records for a user WITHOUT touching pending outbox
 * messages or server-side conversations.
 */
export async function clearSafeLocalCache(
  db: NodusOfflineDb,
  ownerUserId: string
): Promise<void> {
  await db.transaction(
    "rw",
    [db.messages, db.conversations, db.participants, db.profiles, db.attachments, db.syncCheckpoints, db.callHistory],
    async () => {
      // Preserve any message that is still local-only / pending sync!
      const localOnly = await db.messages
        .where("ownerUserId")
        .equals(ownerUserId)
        .filter((m) => Boolean(m.isLocalOnly))
        .toArray();
      await db.messages.where("ownerUserId").equals(ownerUserId).delete();
      if (localOnly.length > 0) {
        await db.messages.bulkPut(localOnly);
      }

      await db.participants.where("ownerUserId").equals(ownerUserId).delete();
      await db.profiles.where("ownerUserId").equals(ownerUserId).delete();
      await db.attachments
        .where("ownerUserId")
        .equals(ownerUserId)
        .filter((a) => a.uploadStatus === "uploaded")
        .delete();
      await db.syncCheckpoints.where("ownerUserId").equals(ownerUserId).delete();
      await db.callHistory.where("ownerUserId").equals(ownerUserId).delete();
    }
  );
}

/**
 * Keeps browser IndexedDB cache bounded without ever evicting unsynced
 * local-only outgoing messages.
 */
export async function pruneLocalCache(
  db: NodusOfflineDb,
  ownerUserId: string,
  options: { maxSyncedMessages?: number; maxCallRecords?: number } = {}
): Promise<{ prunedMessages: number; prunedCalls: number }> {
  const maxMsgs = options.maxSyncedMessages ?? 2500;
  const maxCalls = options.maxCallRecords ?? 200;
  let prunedMessages = 0;
  let prunedCalls = 0;

  await db.transaction("rw", [db.messages, db.callHistory], async () => {
    const synced = await db.messages
      .where("ownerUserId")
      .equals(ownerUserId)
      .filter((m) => !m.isLocalOnly)
      .toArray();
    if (synced.length > maxMsgs) {
      synced.sort(
        (a, b) =>
          new Date(a.clientCreatedAt).getTime() - new Date(b.clientCreatedAt).getTime()
      );
      const toDelete = synced.slice(0, synced.length - maxMsgs);
      await db.messages.bulkDelete(
        toDelete.map((m) => [ownerUserId, m.conversationId, m.clientMsgId] as [string, string, string])
      );
      prunedMessages = toDelete.length;
    }

    const calls = await db.callHistory
      .where("ownerUserId")
      .equals(ownerUserId)
      .toArray();
    if (calls.length > maxCalls) {
      calls.sort(
        (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime()
      );
      const toDelete = calls.slice(0, calls.length - maxCalls);
      await db.callHistory.bulkDelete(
        toDelete.map((c) => [ownerUserId, c.id] as [string, string])
      );
      prunedCalls = toDelete.length;
    }
  });

  return { prunedMessages, prunedCalls };
}

export async function cacheCallHistory(
  db: NodusOfflineDb,
  ownerUserId: string,
  calls: CallSessionRecord[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.callHistory.bulkPut(
    calls.map((c) => ({ ...c, ownerUserId, cachedAt: nowIso }))
  );
}

export async function loadCachedCallHistory(
  db: NodusOfflineDb,
  ownerUserId: string,
  conversationId?: string
): Promise<LocalCallRecord[]> {
  const rows = await db.callHistory
    .where("ownerUserId")
    .equals(ownerUserId)
    .filter((c) => (!conversationId ? true : c.conversationId === conversationId))
    .toArray();
  return rows.sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}
