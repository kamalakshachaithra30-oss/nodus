import type pg from "pg";
import type {
  DataExportJobRecord,
  KeyTransparencyRecord,
  KeyVerificationRecord,
  MfaMethodRecord,
  PasskeyRecord,
  SecurityAlertRecord,
  SecurityEventRecord,
  SecurityOverviewResponse,
} from "@nodus/shared-types";
import { AppError } from "../lib/errors.js";
import type { SecurityStore } from "./security-store.js";

export class PostgresSecurityStore implements SecurityStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async getOverview(userId: string): Promise<SecurityOverviewResponse> {
    const [pk, mfa, rc, dev, alerts] = await Promise.all([
      this.getPool().query(`SELECT COUNT(*)::int AS c FROM public.user_passkeys WHERE user_id = $1 AND revoked_at IS NULL`, [userId]),
      this.getPool().query(`SELECT COUNT(*)::int AS c FROM public.user_mfa_methods WHERE user_id = $1 AND enabled = true`, [userId]),
      this.getPool().query(`SELECT COUNT(*)::int AS c FROM public.user_recovery_codes WHERE user_id = $1 AND used_at IS NULL`, [userId]),
      this.getPool().query(`SELECT COUNT(*)::int AS c FROM public.devices WHERE user_id = $1 AND revoked_at IS NULL`, [userId]),
      this.getPool().query(`SELECT COUNT(*)::int AS c FROM public.security_alerts WHERE user_id = $1 AND acknowledged_at IS NULL`, [userId]),
    ]);

    const passkeyCount = Number(pk.rows[0]?.c ?? 0);
    const mfaEnabled = Number(mfa.rows[0]?.c ?? 0) > 0;
    const unreadAlertsCount = Number(alerts.rows[0]?.c ?? 0);

