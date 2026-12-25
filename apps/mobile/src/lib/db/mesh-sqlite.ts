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

export interface DetailedMeshDiagnostics extends LocalMeshQueueStats {
  expiredRelayCount: number;
  earliestExpiryMs: number | null;
  quotaBytes: number;
}

export async function getDetailedMeshDiagnostics(
  ownerUserId: string,
  quotaBytes = 50 * 1024 * 1024,
  nowMs = Date.now()
): Promise<DetailedMeshDiagnostics> {
  const db = await getMobileDb();
  const base = await getLocalMeshQueueStats(ownerUserId);
  const extra = await db.getFirstAsync<{
    expired_cnt: number | null;
    min_exp: number | null;
  }>(
    `SELECT
       SUM(CASE WHEN is_own_outgoing = 0 AND expires_at_ms <= ? THEN 1 ELSE 0 END) AS expired_cnt,
       MIN(CASE WHEN expires_at_ms > ? THEN expires_at_ms ELSE NULL END) AS min_exp
     FROM mesh_bundles
     WHERE owner_user_id = ?`,
    [nowMs, nowMs, ownerUserId]
  );
  return {
    ...base,
    expiredRelayCount: extra?.expired_cnt ?? 0,
    earliestExpiryMs: extra?.min_exp ?? null,
    quotaBytes,
  };
}

/**
 * Returns non-expired bundles eligible for forwarding, ordered by priority
 * (`critical` -> `high` -> `normal` -> `low`) and oldest-first within priority.
 */
export async function listRelayableMeshBundles(
  ownerUserId: string,
  limit = 25,
  nowMs = Date.now()
): Promise<LocalMeshBundleRow[]> {
  const db = await getMobileDb();
  const rows = await db.getAllAsync<{
    owner_user_id: string;
    bundle_id: string;
    original_message_id: string;
    conversation_id: string;
    is_own_outgoing: number;
    priority: LocalMeshBundleRow["priority"];
    hop_count: number;
    max_hops: number;
    remaining_copies: number;
    payload_bytes: number;
    bundle_json: string;
    expires_at_ms: number;
    created_at_ms: number;
  }>(
    `SELECT * FROM mesh_bundles
     WHERE owner_user_id = ?
       AND expires_at_ms > ?
       AND hop_count < max_hops
       AND remaining_copies > 0
     ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
              created_at_ms ASC
     LIMIT ?`,
    [ownerUserId, nowMs, limit]
  );
  return rows.map((r) => ({
    ownerUserId: r.owner_user_id,
    bundleId: r.bundle_id,
    originalMessageId: r.original_message_id,
    conversationId: r.conversation_id,
    isOwnOutgoing: r.is_own_outgoing === 1,
    priority: r.priority,
    hopCount: r.hop_count,
    maxHops: r.max_hops,
    remainingCopies: r.remaining_copies,
    payloadBytes: r.payload_bytes,
    bundleJson: r.bundle_json,
    expiresAtMs: r.expires_at_ms,
    createdAtMs: r.created_at_ms,
  }));
}

/**
 * Evicts oldest third-party relay bundles when storage exceeds `maxBytes`.
 * NEVER removes the user's own unsent outgoing bundles.
 */
export async function enforceMeshStorageQuota(
  ownerUserId: string,
  maxBytes = 50 * 1024 * 1024
): Promise<number> {
  const db = await getMobileDb();
  let stats = await getLocalMeshQueueStats(ownerUserId);
  if (stats.totalBytes <= maxBytes) return 0;

  let evicted = 0;
  const candidates = await db.getAllAsync<{ bundle_id: string; payload_bytes: number }>(
    `SELECT bundle_id, payload_bytes FROM mesh_bundles
     WHERE owner_user_id = ? AND is_own_outgoing = 0
     ORDER BY created_at_ms ASC`,
    [ownerUserId]
  );
  let remaining = stats.totalBytes;
  for (const c of candidates) {
    if (remaining <= maxBytes) break;
    await db.runAsync(
      `DELETE FROM mesh_bundles WHERE owner_user_id = ? AND bundle_id = ?`,
      [ownerUserId, c.bundle_id]
    );
    remaining -= c.payload_bytes;
    evicted += 1;
  }
  return evicted;
}
