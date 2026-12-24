import { getMobileDb } from "./sqlite";

// =============================================================================
// Mobile SQLite Extension for Phase 6 Store-and-Forward Mesh Bundles
// Stores ONLY opaque encrypted bundles + metadata (never plaintext!).
// =============================================================================

export interface LocalMeshBundleRow {
  bundleId: string;
  originalMessageId: string;
  conversationId: string;
  isOwnOutgoing: boolean;
  priority: "critical" | "high" | "normal" | "low";
  hopCount: number;
  maxHops: number;
  remainingCopies: number;
  payloadBytes: number;
  bundleJson: string;
  expiresAtMs: number;
  createdAtMs: number;
}

export async function ensureMeshSqliteSchema(): Promise<void> {
  const db = await getMobileDb();
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS mesh_bundles (
      bundle_id TEXT PRIMARY KEY,
      original_message_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      is_own_outgoing INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'normal',
      hop_count INTEGER NOT NULL DEFAULT 0,
      max_hops INTEGER NOT NULL DEFAULT 5,
      remaining_copies INTEGER NOT NULL DEFAULT 1,
      payload_bytes INTEGER NOT NULL,
      bundle_json TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mesh_bundles_exp ON mesh_bundles (expires_at_ms);
    CREATE INDEX IF NOT EXISTS idx_mesh_bundles_msg ON mesh_bundles (original_message_id);

    CREATE TABLE IF NOT EXISTS mesh_acks (
      ack_id TEXT PRIMARY KEY,
      bundle_id TEXT NOT NULL,
      original_message_id TEXT NOT NULL,
      ack_type TEXT NOT NULL,
      from_device_tag TEXT NOT NULL,
      recorded_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL
    );
  `);
}

export async function saveLocalMeshBundle(row: LocalMeshBundleRow): Promise<void> {
  await ensureMeshSqliteSchema();
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT OR IGNORE INTO mesh_bundles (
       bundle_id, original_message_id, conversation_id, is_own_outgoing,
       priority, hop_count, max_hops, remaining_copies, payload_bytes,
       bundle_json, expires_at_ms, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.bundleId,
      row.originalMessageId,
      row.conversationId,
      row.isOwnOutgoing ? 1 : 0,
      row.priority,
      row.hopCount,
      row.maxHops,
      row.remainingCopies,
      row.payloadBytes,
      row.bundleJson,
      row.expiresAtMs,
      row.createdAtMs,
    ]
  );
}

export async function pruneExpiredMeshBundles(nowMs = Date.now()): Promise<number> {
  await ensureMeshSqliteSchema();
  const db = await getMobileDb();
  // NEVER delete user's own unsent outgoing messages here — only expired third-party relay copies!
  const res = await db.runAsync(
    `DELETE FROM mesh_bundles WHERE is_own_outgoing = 0 AND expires_at_ms <= ?`,
    [nowMs]
  );
  return res.changes;
}
