import * as SQLite from "expo-sqlite";
import type {
  CallSessionRecord,
  ContactRecord,
  ConversationSummary,
  MessageRecord,
  OriginTransport,
  PairedDeviceRecord,
} from "@nodus/shared-types";

// =============================================================================
// Nodus Native SQLite Offline Database (Phase 5)
//
// Preserves 100% schema & ID parity with Web IndexedDB (`nodus_offline_v1`)
// and PostgreSQL (`public.conversations`, `public.messages`).
//
// Security note:
//   - Every table is strictly scoped by `owner_user_id` so switching accounts
//     on the same phone NEVER leaks another user's conversations or outbox.
//   - Ordinary SQLite is NOT automatically encrypted at rest; evaluate
//     SQLCipher + Keychain/Keystore key wrapping for production release.
// =============================================================================

const DB_NAME = "nodus_mobile_v1.db";
const SCHEMA_VERSION = 2;

let dbInstance: SQLite.SQLiteDatabase | null = null;

export interface MobileOutboxRow {
  ownerUserId: string;
  clientMsgId: string;
  conversationId: string;
  body: string;
  replyToId: string | null;
  originTransport: OriginTransport;
  clientCreatedAt: string;
  attemptCount: number;
  nextRetryAtMs: number;
  status: "queued" | "syncing" | "failed_permanent";
  lastError: string | null;
}

export async function getMobileDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbInstance) {
    dbInstance = await SQLite.openDatabaseAsync(DB_NAME);
    await migrateDatabase(dbInstance);
  }
  return dbInstance;
}