    return {
      statusLabel: unreadAlertsCount > 0 ? "Needs attention" : passkeyCount > 0 || mfaEnabled ? "Verified" : "Protected",
      passkeyCount,
      mfaEnabled,
      recoveryCodesRemaining: Number(rc.rows[0]?.c ?? 0),
      activeDeviceCount: Number(dev.rows[0]?.c ?? 0),
      unreadAlertsCount,
      encryptionMatrix: [
        { surface: "Cloud REST & Socket.IO", status: "protected", protocol: "TLS 1.3 / WSS", note: "Transport encrypted between clients and backend." },
        { surface: "WebRTC 1:1 Nearby & Calls", status: "protected", protocol: "DTLS-SRTP", note: "Direct peer-to-peer transport encryption." },
        { surface: "Mesh Store-and-Forward Bundles", status: "protected", protocol: "ECDH-P256 + AES-256-GCM", note: "Relays store opaque sealed bundles; cannot decrypt." },
        { surface: "Private Chat Ratchet E2EE", status: "pending", protocol: "Signal Double Ratchet (planned)", note: "Not yet claimed active — transport encryption only today." },
        { surface: "Group & Channel E2EE", status: "pending", protocol: "MLS RFC 9420 (key_epoch tracked)", note: "Epoch metadata active; client TreeKEM pending." },
        { surface: "Group SFU Media E2EE", status: "pending", protocol: "SFrame RFC 9605 (planned)", note: "LiveKit SFU requires client SFrame before claiming E2EE." },
      ],
      standardsNote: "Guided by OWASP ASVS 5.0, MASVS, API Top 10 & NIST SP 800-63B-4 principles. Independent third-party security audit required before claiming certification.",
    };
  }

  async listPasskeys(userId: string): Promise<PasskeyRecord[]> {
    const res = await this.getPool().query(`SELECT * FROM public.user_passkeys WHERE user_id = $1 ORDER BY created_at DESC`, [userId]);
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      label: String(r.label),
      credentialIdPreview: `${String(r.credential_id).slice(0, 8)}…`,
      aaguid: r.aaguid ? String(r.aaguid) : null,
      lastUsedAt: r.last_used_at ? new Date(String(r.last_used_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
    }));
  }

  async revokePasskey(userId: string, passkeyId: string): Promise<boolean> {
    const res = await this.getPool().query(
      `UPDATE public.user_passkeys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [passkeyId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listMfaMethods(userId: string): Promise<MfaMethodRecord[]> {
    const res = await this.getPool().query(`SELECT * FROM public.user_mfa_methods WHERE user_id = $1 ORDER BY created_at DESC`, [userId]);
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      methodType: r.method_type as MfaMethodRecord["methodType"],
      label: String(r.label),
      enabled: Boolean(r.enabled),
      verifiedAt: r.verified_at ? new Date(String(r.verified_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async replaceRecoveryCodes(userId: string, codeHashes: string[]): Promise<void> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM public.user_recovery_codes WHERE user_id = $1`, [userId]);
      for (const h of codeHashes) {
        await client.query(`INSERT INTO public.user_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [userId, h]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
    const res = await this.getPool().query(
      `UPDATE public.user_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL`,
      [userId, codeHash]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listKeyVerifications(userId: string): Promise<KeyVerificationRecord[]> {
    const res = await this.getPool().query(`SELECT * FROM public.key_verification_records WHERE user_id = $1 ORDER BY verified_at DESC`, [userId]);
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      peerUserId: String(r.peer_user_id),
      peerDeviceId: r.peer_device_id ? String(r.peer_device_id) : null,
      fingerprintHex: String(r.fingerprint_hex),
      method: r.method as KeyVerificationRecord["method"],
      status: r.status as KeyVerificationRecord["status"],
      verifiedAt: new Date(String(r.verified_at)).toISOString(),
    }));
  }

  async recordKeyVerification(
    userId: string,
    input: { peerUserId: string; peerDeviceId?: string; fingerprintHex: string; method: "qr_scan" | "safety_number" | "manual" }
  ): Promise<KeyVerificationRecord> {
    const res = await this.getPool().query(
      `INSERT INTO public.key_verification_records (user_id, peer_user_id, peer_device_id, fingerprint_hex, method, status)
       VALUES ($1,$2,$3,$4,$5,'verified')
       ON CONFLICT (user_id, peer_user_id, fingerprint_hex) DO UPDATE SET verified_at = now(), status = 'verified'
       RETURNING *`,
      [userId, input.peerUserId, input.peerDeviceId ?? null, input.fingerprintHex, input.method]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      userId,
      peerUserId: String(r.peer_user_id),
      peerDeviceId: r.peer_device_id ? String(r.peer_device_id) : null,
      fingerprintHex: String(r.fingerprint_hex),
      method: r.method as KeyVerificationRecord["method"],
      status: r.status as KeyVerificationRecord["status"],
      verifiedAt: new Date(String(r.verified_at)).toISOString(),
    };
  }

  async listKeyTransparency(targetUserId: string): Promise<KeyTransparencyRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.key_transparency_records WHERE user_id = $1 ORDER BY seq DESC LIMIT 50`,
      [targetUserId]
    );
    return res.rows.map((r) => ({
      seq: Number(r.seq),
      userId: String(r.user_id),
      deviceId: r.device_id ? String(r.device_id) : null,
      publicKeySha256: String(r.public_key_sha256),
      eventType: r.event_type as KeyTransparencyRecord["eventType"],
      recordedAt: new Date(String(r.recorded_at)).toISOString(),
    }));
  }

  async recordBackupMetadata(
    userId: string,
    input: { version: number; kdfAlgorithm: string; cipherAlgorithm: string; saltBase64: string; sizeBytes: number; sha256Hex: string }
  ): Promise<{ id: string; createdAt: string }> {
    const res = await this.getPool().query(
      `INSERT INTO public.encrypted_backup_metadata (user_id, version, kdf_algorithm, cipher_algorithm, salt_base64, size_bytes, sha256_hex)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [userId, input.version, input.kdfAlgorithm, input.cipherAlgorithm, input.saltBase64, input.sizeBytes, input.sha256Hex]
    );
    return {
      id: String(res.rows[0]!.id),
      createdAt: new Date(String(res.rows[0]!.created_at)).toISOString(),
    };
  }

  async listSecurityEvents(userId: string): Promise<SecurityEventRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.security_events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      eventType: String(r.event_type),
      riskLevel: r.risk_level as SecurityEventRecord["riskLevel"],
      outcome: r.outcome as SecurityEventRecord["outcome"],
      summary: String(r.summary),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async listSecurityAlerts(userId: string): Promise<SecurityAlertRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.security_alerts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      alertType: String(r.alert_type),
      severity: r.severity as SecurityAlertRecord["severity"],
      message: String(r.message),
      acknowledgedAt: r.acknowledged_at ? new Date(String(r.acknowledged_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async acknowledgeAlert(userId: string, alertId: string): Promise<boolean> {
    const res = await this.getPool().query(
      `UPDATE public.security_alerts SET acknowledged_at = now() WHERE id = $1 AND user_id = $2`,
      [alertId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async logEvent(
    userId: string,
    eventType: string,
    riskLevel: "low" | "medium" | "high" | "critical",
    outcome: "success" | "blocked" | "failed",
    summary: string
  ): Promise<void> {
    await this.getPool().query(
      `INSERT INTO public.security_events (user_id, event_type, risk_level, outcome, summary)
       VALUES ($1,$2,$3,$4,$5)`,
      [userId, eventType, riskLevel, outcome, summary]
    );
  }

  async requestDataExport(userId: string): Promise<DataExportJobRecord> {
    const res = await this.getPool().query(
      `INSERT INTO public.data_export_jobs (user_id, status) VALUES ($1, 'pending') RETURNING *`,
      [userId]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      userId,
      status: r.status as DataExportJobRecord["status"],
      requestedAt: new Date(String(r.requested_at)).toISOString(),
      expiresAt: new Date(String(r.expires_at)).toISOString(),
    };
  }

  async listDataExports(userId: string): Promise<DataExportJobRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.data_export_jobs WHERE user_id = $1 ORDER BY requested_at DESC LIMIT 20`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      status: r.status as DataExportJobRecord["status"],
      requestedAt: new Date(String(r.requested_at)).toISOString(),
      expiresAt: new Date(String(r.expires_at)).toISOString(),
    }));
  }

  async scheduleAccountDeletion(userId: string, reason?: string): Promise<{ id: string; scheduledAt: string }> {
    const res = await this.getPool().query(
      `INSERT INTO public.account_deletion_jobs (user_id, reason, status) VALUES ($1, $2, 'scheduled') RETURNING id, scheduled_at`,
      [userId, reason ?? null]
    );
    return {
      id: String(res.rows[0]!.id),
      scheduledAt: new Date(String(res.rows[0]!.scheduled_at)).toISOString(),
    };
  }
}
