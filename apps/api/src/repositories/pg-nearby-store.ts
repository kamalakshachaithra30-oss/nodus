import { randomBytes } from "node:crypto";
import type pg from "pg";
import type {
  PairedDeviceRecord,
  PairingRequestRecord,
  PeerConnectionSessionRecord,
  TrustStatus,
} from "@nodus/shared-types";
import { AppError } from "../lib/errors.js";
import type { NearbyStore } from "./nearby-store.js";

function mapPaired(r: Record<string, unknown>): PairedDeviceRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    localDeviceId: String(r.local_device_id),
    peerUserId: String(r.peer_user_id),
    peerDeviceId: String(r.peer_device_id),
    peerUsername: r.peer_username ? String(r.peer_username) : undefined,
    peerDisplayName: r.peer_display_name ? String(r.peer_display_name) : undefined,
    peerDeviceName: String(r.peer_device_name),
    peerPlatform: r.peer_platform as PairedDeviceRecord["peerPlatform"],
    peerPublicKeySpki: r.peer_public_key_spki ? String(r.peer_public_key_spki) : null,
    safetyFingerprint: String(r.safety_fingerprint),
    trustStatus: r.trust_status as TrustStatus,
    lastConnectedAt: r.last_connected_at
      ? new Date(String(r.last_connected_at)).toISOString()
      : null,
    pairedAt: new Date(String(r.paired_at)).toISOString(),
    revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
  };
}

function mapPairingReq(r: Record<string, unknown>): PairingRequestRecord {
  return {
    id: String(r.id),
    inviterUserId: String(r.inviter_user_id),
    inviterDeviceId: String(r.inviter_device_id),
    inviterDeviceName: String(r.inviter_device_name),
    inviterUsername: r.inviter_username ? String(r.inviter_username) : undefined,
    inviterDisplayName: r.inviter_display_name
      ? String(r.inviter_display_name)
      : undefined,
    inviterPublicKeySpki: r.inviter_public_key_spki
      ? String(r.inviter_public_key_spki)
      : null,
    inviterFingerprint: String(r.inviter_fingerprint),
    inviteeUserId: r.invitee_user_id ? String(r.invitee_user_id) : null,
    inviteeDeviceId: r.invitee_device_id ? String(r.invitee_device_id) : null,
    inviteeDeviceName: r.invitee_device_name ? String(r.invitee_device_name) : null,
    inviteePublicKeySpki: r.invitee_public_key_spki
      ? String(r.invitee_public_key_spki)
      : null,
    inviteeFingerprint: r.invitee_fingerprint ? String(r.invitee_fingerprint) : null,
    nonce: String(r.nonce),
    status: r.status as PairingRequestRecord["status"],
    expiresAt: new Date(String(r.expires_at)).toISOString(),
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

function mapSession(r: Record<string, unknown>): PeerConnectionSessionRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    pairedDeviceId: r.paired_device_id ? String(r.paired_device_id) : null,
    peerDeviceId: String(r.peer_device_id),
    connectionType: "webrtc_p2p",
    candidateType: r.candidate_type ? String(r.candidate_type) : null,
    rttMs: r.rtt_ms !== null && r.rtt_ms !== undefined ? Number(r.rtt_ms) : null,
    bytesSent: Number(r.bytes_sent ?? 0),
    bytesReceived: Number(r.bytes_received ?? 0),
    disconnectReason: r.disconnect_reason ? String(r.disconnect_reason) : null,
    startedAt: new Date(String(r.started_at)).toISOString(),
    endedAt: r.ended_at ? new Date(String(r.ended_at)).toISOString() : null,
  };
}