async function migrateDatabase(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  const versionRow = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  const current = versionRow?.user_version ?? 0;

  if (current < 1) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS conversations (
        owner_user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        json_data TEXT NOT NULL,
        last_message_at TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_mob_conv_time
        ON conversations (owner_user_id, last_message_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
        owner_user_id TEXT NOT NULL,
        client_msg_id TEXT NOT NULL,
        id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        origin_transport TEXT NOT NULL,
        delivery_status TEXT NOT NULL,
        server_seq INTEGER,
        rev INTEGER,
        client_created_at TEXT NOT NULL,
        json_data TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, client_msg_id)
      );
      CREATE INDEX IF NOT EXISTS idx_mob_msg_conv
        ON messages (owner_user_id, conversation_id, client_created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_mob_msg_id
        ON messages (owner_user_id, id);

      CREATE TABLE IF NOT EXISTS outbox (
        owner_user_id TEXT NOT NULL,
        client_msg_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        body TEXT NOT NULL,
        reply_to_id TEXT,
        origin_transport TEXT NOT NULL,
        client_created_at TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'queued',
        last_error TEXT,
        PRIMARY KEY (owner_user_id, client_msg_id)
      );
      CREATE INDEX IF NOT EXISTS idx_mob_outbox_due
        ON outbox (owner_user_id, status, next_retry_at_ms ASC);

      CREATE TABLE IF NOT EXISTS drafts (
        owner_user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        text TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, conversation_id)
      );

      CREATE TABLE IF NOT EXISTS sync_checkpoints (
        owner_user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, key)
      );

      CREATE TABLE IF NOT EXISTS paired_devices (
        owner_user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        peer_device_id TEXT NOT NULL,
        trust_status TEXT NOT NULL,
        json_data TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, id)
      );

      CREATE TABLE IF NOT EXISTS receipts (
        owner_user_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        state TEXT NOT NULL,
        transport TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, message_id, state)
      );

      CREATE TABLE IF NOT EXISTS attachments (
        owner_user_id TEXT NOT NULL,
        transfer_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        client_msg_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256_hex TEXT,
        local_uri TEXT,
        status TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, transfer_id)
      );

      CREATE TABLE IF NOT EXISTS contacts (
        owner_user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        json_data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, id)
      );

      PRAGMA user_version = 1;
    `);
  }

  if (current < 2) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS profiles (
        owner_user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        username TEXT NOT NULL,
        json_data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, id)
      );

      CREATE TABLE IF NOT EXISTS call_history (
        owner_user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        json_data TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_mob_calls_time
        ON call_history (owner_user_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS cache_meta (
        owner_user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, key)
      );

      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }
}

export async function upsertConversations(
  ownerUserId: string,
  items: ConversationSummary[]
): Promise<void> {
  const db = await getMobileDb();
  const now = Date.now();
  await db.withTransactionAsync(async () => {
    for (const item of items) {
      await db.runAsync(
        `INSERT INTO conversations (owner_user_id, id, json_data, last_message_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_user_id, id) DO UPDATE SET
           json_data = excluded.json_data,
           last_message_at = excluded.last_message_at,
           updated_at = excluded.updated_at`,
        [ownerUserId, item.id, JSON.stringify(item), item.lastMessageAt, now]
      );
    }
  });
}

export async function loadConversations(ownerUserId: string): Promise<ConversationSummary[]> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{ json_data: string }>(
    `SELECT json_data FROM conversations
     WHERE owner_user_id = ?
     ORDER BY last_message_at DESC`,
    [ownerUserId]
  );
  return rows.map((r) => JSON.parse(r.json_data) as ConversationSummary);
}

export async function clearConversationUnread(
  ownerUserId: string,
  conversationId: string
): Promise<void> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ json_data: string }>(
    `SELECT json_data FROM conversations WHERE owner_user_id = ? AND id = ?`,
    [ownerUserId, conversationId]
  );
  if (!row) return;
  const conv = JSON.parse(row.json_data) as ConversationSummary;
  if (conv.unreadCount === 0 && !conv.isMarkedUnread) return;
  const updated: ConversationSummary = {
    ...conv,
    unreadCount: 0,
    isMarkedUnread: false,
  };
  await db.runAsync(
    `UPDATE conversations SET json_data = ?, updated_at = ?
     WHERE owner_user_id = ? AND id = ?`,
    [JSON.stringify(updated), Date.now(), ownerUserId, conversationId]
  );
}

export async function updateConversationPeerPresence(
  ownerUserId: string,
  peerUserId: string,
  isOnline: boolean,
  lastSeenAt?: string | null
): Promise<void> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{ id: string; json_data: string }>(
    `SELECT id, json_data FROM conversations WHERE owner_user_id = ?`,
    [ownerUserId]
  );
  await db.withTransactionAsync(async () => {
    for (const r of rows) {
      const conv = JSON.parse(r.json_data) as ConversationSummary;
      if (conv.peer?.id !== peerUserId) continue;
      const updated: ConversationSummary = {
        ...conv,
        peer: {
          ...conv.peer,
          isOnline,
          lastSeenAt: lastSeenAt !== undefined ? lastSeenAt : conv.peer.lastSeenAt,
        },
      };
      await db.runAsync(
        `UPDATE conversations SET json_data = ?, updated_at = ?
         WHERE owner_user_id = ? AND id = ?`,
        [JSON.stringify(updated), Date.now(), ownerUserId, r.id]
      );
    }
  });
}

export async function getCachedPeerDisplayName(
  ownerUserId: string,
  peerUserId: string
): Promise<string | null> {
  const db = await getMobileDb();
  const prof = await db.getFirstAsync<{ json_data: string }>(
    `SELECT json_data FROM profiles WHERE owner_user_id = ? AND id = ?`,
    [ownerUserId, peerUserId]
  );
  if (prof) {
    try {
      const parsed = JSON.parse(prof.json_data) as { displayName?: string; username?: string };
      if (parsed.displayName) return parsed.displayName;
      if (parsed.username) return `@${parsed.username}`;
    } catch {
      // fall through
    }
  }
  const convs = await db.getAllAsync<{ json_data: string }>(
    `SELECT json_data FROM conversations WHERE owner_user_id = ?`,
    [ownerUserId]
  );
  for (const r of convs) {
    try {
      const c = JSON.parse(r.json_data) as ConversationSummary;
      if (c.peer?.id === peerUserId && c.peer.displayName) {
        return c.peer.displayName;
      }
    } catch {
      // ignore malformed row
    }
  }
  return null;
}

/**
 * Persists a message atomically while enforcing non-regression of delivery states
 * (`read` > `delivered` > `server_stored` > `accepted_nearby` > `waiting_connection`).
 */
const STATUS_RANK: Record<string, number> = {
  failed: 0,
  saving_local: 1,
  saved_local: 2,
  waiting_connection: 3,
  waiting_nearby: 3,
  pending: 3,
  establishing_direct: 4,
  sending_direct: 4,
  syncing: 4,
  sending: 4,
  accepted_nearby: 5,
  waiting_server_sync: 5,
  server_stored: 6,
  server_synced: 6,
  delivered: 7,
  read: 8,
};

export async function upsertMessage(
  ownerUserId: string,
  message: MessageRecord
): Promise<{ duplicate: boolean }> {
  const db = await getMobileDb();
  let duplicate = false;

  await db.withTransactionAsync(async () => {
    const existing = await db.getFirstAsync<{ delivery_status: string; json_data: string }>(
      `SELECT delivery_status, json_data FROM messages
       WHERE owner_user_id = ? AND client_msg_id = ?`,
      [ownerUserId, message.clientMsgId]
    );
    if (existing) {
      duplicate = true;
      const oldMsg = JSON.parse(existing.json_data) as MessageRecord;
      const oldRank = STATUS_RANK[existing.delivery_status] ?? 0;
      const newRank = STATUS_RANK[message.deliveryStatus] ?? 0;
      // Preserve body & metadata when receiving a sparse transport ACK update
      const merged: MessageRecord = {
        ...oldMsg,
        ...message,
        body:
          message.deletedForAllAt
            ? null
            : message.body !== null && message.body !== undefined
              ? message.body
              : oldMsg.body,
        deliveryStatus:
          newRank >= oldRank
            ? message.deliveryStatus
            : (existing.delivery_status as MessageRecord["deliveryStatus"]),
      };
      await db.runAsync(
        `UPDATE messages
         SET id = ?, delivery_status = ?, server_seq = COALESCE(?, server_seq),
             rev = COALESCE(?, rev), json_data = ?
         WHERE owner_user_id = ? AND client_msg_id = ?`,
        [
          merged.id,
          merged.deliveryStatus,
          merged.serverSeq ?? null,
          merged.rev ?? null,
          JSON.stringify(merged),
          ownerUserId,
          merged.clientMsgId,
        ]
      );
    } else {
      await db.runAsync(
        `INSERT INTO messages (
           owner_user_id, client_msg_id, id, conversation_id, sender_id,
           origin_transport, delivery_status, server_seq, rev, client_created_at, json_data
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ownerUserId,
          message.clientMsgId,
          message.id,
          message.conversationId,
          message.senderId,
          message.originTransport,
          message.deliveryStatus,
          message.serverSeq ?? null,
          message.rev ?? null,
          message.clientCreatedAt,
          JSON.stringify(message),
        ]
      );
    }

    // Keep cached conversation preview & ordering up-to-date offline
    const convRow = await db.getFirstAsync<{ json_data: string; last_message_at: string }>(
      `SELECT json_data, last_message_at FROM conversations
       WHERE owner_user_id = ? AND id = ?`,
      [ownerUserId, message.conversationId]
    );
    if (convRow) {
      const conv = JSON.parse(convRow.json_data) as ConversationSummary;
      const prevTs = new Date(convRow.last_message_at).getTime();
      const nextTs = new Date(message.clientCreatedAt).getTime();
      if (nextTs >= prevTs || conv.lastMessage?.id === message.clientMsgId || conv.lastMessage?.id === message.id) {
        const updatedConv: ConversationSummary = {
          ...conv,
          lastMessageAt: nextTs >= prevTs ? message.clientCreatedAt : conv.lastMessageAt,
          lastMessage: {
            id: message.id,
            senderId: message.senderId,
            body: message.deletedForAllAt ? null : message.body ?? conv.lastMessage?.body ?? null,
            messageType: message.messageType,
            deletedForAllAt: message.deletedForAllAt,
            createdAt: message.createdAt,
            deliveryStatus: message.deliveryStatus,
          },
        };
        await db.runAsync(
          `UPDATE conversations SET json_data = ?, last_message_at = ?, updated_at = ?
           WHERE owner_user_id = ? AND id = ?`,
          [JSON.stringify(updatedConv), updatedConv.lastMessageAt, Date.now(), ownerUserId, message.conversationId]
        );
      }
    }
  });

  return { duplicate };
}

