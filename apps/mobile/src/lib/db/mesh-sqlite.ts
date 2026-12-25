import { getMobileDb } from "./sqlite";

// =============================================================================
// Mobile SQLite Extension for Phase 6 Store-and-Forward Mesh Bundles
// Stores ONLY opaque encrypted bundles + metadata (never plaintext!).
// Schema is owned by `sqlite.ts` migration v3 and strictly scoped by `owner_user_id`.
// =============================================================================

export interface LocalMeshBundleRow {
  ownerUserId: string;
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

export interface LocalMeshQueueStats {
  totalBundles: number;
  ownOutgoingBundles: number;
  relayBundles: number;
  totalBytes: number;
  totalAcks: number;
}

export async function saveLocalMeshBundle(row: LocalMeshBundleRow): Promise<void> {
  const db = await getMobileDb();
  await db.runAsync(
    `INSERT OR IGNORE INTO mesh_bundles (
       owner_user_id, bundle_id, original_message_id, conversation_id, is_own_outgoing,
       priority, hop_count, max_hops, remaining_copies, payload_bytes,
       bundle_json, expires_at_ms, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.ownerUserId,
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

export async function getLocalMeshQueueStats(ownerUserId: string): Promise<LocalMeshQueueStats> {
  const db = await getMobileDb();
  const [bundles, acks] = await Promise.all([
    db.getFirstAsync<{
      total: number;
      own_cnt: number | null;
      relay_cnt: number | null;
      total_bytes: number | null;
    }>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN is_own_outgoing = 1 THEN 1 ELSE 0 END) AS own_cnt,
         SUM(CASE WHEN is_own_outgoing = 0 THEN 1 ELSE 0 END) AS relay_cnt,
         COALESCE(SUM(payload_bytes), 0) AS total_bytes
       FROM mesh_bundles
       WHERE owner_user_id = ?`,
      [ownerUserId]
    ),
    db.getFirstAsync<{ total: number }>(
      `SELECT COUNT(*) AS total FROM mesh_acks WHERE owner_user_id = ?`,
      [ownerUserId]
    ),
  ]);
  return {
    totalBundles: bundles?.total ?? 0,
    ownOutgoingBundles: bundles?.own_cnt ?? 0,
    relayBundles: bundles?.relay_cnt ?? 0,
    totalBytes: bundles?.total_bytes ?? 0,
    totalAcks: acks?.total ?? 0,
  };
}

export async function pruneExpiredMeshBundles(
  ownerUserId: string,
  nowMs = Date.now()
): Promise<number> {
  const db = await getMobileDb();
  // NEVER delete user's own unsent outgoing messages here — only expired third-party relay copies!
  const res = await db.runAsync(
    `DELETE FROM mesh_bundles
     WHERE owner_user_id = ? AND is_own_outgoing = 0 AND expires_at_ms <= ?`,
    [ownerUserId, nowMs]
  );
  return res.changes;
}