export class PostgresNearbyStore implements NearbyStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async listPairedDevices(userId: string): Promise<PairedDeviceRecord[]> {
    const res = await this.getPool().query(
      `
      SELECT pd.*, p.username AS peer_username, p.display_name AS peer_display_name
      FROM public.paired_devices pd
      JOIN public.profiles p ON p.id = pd.peer_user_id
      WHERE pd.user_id = $1 AND pd.trust_status <> 'revoked'
      ORDER BY pd.paired_at DESC
      `,
      [userId]
    );
    return res.rows.map(mapPaired);
  }

  async updatePairedDevice(
    userId: string,
    id: string,
    patch: { peerDeviceName?: string; trustStatus?: "trusted" | "blocked" }
  ): Promise<PairedDeviceRecord> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;
    if (patch.peerDeviceName !== undefined) {
      sets.push(`peer_device_name = $${idx++}`);
      values.push(patch.peerDeviceName);
    }
    if (patch.trustStatus !== undefined) {
      sets.push(`trust_status = $${idx++}`);
      values.push(patch.trustStatus);
    }
    values.push(id, userId);

    const res = await this.getPool().query(
      `
      UPDATE public.paired_devices
      SET ${sets.join(", ")}
      WHERE id = $${idx} AND user_id = $${idx + 1} AND trust_status <> 'revoked'
      RETURNING *
      `,
      values
    );
    if (!res.rows[0]) {
      throw new AppError(404, "NOT_FOUND", "Paired device not found.");
    }
    return mapPaired(res.rows[0]);
  }

  async revokePairedDevice(
    userId: string,
    id: string
  ): Promise<{ peerUserId: string; peerDeviceId: string } | null> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `
        UPDATE public.paired_devices
        SET trust_status = 'revoked', revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND trust_status <> 'revoked'
        RETURNING peer_user_id, peer_device_id, local_device_id
        `,
        [id, userId]
      );
      const row = res.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return null;
      }
      // Reciprocally revoke the peer's trust entry so revoked devices cannot reconnect
      await client.query(
        `
        UPDATE public.paired_devices
        SET trust_status = 'revoked', revoked_at = now()
        WHERE user_id = $1 AND peer_user_id = $2 AND peer_device_id = $3
        `,
        [row.peer_user_id, userId, row.local_device_id]
      );
      await client.query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id) VALUES ($1, 'nearby.device_revoked', 'paired_device', $2)`,
        [userId, id]
      );
      await client.query("COMMIT");
      return {
        peerUserId: String(row.peer_user_id),
        peerDeviceId: String(row.peer_device_id),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async isTrustedPeerPair(userA: string, userB: string): Promise<boolean> {
    const res = await this.getPool().query(
      `
      SELECT 1 FROM public.paired_devices
      WHERE user_id = $1 AND peer_user_id = $2 AND trust_status = 'trusted'
      LIMIT 1
      `,
      [userA, userB]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listPairingRequests(userId: string): Promise<PairingRequestRecord[]> {
    const res = await this.getPool().query(
      `
      SELECT pr.*, p.username AS inviter_username, p.display_name AS inviter_display_name
      FROM public.peer_pairing_requests pr
      JOIN public.profiles p ON p.id = pr.inviter_user_id
      WHERE (pr.inviter_user_id = $1 OR pr.invitee_user_id = $1)
        AND pr.expires_at > now() - interval '1 hour'
      ORDER BY pr.created_at DESC
      LIMIT 25
      `,
      [userId]
    );
    return res.rows.map(mapPairingReq);
  }

  async createPairingRequest(params: {
    inviterUserId: string;
    inviterDeviceId: string;
    inviterDeviceName: string;
    inviterPublicKeySpki?: string;
    inviterFingerprint: string;
    ttlSeconds: number;
  }): Promise<PairingRequestRecord> {
    const nonce = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000).toISOString();

    const res = await this.getPool().query(
      `
      INSERT INTO public.peer_pairing_requests (
        inviter_user_id, inviter_device_id, inviter_device_name,
        inviter_public_key_spki, inviter_fingerprint, nonce, expires_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
      `,
      [
        params.inviterUserId,
        params.inviterDeviceId,
        params.inviterDeviceName,
        params.inviterPublicKeySpki ?? null,
        params.inviterFingerprint,
        nonce,
        expiresAt,
      ]
    );
    return mapPairingReq(res.rows[0]!);
  }

  async respondPairingRequest(params: {
    requestId: string;
    inviteeUserId: string;
    inviteeDeviceId: string;
    inviteeDeviceName: string;
    inviteePlatform: "web" | "pwa" | "android" | "ios" | "desktop";
    inviteePublicKeySpki?: string;
    inviteeFingerprint: string;
    nonce: string;
    action: "approve" | "reject";
  }) {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const reqRes = await client.query(
        "SELECT * FROM public.peer_pairing_requests WHERE id = $1 FOR UPDATE",
        [params.requestId]
      );
      const row = reqRes.rows[0];
      if (!row) {
        throw new AppError(404, "NOT_FOUND", "Pairing invitation not found.");
      }
      if (String(row.nonce) !== params.nonce) {
        throw new AppError(403, "FORBIDDEN", "Invalid pairing nonce.");
      }
      if (row.status !== "pending") {
        throw new AppError(409, "CONFLICT", "This pairing invitation has already been used.");
      }
      if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
        await client.query(
          "UPDATE public.peer_pairing_requests SET status = 'expired' WHERE id = $1",
          [params.requestId]
        );
        await client.query("COMMIT");
        throw new AppError(409, "CONFLICT", "This pairing invitation has expired.");
      }

      if (params.action === "reject") {
        const rej = await client.query(
          `UPDATE public.peer_pairing_requests
           SET status = 'rejected', invitee_user_id = $2, invitee_device_id = $3
           WHERE id = $1 RETURNING *`,
          [params.requestId, params.inviteeUserId, params.inviteeDeviceId]
        );
        await client.query("COMMIT");
        return { request: mapPairingReq(rej.rows[0]!) };
      }

      // Check block rules before pairing
      const blockRes = await client.query(
        `SELECT 1 FROM public.user_blocks
         WHERE (blocker_id = $1 AND blocked_id = $2)
            OR (blocker_id = $2 AND blocked_id = $1)
         LIMIT 1`,
        [row.inviter_user_id, params.inviteeUserId]
      );
      if ((blockRes.rowCount ?? 0) > 0) {
        throw new AppError(403, "FORBIDDEN", "Cannot pair with a blocked user.");
      }

      const upd = await client.query(
        `
        UPDATE public.peer_pairing_requests
        SET status = 'approved',
            invitee_user_id = $2,
            invitee_device_id = $3,
            invitee_device_name = $4,
            invitee_public_key_spki = $5,
            invitee_fingerprint = $6
        WHERE id = $1
        RETURNING *
        `,
        [
          params.requestId,
          params.inviteeUserId,
          params.inviteeDeviceId,
          params.inviteeDeviceName,
          params.inviteePublicKeySpki ?? null,
          params.inviteeFingerprint,
        ]
      );

      // Create symmetric trusted peer records for both accounts/devices
      const inviterPair = await client.query(
        `
        INSERT INTO public.paired_devices (
          user_id, local_device_id, peer_user_id, peer_device_id,
          peer_device_name, peer_platform, peer_public_key_spki, safety_fingerprint, trust_status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'trusted')
        ON CONFLICT (user_id, local_device_id, peer_user_id, peer_device_id)
        DO UPDATE SET trust_status = 'trusted', revoked_at = NULL, peer_device_name = EXCLUDED.peer_device_name,
          peer_public_key_spki = EXCLUDED.peer_public_key_spki, safety_fingerprint = EXCLUDED.safety_fingerprint
        RETURNING *
        `,
        [
          row.inviter_user_id,
          row.inviter_device_id,
          params.inviteeUserId,
          params.inviteeDeviceId,
          params.inviteeDeviceName,
          params.inviteePlatform,
          params.inviteePublicKeySpki ?? null,
          params.inviteeFingerprint,
        ]
      );

      const inviteePair = await client.query(
        `
        INSERT INTO public.paired_devices (
          user_id, local_device_id, peer_user_id, peer_device_id,
          peer_device_name, peer_platform, peer_public_key_spki, safety_fingerprint, trust_status
        )
        VALUES ($1, $2, $3, $4, $5, 'web', $6, $7, 'trusted')
        ON CONFLICT (user_id, local_device_id, peer_user_id, peer_device_id)
        DO UPDATE SET trust_status = 'trusted', revoked_at = NULL, peer_device_name = EXCLUDED.peer_device_name,
          peer_public_key_spki = EXCLUDED.peer_public_key_spki, safety_fingerprint = EXCLUDED.safety_fingerprint
        RETURNING *
        `,
        [
          params.inviteeUserId,
          params.inviteeDeviceId,
          row.inviter_user_id,
          row.inviter_device_id,
          row.inviter_device_name,
          row.inviter_public_key_spki ?? null,
          row.inviter_fingerprint,
        ]
      );

      await client.query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id)
         VALUES ($1, 'nearby.paired', 'pairing_request', $2)`,
        [params.inviteeUserId, params.requestId]
      );

      await client.query("COMMIT");
      return {
        request: mapPairingReq(upd.rows[0]!),
        pairedForInviter: mapPaired(inviterPair.rows[0]!),
        pairedForInvitee: mapPaired(inviteePair.rows[0]!),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async hasActivePairingBetween(
    userA: string,
    userB: string,
    pairingId?: string
  ): Promise<boolean> {
    if (!pairingId) return false;
    const res = await this.getPool().query(
      `
      SELECT 1 FROM public.peer_pairing_requests
      WHERE id = $1
        AND status IN ('pending', 'approved')
        AND expires_at > now()
        AND (
          (inviter_user_id = $2 AND (invitee_user_id = $3 OR invitee_user_id IS NULL))
          OR (inviter_user_id = $3 AND (invitee_user_id = $2 OR invitee_user_id IS NULL))
        )
      LIMIT 1
      `,
      [pairingId, userA, userB]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listSessions(userId: string): Promise<PeerConnectionSessionRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.peer_connection_sessions WHERE user_id = $1 ORDER BY started_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map(mapSession);
  }

  async logSession(
    userId: string,
    input: {
      pairedDeviceId?: string | null;
      peerDeviceId: string;
      candidateType?: string | null;
      rttMs?: number | null;
      bytesSent: number;
      bytesReceived: number;
      disconnectReason?: string | null;
      endedAt?: string | null;
    }
  ): Promise<PeerConnectionSessionRecord> {
    const res = await this.getPool().query(
      `
      INSERT INTO public.peer_connection_sessions (
        user_id, paired_device_id, peer_device_id, candidate_type, rtt_ms,
        bytes_sent, bytes_received, disconnect_reason, ended_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
      `,
      [
        userId,
        input.pairedDeviceId ?? null,
        input.peerDeviceId,
        input.candidateType ?? null,
        input.rttMs ?? null,
        input.bytesSent,
        input.bytesReceived,
        input.disconnectReason ?? null,
        input.endedAt ?? null,
      ]
    );
    if (input.pairedDeviceId) {
      await this.getPool().query(
        "UPDATE public.paired_devices SET last_connected_at = now() WHERE id = $1 AND user_id = $2",
        [input.pairedDeviceId, userId]
      );
    }
    return mapSession(res.rows[0]!);
  }

  async recordDirectReceipt(params: {
    messageId: string;
    conversationId: string;
    senderUserId: string;
    peerDeviceId: string;
    state: "accepted_nearby" | "delivered" | "read";
    recordedAt?: string;
  }): Promise<void> {
    await this.getPool().query(
      `
      INSERT INTO public.direct_delivery_receipts (
        message_id, conversation_id, sender_user_id, peer_device_id, state, recorded_at
      )
      VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))
      ON CONFLICT (message_id, peer_device_id, state) DO NOTHING
      `,
      [
        params.messageId,
        params.conversationId,
        params.senderUserId,
        params.peerDeviceId,
        params.state,
        params.recordedAt ?? null,
      ]
    );
  }
}
