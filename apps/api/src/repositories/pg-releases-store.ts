import type pg from "pg";
import type {
  ApkValidationReport,
  AppReleaseChannel,
  AppReleaseChannelPointer,
  AppReleasePlatform,
  AppReleaseRecord,
  AppReleaseStatus,
} from "@nodus/shared-types";
import { AppError, isPgUniqueViolation } from "../lib/errors.js";
import type { ReleasesStore } from "./releases-store.js";

function mapRelease(r: Record<string, unknown>): AppReleaseRecord {
  return {
    id: String(r.id),
    platform: r.platform as AppReleasePlatform,
    channel: r.channel as AppReleaseChannel,
    versionName: String(r.version_name),
    versionCode: Number(r.version_code),
    packageId: String(r.package_id),
    title: String(r.title),
    releaseNotes: String(r.release_notes ?? ""),
    storageBucket: String(r.storage_bucket),
    storagePath: String(r.storage_path),
    apkFilename: String(r.apk_filename),
    fileSizeBytes: Number(r.file_size_bytes),
    sha256Hex: r.sha256_hex ? String(r.sha256_hex) : null,
    signingCertSha256: r.signing_cert_sha256 ? String(r.signing_cert_sha256) : null,
    minSupportedVersionCode: Number(r.min_supported_version_code ?? 1),
    isMandatory: Boolean(r.is_mandatory),
    status: r.status as AppReleaseStatus,
    validationResult: (r.validation_result as ApkValidationReport | null) ?? null,
    downloadCount: Number(r.download_count ?? 0),
    isActiveForChannel: Boolean(r.is_active_for_channel),
    createdBy: String(r.created_by),
    publishedBy: r.published_by ? String(r.published_by) : null,
    publishedAt: r.published_at ? new Date(String(r.published_at)).toISOString() : null,
    scheduledPublishAt: r.scheduled_publish_at
      ? new Date(String(r.scheduled_publish_at)).toISOString()
      : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

export class PostgresReleasesStore implements ReleasesStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async listReleases(
    platform?: AppReleasePlatform,
    channel?: AppReleaseChannel
  ): Promise<AppReleaseRecord[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (platform) {
      params.push(platform);
      where.push(`ar.platform = $${params.length}`);
    }
    if (channel) {
      params.push(channel);
      where.push(`ar.channel = $${params.length}`);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const res = await this.getPool().query(
      `SELECT ar.*, (arc.active_release_id = ar.id) AS is_active_for_channel
       FROM public.app_releases ar
       LEFT JOIN public.app_release_channels arc
         ON arc.platform = ar.platform AND arc.channel = ar.channel
       ${clause}
       ORDER BY ar.created_at DESC, ar.version_code DESC`,
      params
    );
    return res.rows.map(mapRelease);
  }

  async listChannelPointers(
    platform: AppReleasePlatform = "android"
  ): Promise<AppReleaseChannelPointer[]> {
    const res = await this.getPool().query(
      `SELECT arc.platform, arc.channel, arc.active_release_id, arc.previous_release_id, arc.updated_at,
              ar.id AS r_id, ar.version_name, ar.version_code, ar.package_id, ar.title,
              ar.release_notes, ar.storage_bucket, ar.storage_path, ar.apk_filename,
              ar.file_size_bytes, ar.sha256_hex, ar.signing_cert_sha256,
              ar.min_supported_version_code, ar.is_mandatory, ar.status, ar.validation_result,
              ar.download_count, ar.created_by, ar.published_by, ar.published_at,
              ar.scheduled_publish_at, ar.created_at, ar.updated_at AS r_updated_at
       FROM public.app_release_channels arc
       LEFT JOIN public.app_releases ar ON ar.id = arc.active_release_id
       WHERE arc.platform = $1
       ORDER BY arc.channel ASC`,
      [platform]
    );
    return res.rows.map((row) => ({
      platform: row.platform as AppReleasePlatform,
      channel: row.channel as AppReleaseChannel,
      activeReleaseId: row.active_release_id ? String(row.active_release_id) : null,
      previousReleaseId: row.previous_release_id ? String(row.previous_release_id) : null,
      updatedAt: new Date(String(row.updated_at)).toISOString(),
      activeRelease: row.r_id
        ? mapRelease({
            ...row,
            id: row.r_id,
            updated_at: row.r_updated_at,
            is_active_for_channel: true,
          })
        : null,
    }));
  }

  async getReleaseById(id: string): Promise<AppReleaseRecord | null> {
    const res = await this.getPool().query(
      `SELECT ar.*, (arc.active_release_id = ar.id) AS is_active_for_channel
       FROM public.app_releases ar
       LEFT JOIN public.app_release_channels arc
         ON arc.platform = ar.platform AND arc.channel = ar.channel
       WHERE ar.id = $1`,
      [id]
    );
    return res.rows[0] ? mapRelease(res.rows[0]) : null;
  }

  async getActiveReleaseForChannel(
    platform: AppReleasePlatform,
    channel: AppReleaseChannel
  ): Promise<AppReleaseRecord | null> {
    const res = await this.getPool().query(
      `SELECT ar.*, true AS is_active_for_channel
       FROM public.app_release_channels arc
       JOIN public.app_releases ar ON ar.id = arc.active_release_id
       WHERE arc.platform = $1 AND arc.channel = $2 AND ar.status IN ('published', 'rolled_back')`,
      [platform, channel]
    );
    return res.rows[0] ? mapRelease(res.rows[0]) : null;
  }

  async getLatestTrustedCertSha256(platform: AppReleasePlatform): Promise<string | null> {
    const res = await this.getPool().query(
      `SELECT signing_cert_sha256
       FROM public.app_releases
       WHERE platform = $1 AND status = 'published' AND signing_cert_sha256 IS NOT NULL
       ORDER BY published_at DESC NULLS LAST, version_code DESC
       LIMIT 1`,
      [platform]
    );
    return res.rows[0]?.signing_cert_sha256 ? String(res.rows[0].signing_cert_sha256) : null;
  }

  async getHighestPublishedVersionCode(
    platform: AppReleasePlatform,
    channel: AppReleaseChannel
  ): Promise<number | null> {
    const res = await this.getPool().query(
      `SELECT MAX(version_code) AS max_vc
       FROM public.app_releases
       WHERE platform = $1 AND channel = $2 AND status IN ('published', 'rolled_back')`,
      [platform, channel]
    );
    const val = res.rows[0]?.max_vc;
    return val !== null && val !== undefined ? Number(val) : null;
  }

  async createUploadingRelease(params: {
    platform: AppReleasePlatform;
    channel: AppReleaseChannel;
    versionName: string;
    versionCode: number;
    packageId: string;
    title: string;
    releaseNotes: string;
    storageBucket: string;
    storagePath: string;
    apkFilename: string;
    fileSizeBytes: number;
    minSupportedVersionCode: number;
    isMandatory: boolean;
    scheduledPublishAt?: string | null;
    createdBy: string;
  }): Promise<AppReleaseRecord> {
    try {
      const res = await this.getPool().query(
        `INSERT INTO public.app_releases (
           platform, channel, version_name, version_code, package_id, title, release_notes,
           storage_bucket, storage_path, apk_filename, file_size_bytes,
           min_supported_version_code, is_mandatory, scheduled_publish_at, status, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'uploading',$15)
         RETURNING *, false AS is_active_for_channel`,
        [
          params.platform,
          params.channel,
          params.versionName,
          params.versionCode,
          params.packageId,
          params.title,
          params.releaseNotes,
          params.storageBucket,
          params.storagePath,
          params.apkFilename,
          params.fileSizeBytes,
          params.minSupportedVersionCode,
          params.isMandatory,
          params.scheduledPublishAt ?? null,
          params.createdBy,
        ]
      );
      return mapRelease(res.rows[0]!);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(
          409,
          "CONFLICT",
          `A release for ${params.platform}/${params.channel} with versionCode ${params.versionCode} or storage path already exists.`
        );
      }
      throw err;
    }
  }

  async recordValidationResult(params: {
    releaseId: string;
    report: ApkValidationReport;
    nextStatus: AppReleaseStatus;
  }): Promise<AppReleaseRecord> {
    const res = await this.getPool().query(
      `UPDATE public.app_releases
       SET file_size_bytes = $2,
           sha256_hex = $3,
           signing_cert_sha256 = $4,
           package_id = COALESCE($5, package_id),
           validation_result = $6::jsonb,
           status = $7
       WHERE id = $1
       RETURNING *, false AS is_active_for_channel`,
      [
        params.releaseId,
        params.report.fileSizeBytes,
        params.report.sha256Hex,
        params.report.signingCertSha256,
        params.report.parsedPackageId,
        JSON.stringify(params.report),
        params.nextStatus,
      ]
    );
    if (!res.rows[0]) throw new AppError(404, "NOT_FOUND", "Release not found.");
    return mapRelease(res.rows[0]);
  }

  async updateReleaseMetadata(
    releaseId: string,
    patch: {
      title?: string;
      releaseNotes?: string;
      minSupportedVersionCode?: number;
      isMandatory?: boolean;
      scheduledPublishAt?: string | null;
    }
  ): Promise<AppReleaseRecord> {
    const cur = await this.getReleaseById(releaseId);
    if (!cur) throw new AppError(404, "NOT_FOUND", "Release not found.");
    const res = await this.getPool().query(
      `UPDATE public.app_releases
       SET title = COALESCE($2, title),
           release_notes = COALESCE($3, release_notes),
           min_supported_version_code = COALESCE($4, min_supported_version_code),
           is_mandatory = COALESCE($5, is_mandatory),
           scheduled_publish_at = CASE WHEN $6::boolean THEN $7::timestamptz ELSE scheduled_publish_at END
       WHERE id = $1
       RETURNING *`,
      [
        releaseId,
        patch.title ?? null,
        patch.releaseNotes ?? null,
        patch.minSupportedVersionCode ?? null,
        patch.isMandatory ?? null,
        patch.scheduledPublishAt !== undefined,
        patch.scheduledPublishAt ?? null,
      ]
    );
    return (await this.getReleaseById(String(res.rows[0]!.id)))!;
  }

  async setReleaseStatus(releaseId: string, status: AppReleaseStatus): Promise<AppReleaseRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query(`SELECT * FROM public.app_releases WHERE id = $1 FOR UPDATE`, [
        releaseId,
      ]);
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, "NOT_FOUND", "Release not found.");

      await client.query(`UPDATE public.app_releases SET status = $2 WHERE id = $1`, [
        releaseId,
        status,
      ]);

      if (status === "disabled") {
        await client.query(
          `UPDATE public.app_release_channels
           SET active_release_id = CASE WHEN active_release_id = $1 THEN NULL ELSE active_release_id END,
               updated_at = now()
           WHERE platform = $2 AND channel = $3`,
          [releaseId, cur.platform, cur.channel]
        );
      }
      await client.query("COMMIT");
      return (await this.getReleaseById(releaseId))!;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async publishRelease(releaseId: string, actorUserId: string): Promise<AppReleaseRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const relRes = await client.query(`SELECT * FROM public.app_releases WHERE id = $1 FOR UPDATE`, [
        releaseId,
      ]);
      const rel = relRes.rows[0];
      if (!rel) throw new AppError(404, "NOT_FOUND", "Release not found.");

      await client.query(
        `UPDATE public.app_releases
         SET status = 'published', published_by = $2, published_at = COALESCE(published_at, now())
         WHERE id = $1`,
        [releaseId, actorUserId]
      );

      await client.query(
        `INSERT INTO public.app_release_channels (platform, channel, active_release_id, previous_release_id, updated_by, updated_at)
         VALUES ($1, $2, $3, NULL, $4, now())
         ON CONFLICT (platform, channel) DO UPDATE SET
           previous_release_id = CASE
             WHEN public.app_release_channels.active_release_id IS DISTINCT FROM EXCLUDED.active_release_id
             THEN public.app_release_channels.active_release_id
             ELSE public.app_release_channels.previous_release_id
           END,
           active_release_id = EXCLUDED.active_release_id,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
        [rel.platform, rel.channel, releaseId, actorUserId]
      );

      await client.query("COMMIT");
      return (await this.getReleaseById(releaseId))!;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async rollbackToRelease(
    targetReleaseId: string,
    actorUserId: string,
    reason?: string
  ): Promise<{ release: AppReleaseRecord; previousActiveVersionCode: number | null; downgradeWarning: boolean }> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const targetRes = await client.query(`SELECT * FROM public.app_releases WHERE id = $1 FOR UPDATE`, [
        targetReleaseId,
      ]);
      const target = targetRes.rows[0];
      if (!target) throw new AppError(404, "NOT_FOUND", "Target release not found.");
      if (!["published", "validated", "rolled_back"].includes(String(target.status))) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Can only roll back to a previously validated or published release."
        );
      }

      const chRes = await client.query(
        `SELECT arc.active_release_id, ar.version_code AS active_vc
         FROM public.app_release_channels arc
         LEFT JOIN public.app_releases ar ON ar.id = arc.active_release_id
         WHERE arc.platform = $1 AND arc.channel = $2 FOR UPDATE`,
        [target.platform, target.channel]
      );
      const prevActiveId = chRes.rows[0]?.active_release_id
        ? String(chRes.rows[0].active_release_id)
        : null;
      const prevActiveVc =
        chRes.rows[0]?.active_vc !== null && chRes.rows[0]?.active_vc !== undefined
          ? Number(chRes.rows[0].active_vc)
          : null;

      if (prevActiveId && prevActiveId !== targetReleaseId) {
        await client.query(`UPDATE public.app_releases SET status = 'rolled_back' WHERE id = $1`, [
          prevActiveId,
        ]);
      }

      await client.query(
        `UPDATE public.app_releases SET status = 'published', published_at = COALESCE(published_at, now()) WHERE id = $1`,
        [targetReleaseId]
      );
      await client.query(
        `INSERT INTO public.app_release_channels (platform, channel, active_release_id, previous_release_id, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (platform, channel) DO UPDATE SET
           previous_release_id = $4,
           active_release_id = $3,
           updated_by = $5,
           updated_at = now()`,
        [target.platform, target.channel, targetReleaseId, prevActiveId, actorUserId]
      );

      await client.query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'app_release.rollback', 'app_release', $2, $3::jsonb)`,
        [
          actorUserId,
          targetReleaseId,
          JSON.stringify({
            channel: target.channel,
            previousActiveId: prevActiveId,
            previousActiveVersionCode: prevActiveVc,
            targetVersionCode: Number(target.version_code),
            reason: reason ?? null,
          }),
        ]
      );

      await client.query("COMMIT");
      const updated = (await this.getReleaseById(targetReleaseId))!;
      const downgradeWarning =
        prevActiveVc !== null && Number(target.version_code) < prevActiveVc;
      return { release: updated, previousActiveVersionCode: prevActiveVc, downgradeWarning };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteDraftRelease(releaseId: string): Promise<AppReleaseRecord> {
    const cur = await this.getReleaseById(releaseId);
    if (!cur) throw new AppError(404, "NOT_FOUND", "Release not found.");
    if (!["uploading", "failed", "draft"].includes(cur.status)) {
      throw new AppError(
        409,
        "CONFLICT",
        "Historical published or rolled-back releases cannot be deleted. Disable them instead."
      );
    }
    await this.getPool().query(`DELETE FROM public.app_releases WHERE id = $1`, [releaseId]);
    return cur;
  }

  async recordDownloadEvent(params: {
    releaseId: string;
    userId?: string | null;
    deviceId?: string | null;
    installedVersionCode?: number | null;
    eventType:
      | "download_requested"
      | "downloaded"
      | "checksum_failed"
      | "installer_launched"
      | "install_error";
    errorMessage?: string | null;
    incrementCount?: boolean;
  }): Promise<void> {
    const pool = this.getPool();
    await pool.query(
      `INSERT INTO public.app_release_downloads (
         release_id, device_id, user_id, installed_version_code, event_type, error_message
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        params.releaseId,
        params.deviceId ?? null,
        params.userId ?? null,
        params.installedVersionCode ?? null,
        params.eventType,
        params.errorMessage ?? null,
      ]
    );
    if (params.incrementCount) {
      await pool.query(
        `UPDATE public.app_releases SET download_count = download_count + 1 WHERE id = $1`,
        [params.releaseId]
      );
    }
  }

  async listRecentDownloads(releaseId: string, limit = 25) {
    const res = await this.getPool().query(
      `SELECT id, device_id, installed_version_code, event_type, error_message, created_at
       FROM public.app_release_downloads
       WHERE release_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [releaseId, Math.min(limit, 100)]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      deviceId: r.device_id ? String(r.device_id) : null,
      installedVersionCode:
        r.installed_version_code !== null && r.installed_version_code !== undefined
          ? Number(r.installed_version_code)
          : null,
      eventType: String(r.event_type),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async recordAuditLog(params: {
    actorId: string;
    action: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.getPool()
      .query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'app_release', $3, $4::jsonb)`,
        [params.actorId, params.action, params.targetId, JSON.stringify(params.metadata ?? {})]
      )
      .catch(() => {});
  }
}