export async function upsertMessagesBatch(
  ownerUserId: string,
  items: MessageRecord[]
): Promise<void> {
  if (items.length === 0) return;
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    for (const message of items) {
      const existing = await db.getFirstAsync<{ delivery_status: string; json_data: string }>(
        `SELECT delivery_status, json_data FROM messages
         WHERE owner_user_id = ? AND client_msg_id = ?`,
        [ownerUserId, message.clientMsgId]
      );
      let merged: MessageRecord = message;
      if (existing) {
        const oldMsg = JSON.parse(existing.json_data) as MessageRecord;
        const oldRank = STATUS_RANK[existing.delivery_status] ?? 0;
        const newRank = STATUS_RANK[message.deliveryStatus] ?? 0;
        merged = {
          ...oldMsg,
          ...message,
          body: message.deletedForAllAt
            ? null
            : message.body !== null && message.body !== undefined
              ? message.body
              : oldMsg.body,
          deliveryStatus:
            newRank >= oldRank
              ? message.deliveryStatus
              : (existing.delivery_status as MessageRecord["deliveryStatus"]),
        };
        await db.runAsync(
          `UPDATE messages
           SET id = ?, delivery_status = ?, server_seq = COALESCE(?, server_seq),
               rev = COALESCE(?, rev), json_data = ?
           WHERE owner_user_id = ? AND client_msg_id = ?`,
          [
            merged.id,
            merged.deliveryStatus,
            merged.serverSeq ?? null,
            merged.rev ?? null,
            JSON.stringify(merged),
            ownerUserId,
            merged.clientMsgId,
          ]
        );
      } else {
        await db.runAsync(
          `INSERT INTO messages (
             owner_user_id, client_msg_id, id, conversation_id, sender_id,
             origin_transport, delivery_status, server_seq, rev, client_created_at, json_data
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ownerUserId,
            message.clientMsgId,
            message.id,
            message.conversationId,
            message.senderId,
            message.originTransport,
            message.deliveryStatus,
            message.serverSeq ?? null,
            message.rev ?? null,
            message.clientCreatedAt,
            JSON.stringify(message),
          ]
        );
      }
    }
  });
}

/**
 * Updates only delivery status (and optional failure reason) without ever
 * overwriting message body or metadata. Also keeps cached conversation list
 * preview ticks (`conversations.lastMessage.deliveryStatus`) in sync!
 */
export async function updateMessageStatus(
  ownerUserId: string,
  clientMsgId: string,
  nextStatus: MessageRecord["deliveryStatus"],
  failureReason?: string | null
): Promise<MessageRecord | null> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ delivery_status: string; json_data: string }>(
    `SELECT delivery_status, json_data FROM messages
     WHERE owner_user_id = ? AND (client_msg_id = ? OR id = ?)`,
    [ownerUserId, clientMsgId, clientMsgId]
  );
  if (!row) return null;

  const existing = JSON.parse(row.json_data) as MessageRecord;
  const oldRank = STATUS_RANK[row.delivery_status] ?? 0;
  const newRank = STATUS_RANK[nextStatus] ?? 0;
  const effectiveStatus =
    nextStatus === "failed" || newRank >= oldRank ? nextStatus : existing.deliveryStatus;

  const updated: MessageRecord = {
    ...existing,
    deliveryStatus: effectiveStatus,
    failureReason: failureReason !== undefined ? failureReason : existing.failureReason,
  };
  await db.runAsync(
    `UPDATE messages SET delivery_status = ?, json_data = ?
     WHERE owner_user_id = ? AND client_msg_id = ?`,
    [effectiveStatus, JSON.stringify(updated), ownerUserId, existing.clientMsgId]
  );

  // Sync chat-list preview tick status so blue ticks persist outside the chat too
  const convRow = await db.getFirstAsync<{ json_data: string }>(
    `SELECT json_data FROM conversations WHERE owner_user_id = ? AND id = ?`,
    [ownerUserId, existing.conversationId]
  );
  if (convRow) {
    const conv = JSON.parse(convRow.json_data) as ConversationSummary;
    if (
      conv.lastMessage &&
      (conv.lastMessage.id === existing.id || conv.lastMessage.id === existing.clientMsgId)
    ) {
      const prevRank = STATUS_RANK[conv.lastMessage.deliveryStatus ?? "server_stored"] ?? 0;
      const effRank = STATUS_RANK[effectiveStatus] ?? 0;
      if (effectiveStatus === "failed" || effRank >= prevRank) {
        const updatedConv: ConversationSummary = {
          ...conv,
          lastMessage: { ...conv.lastMessage, deliveryStatus: effectiveStatus },
        };
        await db.runAsync(
          `UPDATE conversations SET json_data = ?, updated_at = ?
           WHERE owner_user_id = ? AND id = ?`,
          [JSON.stringify(updatedConv), Date.now(), ownerUserId, existing.conversationId]
        );
      }
    }
  }

  return updated;
}

export async function searchLocalMessages(
  ownerUserId: string,
  query: string,
  conversationId?: string,
  limit = 50
): Promise<MessageRecord[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const db = await getMobileDb();
  const rows = conversationId
    ? await db.getAllAsync<{ json_data: string }>(
        `SELECT json_data FROM messages
         WHERE owner_user_id = ? AND conversation_id = ?
         ORDER BY client_created_at DESC
         LIMIT 500`,
        [ownerUserId, conversationId]
      )
    : await db.getAllAsync<{ json_data: string }>(
        `SELECT json_data FROM messages
         WHERE owner_user_id = ?
         ORDER BY client_created_at DESC
         LIMIT 500`,
        [ownerUserId]
      );
  const matches: MessageRecord[] = [];
  for (const r of rows) {
    const m = JSON.parse(r.json_data) as MessageRecord;
    if (!m.deletedForAllAt && (m.body ?? "").toLowerCase().includes(q)) {
      matches.push(m);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

export async function deleteLocalMessage(
  ownerUserId: string,
  clientMsgId: string
): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM messages WHERE owner_user_id = ? AND (client_msg_id = ? OR id = ?)`,
      [ownerUserId, clientMsgId, clientMsgId]
    );
    await db.runAsync(
      `DELETE FROM outbox WHERE owner_user_id = ? AND client_msg_id = ?`,
      [ownerUserId, clientMsgId]
    );
  });
}

