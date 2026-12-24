import * as SQLite from "expo-sqlite";
import type {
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
const SCHEMA_VERSION = 1;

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
      const oldRank = STATUS_RANK[existing.delivery_status] ?? 0;
      const newRank = STATUS_RANK[message.deliveryStatus] ?? 0;
      const merged: MessageRecord = {
        ...message,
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
  });

  return { duplicate };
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
     WHERE owner_user_id = ? AND status = 'queued' AND next_retry_at_ms <= ?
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
    ]) {
      await db.runAsync(`DELETE FROM ${table} WHERE owner_user_id = ?`, [ownerUserId]);
    }
  });
}
