import type pg from "pg";
import { AppError } from "../lib/errors.js";
import type {
  MeshAckRecord,
  MeshBundleRecord,
  MeshDiagnosticsRecord,
  MeshForwardingEventRecord,
  MeshRelayPreferencesRecord,
  MeshStore,
} from "./mesh-store.js";

function mapPrefs(userId: string, row?: Record<string, unknown>): MeshRelayPreferencesRecord {
  return {
    userId,
    enabled: Boolean(row?.enabled ?? false), // Strictly opt-in!
    relayOnlyWhenCharging: Boolean(row?.relay_only_when_charging ?? false),
    relayOnlyOnWifi: Boolean(row?.relay_only_on_wifi ?? true),
    allowTextBundles: Boolean(row?.allow_text_bundles ?? true),
    allowAttachmentBundles: Boolean(row?.allow_attachment_bundles ?? false),
    maxStorageMb: Number(row?.max_storage_mb ?? 50),
    maxDailyBandwidthMb: Number(row?.max_daily_bandwidth_mb ?? 100),
    maxStoredBundles: Number(row?.max_stored_bundles ?? 500),
    maxSimultaneousPeers: Number(row?.max_simultaneous_peers ?? 6),
    maxTtlHours: Number(row?.max_ttl_hours ?? 24),
    maxHops: Number(row?.max_hops ?? 5),
    routingStrategy: (row?.routing_strategy as MeshRelayPreferencesRecord["routingStrategy"]) ?? "adaptive",
    updatedAt: row?.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export class PostgresMeshStore implements MeshStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async getPreferences(userId: string): Promise<MeshRelayPreferencesRecord> {
    const res = await this.getPool().query(
      `SELECT * FROM public.mesh_relay_preferences WHERE user_id = $1`,
      [userId]
    );
    return mapPrefs(userId, res.rows[0]);
  }

  async updatePreferences(
    userId: string,
    patch: Partial<Omit<MeshRelayPreferencesRecord, "userId" | "updatedAt">>
  ): Promise<MeshRelayPreferencesRecord> {
    const current = await this.getPreferences(userId);
    const merged = { ...current, ...patch };
    const res = await this.getPool().query(
      `INSERT INTO public.mesh_relay_preferences (
         user_id, enabled, relay_only_when_charging, relay_only_on_wifi,
         allow_text_bundles, allow_attachment_bundles, max_storage_mb,
         max_daily_bandwidth_mb, max_stored_bundles, max_simultaneous_peers,
         max_ttl_hours, max_hops, routing_strategy, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
       ON CONFLICT (user_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         relay_only_when_charging = EXCLUDED.relay_only_when_charging,
         relay_only_on_wifi = EXCLUDED.relay_only_on_wifi,
         allow_text_bundles = EXCLUDED.allow_text_bundles,
         allow_attachment_bundles = EXCLUDED.allow_attachment_bundles,
         max_storage_mb = EXCLUDED.max_storage_mb,
         max_daily_bandwidth_mb = EXCLUDED.max_daily_bandwidth_mb,
         max_stored_bundles = EXCLUDED.max_stored_bundles,
         max_simultaneous_peers = EXCLUDED.max_simultaneous_peers,
         max_ttl_hours = EXCLUDED.max_ttl_hours,
         max_hops = EXCLUDED.max_hops,
         routing_strategy = EXCLUDED.routing_strategy,
         updated_at = now()
       RETURNING *`,
      [
        userId,
        merged.enabled,
        merged.relayOnlyWhenCharging,
        merged.relayOnlyOnWifi,
        merged.allowTextBundles,
        merged.allowAttachmentBundles,
        merged.maxStorageMb,
        merged.maxDailyBandwidthMb,
        merged.maxStoredBundles,
        merged.maxSimultaneousPeers,
        merged.maxTtlHours,
        merged.maxHops,
        merged.routingStrategy,
      ]
    );
    return mapPrefs(userId, res.rows[0]);
  }

  async submitBundle(
    userId: string,
    bundle: Omit<MeshBundleRecord, "createdAt">
  ): Promise<{ duplicate: boolean }> {
    const res = await this.getPool().query(
      `INSERT INTO public.mesh_bundles (
         bundle_id, original_message_id, conversation_id, submitted_by_user_id,
         sender_tag, sender_device_id, recipient_tag, recipient_device_id,
         protocol_version, priority, kind, hop_count, max_hops, remaining_copies,
         payload_bytes, encrypted_payload, integrity_sha256, expires_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)
       ON CONFLICT (original_message_id, recipient_tag) DO NOTHING
       RETURNING bundle_id`,
      [
        bundle.bundleId,
        bundle.originalMessageId,
        bundle.conversationId,
        userId,
        bundle.senderTag,
        bundle.senderDeviceId,
        bundle.recipientTag,
        bundle.recipientDeviceId,
        bundle.protocolVersion,
        bundle.priority,
        bundle.kind,
        bundle.hopCount,
        bundle.maxHops,
        bundle.remainingCopies,
        bundle.payloadBytes,
        JSON.stringify(bundle.encryptedPayload),
        bundle.integritySha256,
        bundle.expiresAt,
      ]
    );
    if ((res.rowCount ?? 0) === 0) return { duplicate: true };

    await this.getPool().query(
      `INSERT INTO public.mesh_forwarding_events (
         bundle_id, original_message_id, actor_user_id, event_type,
         from_device_tag, to_device_tag, hop_index, transport, reason
       ) VALUES ($1, $2, $3, 'server_synced', $4, NULL, $5, 'cloud_bridge', 'opaque_bundle_bridge')`,
      [bundle.bundleId, bundle.originalMessageId, userId, bundle.senderTag, bundle.hopCount]
    );
    return { duplicate: false };
  }

  async listInboxBundles(recipientTag: string, limit = 50): Promise<MeshBundleRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.mesh_bundles
       WHERE recipient_tag = $1 AND expires_at > now()
       ORDER BY created_at ASC
       LIMIT $2`,
      [recipientTag, Math.min(Math.max(1, limit), 100)]
    );
    return res.rows.map((r) => ({
      bundleId: String(r.bundle_id),
      originalMessageId: String(r.original_message_id),
      conversationId: String(r.conversation_id),
      senderTag: String(r.sender_tag),
      senderDeviceId: String(r.sender_device_id),
      recipientTag: String(r.recipient_tag),
      recipientDeviceId: r.recipient_device_id ? String(r.recipient_device_id) : null,
      protocolVersion: Number(r.protocol_version),
      priority: r.priority as MeshBundleRecord["priority"],
      kind: r.kind as MeshBundleRecord["kind"],
      hopCount: Number(r.hop_count),
      maxHops: Number(r.max_hops),
      remainingCopies: Number(r.remaining_copies),
      payloadBytes: Number(r.payload_bytes),
      encryptedPayload: (r.encrypted_payload ?? {}) as Record<string, unknown>,
      integritySha256: String(r.integrity_sha256),
      expiresAt: new Date(String(r.expires_at)).toISOString(),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async recordAck(userId: string, ack: MeshAckRecord): Promise<{ duplicate: boolean }> {
    const res = await this.getPool().query(
      `INSERT INTO public.mesh_delivery_acknowledgements (
         ack_id, bundle_id, original_message_id, conversation_id,
         ack_type, from_device_tag, recipient_tag, recorded_at, expires_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (ack_id) DO NOTHING
       RETURNING ack_id`,
      [
        ack.ackId,
        ack.bundleId,
        ack.originalMessageId,
        ack.conversationId,
        ack.ackType,
        ack.fromDeviceTag,
        ack.recipientTag,
        ack.recordedAt,
        ack.expiresAt,
      ]
    );
    if ((res.rowCount ?? 0) === 0) return { duplicate: true };

    if (ack.ackType === "RECIPIENT_PERSISTED") {
      await this.getPool().query(
        `INSERT INTO public.mesh_forwarding_events (
           bundle_id, original_message_id, actor_user_id, event_type,
           from_device_tag, to_device_tag, hop_index, transport, reason
         ) VALUES ($1,$2,$3,'delivered',$4,$5,0,'cloud_bridge','recipient_persisted_ack')`,
        [ack.bundleId, ack.originalMessageId, userId, ack.fromDeviceTag, ack.recipientTag]
      );
    }
    return { duplicate: false };
  }

  async getRouteHistory(
    _userId: string,
    originalMessageId: string
  ): Promise<{ events: MeshForwardingEventRecord[]; acknowledgements: MeshAckRecord[] }> {
    const [evRes, ackRes] = await Promise.all([
      this.getPool().query(
        `SELECT * FROM public.mesh_forwarding_events WHERE original_message_id = $1 ORDER BY recorded_at ASC LIMIT 100`,
        [originalMessageId]
      ),
      this.getPool().query(
        `SELECT * FROM public.mesh_delivery_acknowledgements WHERE original_message_id = $1 ORDER BY recorded_at ASC LIMIT 100`,
        [originalMessageId]
      ),
    ]);
    return {
      events: evRes.rows.map((r) => ({
        id: String(r.id),
        bundleId: String(r.bundle_id),
        originalMessageId: String(r.original_message_id),
        eventType: String(r.event_type),
        fromDeviceTag: r.from_device_tag ? String(r.from_device_tag) : null,
        toDeviceTag: r.to_device_tag ? String(r.to_device_tag) : null,
        hopIndex: Number(r.hop_index),
        transport: String(r.transport),
        reason: r.reason ? String(r.reason) : null,
        recordedAt: new Date(String(r.recorded_at)).toISOString(),
      })),
      acknowledgements: ackRes.rows.map((r) => ({
        ackId: String(r.ack_id),
        bundleId: String(r.bundle_id),
        originalMessageId: String(r.original_message_id),
        conversationId: String(r.conversation_id),
        ackType: String(r.ack_type),
        fromDeviceTag: String(r.from_device_tag),
        recipientTag: String(r.recipient_tag),
        recordedAt: new Date(String(r.recorded_at)).toISOString(),
        expiresAt: new Date(String(r.expires_at)).toISOString(),
      })),
    };
  }

  async getDiagnostics(userId: string): Promise<MeshDiagnosticsRecord> {
    const [bundleStats, fwdStats, ackStats] = await Promise.all([
      this.getPool().query(
        `SELECT COUNT(*)::int AS c, COALESCE(SUM(payload_bytes),0)::bigint AS bytes
         FROM public.mesh_bundles WHERE submitted_by_user_id = $1 AND expires_at > now()`,
        [userId]
      ),
      this.getPool().query(
        `SELECT COUNT(*)::int AS c, MAX(recorded_at) AS last_at
         FROM public.mesh_forwarding_events WHERE actor_user_id = $1`,
        [userId]
      ),
      this.getPool().query(
        `SELECT COUNT(*)::int AS c FROM public.mesh_delivery_acknowledgements
         WHERE ack_type = 'RECIPIENT_PERSISTED'`
      ),
    ]);
    return {
      activeRelayBundles: Number(bundleStats.rows[0]?.c ?? 0),
      totalForwardedEvents: Number(fwdStats.rows[0]?.c ?? 0),
      totalDeliveredAcks: Number(ackStats.rows[0]?.c ?? 0),
      totalRelayBytes: Number(bundleStats.rows[0]?.bytes ?? 0),
      lastForwardAt: fwdStats.rows[0]?.last_at
        ? new Date(String(fwdStats.rows[0].last_at)).toISOString()
        : null,
    };
  }
}