export async function loadMessages(
  ownerUserId: string,
  conversationId: string,
  limit = 100
): Promise<MessageRecord[]> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{ json_data: string }>(
    `SELECT json_data FROM messages
     WHERE owner_user_id = ? AND conversation_id = ?
     ORDER BY client_created_at ASC, client_msg_id ASC
     LIMIT ?`,
    [ownerUserId, conversationId, limit]
  );
  return rows.map((r) => JSON.parse(r.json_data) as MessageRecord);
}

export async function enqueueOutboxMessage(row: Omit<MobileOutboxRow, "attemptCount" | "nextRetryAtMs" | "status" | "lastError">): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO outbox (
       owner_user_id, client_msg_id, conversation_id, body, reply_to_id,
       origin_transport, client_created_at, attempt_count, next_retry_at_ms, status, last_error
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'queued', NULL)`,
    [
      row.ownerUserId,
      row.clientMsgId,
      row.conversationId,
      row.body,
      row.replyToId,
      row.originTransport,
      row.clientCreatedAt,
    ]
  );
}

export async function getDueOutboxItems(ownerUserId: string, nowMs = Date.now()): Promise<MobileOutboxRow[]> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{
    owner_user_id: string;
    client_msg_id: string;
    conversation_id: string;
    body: string;
    reply_to_id: string | null;
    origin_transport: OriginTransport;
    client_created_at: string;
    attempt_count: number;
    next_retry_at_ms: number;
    status: "queued" | "syncing" | "failed_permanent";
    last_error: string | null;
  }>(
    `SELECT * FROM outbox
     WHERE owner_user_id = ? AND status IN ('queued', 'syncing') AND next_retry_at_ms <= ?
     ORDER BY client_created_at ASC
     LIMIT 50`,
    [ownerUserId, nowMs]
  );
  return rows.map((r) => ({
    ownerUserId: r.owner_user_id,
    clientMsgId: r.client_msg_id,
    conversationId: r.conversation_id,
    body: r.body,
    replyToId: r.reply_to_id,
    originTransport: r.origin_transport,
    clientCreatedAt: r.client_created_at,
    attemptCount: r.attempt_count,
    nextRetryAtMs: r.next_retry_at_ms,
    status: r.status,
    lastError: r.last_error,
  }));
}

export async function getPendingOutboxCount(ownerUserId: string): Promise<number> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM outbox WHERE owner_user_id = ? AND status != 'failed_permanent'`,
    [ownerUserId]
  );
  return row?.c ?? 0;
}

export async function getFailedOutboxCount(ownerUserId: string): Promise<number> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM outbox WHERE owner_user_id = ? AND status = 'failed_permanent'`,
    [ownerUserId]
  );
  return row?.c ?? 0;
}

export async function retryOutboxItem(ownerUserId: string, clientMsgId: string): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `UPDATE outbox SET status = 'queued', attempt_count = 0, next_retry_at_ms = 0, last_error = NULL
     WHERE owner_user_id = ? AND client_msg_id = ?`,
    [ownerUserId, clientMsgId]
  );
  await updateMessageStatus(ownerUserId, clientMsgId, "waiting_connection", null);
}

export async function retryAllFailedOutbox(ownerUserId: string): Promise<void> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{ client_msg_id: string }>(
    `SELECT client_msg_id FROM outbox WHERE owner_user_id = ? AND status = 'failed_permanent'`,
    [ownerUserId]
  );
  await db.runAsync(
    `UPDATE outbox SET status = 'queued', attempt_count = 0, next_retry_at_ms = 0, last_error = NULL
     WHERE owner_user_id = ? AND status = 'failed_permanent'`,
    [ownerUserId]
  );
  for (const r of rows) {
    await updateMessageStatus(ownerUserId, r.client_msg_id, "waiting_connection", null);
  }
}

export async function removeOutboxItem(ownerUserId: string, clientMsgId: string): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `DELETE FROM outbox WHERE owner_user_id = ? AND client_msg_id = ?`,
    [ownerUserId, clientMsgId]
  );
}

export async function markOutboxRetry(
  ownerUserId: string,
  clientMsgId: string,
  attemptCount: number,
  nextRetryAtMs: number,
  lastError: string,
  permanent: boolean
): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `UPDATE outbox
     SET attempt_count = ?, next_retry_at_ms = ?, status = ?, last_error = ?
     WHERE owner_user_id = ? AND client_msg_id = ?`,
    [
      attemptCount,
      nextRetryAtMs,
      permanent ? "failed_permanent" : "queued",
      lastError,
      ownerUserId,
      clientMsgId,
    ]
  );
}

export async function getSyncCheckpoint(ownerUserId: string, key: string): Promise<number> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_checkpoints WHERE owner_user_id = ? AND key = ?`,
    [ownerUserId, key]
  );
  return row ? Number(row.value) || 0 : 0;
}

export async function setSyncCheckpoint(ownerUserId: string, key: string, value: number): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT INTO sync_checkpoints (owner_user_id, key, value, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (owner_user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [ownerUserId, key, String(value), Date.now()]
  );
}

export async function saveDraft(ownerUserId: string, conversationId: string, text: string): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT INTO drafts (owner_user_id, conversation_id, text, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (owner_user_id, conversation_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
    [ownerUserId, conversationId, text, Date.now()]
  );
}

export async function loadDraft(ownerUserId: string, conversationId: string): Promise<string> {
  const db = await getMobileDb();
  const row = await db.getFirstAsync<{ text: string }>(
    `SELECT text FROM drafts WHERE owner_user_id = ? AND conversation_id = ?`,
    [ownerUserId, conversationId]
  );
  return row?.text ?? "";
}

export async function savePairedDevices(ownerUserId: string, items: PairedDeviceRecord[]): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM paired_devices WHERE owner_user_id = ?`, [ownerUserId]);
    for (const item of items) {
      await db.runAsync(
        `INSERT INTO paired_devices (owner_user_id, id, peer_device_id, trust_status, json_data)
         VALUES (?, ?, ?, ?, ?)`,
        [ownerUserId, item.id, item.peerDeviceId, item.trustStatus, JSON.stringify(item)]
      );
    }
  });
}

export async function cacheContacts(ownerUserId: string, items: ContactRecord[]): Promise<void> {
  const db = await getMobileDb();
  const now = Date.now();
  await db.withTransactionAsync(async () => {
    for (const item of items) {
      await db.runAsync(
        `INSERT INTO contacts (owner_user_id, id, json_data, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (owner_user_id, id) DO UPDATE SET
           json_data = excluded.json_data, updated_at = excluded.updated_at`,
        [ownerUserId, item.id, JSON.stringify(item), now]
      );
      await db.runAsync(
        `INSERT INTO profiles (owner_user_id, id, username, json_data, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_user_id, id) DO UPDATE SET
           username = excluded.username, json_data = excluded.json_data, updated_at = excluded.updated_at`,
        [ownerUserId, item.peer.id, item.peer.username, JSON.stringify(item.peer), now]
      );
    }
  });
}

export async function loadCachedContacts(ownerUserId: string): Promise<ContactRecord[]> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{ json_data: string }>(
    `SELECT json_data FROM contacts WHERE owner_user_id = ? ORDER BY updated_at DESC`,
    [ownerUserId]
  );
  return rows.map((r) => JSON.parse(r.json_data) as ContactRecord);
}

export async function cacheCallHistory(ownerUserId: string, calls: CallSessionRecord[]): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    for (const c of calls) {
      await db.runAsync(
        `INSERT INTO call_history (owner_user_id, id, conversation_id, started_at, json_data)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_user_id, id) DO UPDATE SET json_data = excluded.json_data`,
        [ownerUserId, c.id, c.conversationId, c.startedAt, JSON.stringify(c)]
      );
    }
  });
}

export async function loadCachedCallHistory(
  ownerUserId: string,
  conversationId?: string
): Promise<CallSessionRecord[]> {
  const db = await getMobileDb();
  const rows = conversationId
    ? await db.getAllAsync<{ json_data: string }>(
        `SELECT json_data FROM call_history
         WHERE owner_user_id = ? AND conversation_id = ?
         ORDER BY started_at DESC LIMIT 100`,
        [ownerUserId, conversationId]
      )
    : await db.getAllAsync<{ json_data: string }>(
        `SELECT json_data FROM call_history
         WHERE owner_user_id = ?
         ORDER BY started_at DESC LIMIT 100`,
        [ownerUserId]
      );
  return rows.map((r) => JSON.parse(r.json_data) as CallSessionRecord);
}

export interface MobileStorageStats {
  cachedConversations: number;
  cachedMessages: number;
  cachedContacts: number;
  cachedCalls: number;
  pendingOutbox: number;
  failedOutbox: number;
  lastSyncedAt: string | null;
}

export async function getMobileStorageStats(ownerUserId: string): Promise<MobileStorageStats> {
  const db = await getMobileDb();
  const [convs, msgs, contacts, calls, pending, failed, lastSync] = await Promise.all([
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM conversations WHERE owner_user_id = ?`, [ownerUserId]),
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM messages WHERE owner_user_id = ?`, [ownerUserId]),
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM contacts WHERE owner_user_id = ?`, [ownerUserId]),
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM call_history WHERE owner_user_id = ?`, [ownerUserId]),
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM outbox WHERE owner_user_id = ? AND status != 'failed_permanent'`, [ownerUserId]),
    db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM outbox WHERE owner_user_id = ? AND status = 'failed_permanent'`, [ownerUserId]),
    db.getFirstAsync<{ value: string }>(`SELECT value FROM cache_meta WHERE owner_user_id = ? AND key = 'last_synced_at'`, [ownerUserId]),
  ]);
  return {
    cachedConversations: convs?.c ?? 0,
    cachedMessages: msgs?.c ?? 0,
    cachedContacts: contacts?.c ?? 0,
    cachedCalls: calls?.c ?? 0,
    pendingOutbox: pending?.c ?? 0,
    failedOutbox: failed?.c ?? 0,
    lastSyncedAt: lastSync?.value ?? null,
  };
}

export async function setLastSyncedAt(ownerUserId: string, iso: string): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT INTO cache_meta (owner_user_id, key, value, updated_at)
     VALUES (?, 'last_synced_at', ?, ?)
     ON CONFLICT (owner_user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [ownerUserId, iso, Date.now()]
  );
}

/**
 * Clears ONLY disposable cached records while strictly preserving every pending
 * or failed outgoing message in `outbox` and all unsent local `messages` + `drafts`.
 */
export async function clearDisposableCache(ownerUserId: string): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM messages
       WHERE owner_user_id = ?
         AND client_msg_id NOT IN (SELECT client_msg_id FROM outbox WHERE owner_user_id = ?)`,
      [ownerUserId, ownerUserId]
    );
    await db.runAsync(`DELETE FROM contacts WHERE owner_user_id = ?`, [ownerUserId]);
    await db.runAsync(`DELETE FROM profiles WHERE owner_user_id = ?`, [ownerUserId]);
    await db.runAsync(`DELETE FROM call_history WHERE owner_user_id = ?`, [ownerUserId]);
    await db.runAsync(`DELETE FROM sync_checkpoints WHERE owner_user_id = ?`, [ownerUserId]);
    await db.runAsync(`DELETE FROM cache_meta WHERE owner_user_id = ?`, [ownerUserId]);
  });
}

/**
 * Bounds local SQLite cache size without ever evicting pending/failed outbox items.
 */
export async function pruneDisposableCache(
  ownerUserId: string,
  maxMessages = 3000,
  maxCalls = 200
): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM messages
       WHERE owner_user_id = ?
         AND client_msg_id NOT IN (SELECT client_msg_id FROM outbox WHERE owner_user_id = ?)
         AND client_msg_id NOT IN (
           SELECT client_msg_id FROM messages
           WHERE owner_user_id = ?
           ORDER BY client_created_at DESC
           LIMIT ?
         )`,
      [ownerUserId, ownerUserId, ownerUserId, maxMessages]
    );
    await db.runAsync(
      `DELETE FROM call_history
       WHERE owner_user_id = ?
         AND id NOT IN (
           SELECT id FROM call_history
           WHERE owner_user_id = ?
           ORDER BY started_at DESC
           LIMIT ?
         )`,
      [ownerUserId, ownerUserId, maxCalls]
    );
  });
}

export async function clearUserScope(ownerUserId: string): Promise<void> {
  const db = await getMobileDb();
  await db.withTransactionAsync(async () => {
    for (const table of [
      "conversations",
      "messages",
      "outbox",
      "drafts",
      "sync_checkpoints",
      "paired_devices",
      "receipts",
      "attachments",
      "contacts",
      "profiles",
      "call_history",
      "cache_meta",
    ]) {
      await db.runAsync(`DELETE FROM ${table} WHERE owner_user_id = ?`, [ownerUserId]);
    }
  });
}
