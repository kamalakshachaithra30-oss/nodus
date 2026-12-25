import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  APP_RELEASE_CHANNELS,
  CompleteAppReleaseUploadSchema,
  CreateAppReleaseUploadUrlSchema,
  PublishAppReleaseSchema,
  ReportInstallResultSchema,
  RollbackAppReleaseSchema,
  UpdateAppReleaseSchema,
  type AndroidUpdateCheckResponse,
  type AppReleaseChannel,
  type AppReleaseSummaryStats,
  type SignedReleaseDownloadResponse,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import type { PushNotifier } from "../../lib/push-notifications.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { ReleasesStore } from "../../repositories/releases-store.js";
import type { NodusStore } from "../../repositories/store.js";
import { normalizeCertFingerprint, validateApkFile } from "./apk-validator.js";
import type { ReleaseStorageAdapter } from "./supabase-storage.js";

const IdParams = z.object({ id: z.string().uuid() });
const ListQuery = z.object({
  channel: z.enum(APP_RELEASE_CHANNELS).optional(),
});
const AndroidUpdateQuery = z.object({
  currentVersionCode: z.coerce.number().int().min(0).max(2_100_000_000).default(0),
  channel: z.enum(APP_RELEASE_CHANNELS).default("production"),
  includeUrl: z.enum(["0", "1", "true", "false"]).optional(),
});
const DownloadUrlBody = z.object({
  deviceId: z.string().uuid().optional(),
  installedVersionCode: z.number().int().min(0).max(2_100_000_000).optional(),
});

function buildStoragePath(versionName: string, apkFilename: string): string {
  const safeVersion = versionName.replace(/[^a-zA-Z0-9._-]/g, "");
  const safeFile = path.basename(apkFilename).replace(/[^a-zA-Z0-9._-]/g, "");
  if (!safeVersion || !safeFile.toLowerCase().endsWith(".apk")) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid version name or APK filename.");
  }
  return `android/releases/${safeVersion}/${safeFile}`;
}

export function createReleaseAdminMiddleware(env: AppEnv, store: NodusStore) {
  const allowlistedEmails = new Set(
    (env.RELEASE_ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.auth) {
        throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
      }
      if (req.auth.role === "admin") {
        next();
        return;
      }
      if (req.auth.email && allowlistedEmails.has(req.auth.email.toLowerCase())) {
        next();
        return;
      }
      if (store.isConfigured()) {
        const profile = await store.getProfileById(req.auth.userId).catch(() => null);
        if (profile?.role === "admin") {
          next();
          return;
        }
      }
      throw new AppError(
        403,
        "FORBIDDEN",
        "App Release Manager access is restricted to authorized developers and Super Admins."
      );
    } catch (err) {
      next(err);
    }
  };
}

export function createAdminAppReleasesRouter(deps: {
  env: AppEnv;
  store: NodusStore;
  releasesStore: ReleasesStore;
  storage: ReleaseStorageAdapter;
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>;
  pushNotifier?: PushNotifier;
}) {
  const { env, store, releasesStore, storage, authenticate, pushNotifier } = deps;
  const router = Router();
  const requireAdmin = createReleaseAdminMiddleware(env, store);

  const runServerValidation = async (
    releaseId: string,
    expectedSha256?: string
  ) => {
    const release = await releasesStore.getReleaseById(releaseId);
    if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");

    const tmpFile = path.join(os.tmpdir(), `nodus-apk-${release.id}-${randomUUID()}.apk`);
    try {
      await storage.downloadObjectToFile(release.storagePath, tmpFile);
      const envCert = normalizeCertFingerprint(env.ANDROID_EXPECTED_CERT_SHA256);
      const dbCert = await releasesStore.getLatestTrustedCertSha256(release.platform);
      const expectedCert = envCert ?? dbCert;
      const highestPublishedVc = await releasesStore.getHighestPublishedVersionCode(
        release.platform,
        release.channel
      );

      const report = await validateApkFile({
        filePath: tmpFile,
        expectedPackageId: env.ANDROID_PACKAGE_ID,
        expectedVersionName: release.versionName,
        expectedVersionCode: release.versionCode,
        expectedCertSha256: expectedCert,
        expectedSha256,
        maxSizeBytes: env.ANDROID_MAX_APK_SIZE_BYTES,
        previousPublishedVersionCode:
          release.status === "published" ? null : highestPublishedVc,
      });

      const nextStatus = report.valid ? "validated" : "failed";
      return await releasesStore.recordValidationResult({
        releaseId: release.id,
        report,
        nextStatus,
      });
    } catch (err) {
      await releasesStore.setReleaseStatus(release.id, "failed").catch(() => {});
      throw err;
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  };

  router.use(authenticate, requireAdmin);

  router.get("/", validate({ query: ListQuery }), async (req, res, next) => {
    try {
      const channel = req.query.channel as AppReleaseChannel | undefined;
      const [releases, channels, dbCert] = await Promise.all([
        releasesStore.listReleases("android", channel),
        releasesStore.listChannelPointers("android"),
        releasesStore.getLatestTrustedCertSha256("android"),
      ]);

      const prodPtr = channels.find((c) => c.channel === "production");
      const betaPtr = channels.find((c) => c.channel === "beta");
      const allReleases = channel
        ? await releasesStore.listReleases("android")
        : releases;
      const totalPublished = allReleases.filter(
        (r) => r.status === "published" || r.status === "rolled_back"
      ).length;
      const totalDownloads = allReleases.reduce((sum, r) => sum + r.downloadCount, 0);

      const summary: AppReleaseSummaryStats = {
        currentProductionVersion: prodPtr?.activeRelease?.versionName ?? null,
        currentProductionVersionCode: prodPtr?.activeRelease?.versionCode ?? null,
        latestBetaVersion: betaPtr?.activeRelease?.versionName ?? null,
        latestBetaVersionCode: betaPtr?.activeRelease?.versionCode ?? null,
        totalPublishedReleases: totalPublished,
        totalDownloads,
        latestUploadStatus: allReleases[0]?.status ?? null,
        trustedCertSha256:
          normalizeCertFingerprint(env.ANDROID_EXPECTED_CERT_SHA256) ?? dbCert,
        storageConfigured: storage.isConfigured(),
        expectedPackageId: env.ANDROID_PACKAGE_ID,
      };

      sendSuccess(res, { releases, channels, summary });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", validate({ params: IdParams }), async (req, res, next) => {
    try {
      const release = await releasesStore.getReleaseById(String(req.params.id));
      if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");
      const recentDownloads = await releasesStore.listRecentDownloads(release.id, 30);
      sendSuccess(res, { release, recentDownloads });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/upload-url",
    validate({ body: CreateAppReleaseUploadUrlSchema }),
    async (req, res, next) => {
      try {
        if (!storage.isConfigured()) {
          throw new AppError(
            503,
            "SERVICE_UNAVAILABLE",
            "Supabase Storage is not configured on this server (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY)."
          );
        }

        const body = req.body;
        if (body.fileSizeBytes > env.ANDROID_MAX_APK_SIZE_BYTES) {
          throw new AppError(
            413,
            "PAYLOAD_TOO_LARGE",
            `APK size exceeds maximum allowed limit (${Math.round(env.ANDROID_MAX_APK_SIZE_BYTES / (1024 * 1024))} MB).`
          );
        }

        const highestPublishedVc = await releasesStore.getHighestPublishedVersionCode(
          body.platform,
          body.channel
        );
        if (
          !body.saveAsDraft &&
          highestPublishedVc !== null &&
          body.versionCode <= highestPublishedVc
        ) {
          throw new AppError(
            409,
            "CONFLICT",
            `Version code (${body.versionCode}) must be greater than the previously published version (${highestPublishedVc}) on ${body.channel}.`
          );
        }

        const storagePath = buildStoragePath(body.versionName, body.apkFilename);
        const signed = await storage.createSignedUploadUrl(storagePath, body.fileSizeBytes);

        const release = await releasesStore.createUploadingRelease({
          platform: body.platform,
          channel: body.channel,
          versionName: body.versionName,
          versionCode: body.versionCode,
          packageId: env.ANDROID_PACKAGE_ID,
          title: body.title,
          releaseNotes: body.releaseNotes,
          storageBucket: signed.bucket,
          storagePath: signed.path,
          apkFilename: path.basename(body.apkFilename),
          fileSizeBytes: body.fileSizeBytes,
          minSupportedVersionCode: body.minSupportedVersionCode,
          isMandatory: body.isMandatory,
          scheduledPublishAt: body.scheduledPublishAt ?? null,
          createdBy: req.auth!.userId,
        }).catch(async (err) => {
          // Clean up if DB insert conflicted (e.g. duplicate versionCode)
          throw err;
        });

        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.upload_authorized",
          targetId: release.id,
          metadata: {
            channel: release.channel,
            versionName: release.versionName,
            versionCode: release.versionCode,
            storagePath: release.storagePath,
          },
        });

        sendSuccess(
          res,
          {
            release,
            upload: {
              bucket: signed.bucket,
              path: signed.path,
              signedUrl: signed.signedUrl,
              token: signed.token,
            },
          },
          201
        );
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/complete-upload",
    validate({ body: CompleteAppReleaseUploadSchema }),
    async (req, res, next) => {
      try {
        const updated = await runServerValidation(
          req.body.releaseId,
          req.body.expectedSha256
        );
        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.validated",
          targetId: updated.id,
          metadata: {
            status: updated.status,
            valid: updated.validationResult?.valid ?? false,
            sha256: updated.sha256Hex,
            certSha256: updated.signingCertSha256,
          },
        });
        sendSuccess(res, {
          release: updated,
          validation: updated.validationResult,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/validate",
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const updated = await runServerValidation(String(req.params.id));
        sendSuccess(res, { release: updated, validation: updated.validationResult });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/publish",
    validate({ body: PublishAppReleaseSchema }),
    async (req, res, next) => {
      try {
        const release = await releasesStore.getReleaseById(req.body.releaseId);
        if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");

        if (!release.validationResult?.valid || !release.sha256Hex || !release.signingCertSha256) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            "Release cannot be published until APK validation passes completely."
          );
        }

        if (
          release.validationResult.requiresCertVerification &&
          !req.body.confirmInitialCertificate
        ) {
          throw new AppError(
            409,
            "CONFLICT",
            `Initial release signing certificate (${release.signingCertSha256}) requires explicit developer confirmation before publishing.`
          );
        }

        const highestVc = await releasesStore.getHighestPublishedVersionCode(
          release.platform,
          release.channel
        );
        if (
          !release.isActiveForChannel &&
          highestVc !== null &&
          release.versionCode <= highestVc
        ) {
          throw new AppError(
            409,
            "CONFLICT",
            `Cannot publish versionCode ${release.versionCode}: channel ${release.channel} already has versionCode ${highestVc}. Publish a higher versionCode instead.`
          );
        }

        const published = await releasesStore.publishRelease(release.id, req.auth!.userId);
        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.published",
          targetId: published.id,
          metadata: {
            channel: published.channel,
            versionName: published.versionName,
            versionCode: published.versionCode,
            sha256: published.sha256Hex,
            certSha256: published.signingCertSha256,
            initialCertConfirmed: Boolean(req.body.confirmInitialCertificate),
          },
        });
        if (published.channel === "production" && pushNotifier) {
          const sizeMb = (published.fileSizeBytes / (1024 * 1024)).toFixed(1);
          void pushNotifier.notifyAllAndroidUsers({
            title: `Nodus v${published.versionName} Available`,
            body: published.isMandatory
              ? `Mandatory update (${sizeMb} MB). Tap to update now.`
              : `New update ready to download (${sizeMb} MB). Tap to update.`,
            channelId: "nodus_updates",
            tag: `app_update:${published.versionCode}`,
            data: {
              type: "app_update",
              releaseId: published.id,
              versionName: published.versionName,
              versionCode: String(published.versionCode),
            },
          });
        }
        sendSuccess(res, { release: published });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    "/:id",
    validate({ params: IdParams, body: UpdateAppReleaseSchema }),
    async (req, res, next) => {
      try {
        const updated = await releasesStore.updateReleaseMetadata(
          String(req.params.id),
          req.body
        );
        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.updated",
          targetId: updated.id,
          metadata: req.body,
        });
        sendSuccess(res, { release: updated });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/draft",
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const release = await releasesStore.getReleaseById(String(req.params.id));
        if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");
        if (release.status === "published") {
          throw new AppError(409, "CONFLICT", "Cannot move a published release back to draft.");
        }
        const updated = await releasesStore.setReleaseStatus(release.id, "draft");
        sendSuccess(res, { release: updated });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/disable",
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const updated = await releasesStore.setReleaseStatus(String(req.params.id), "disabled");
        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.disabled",
          targetId: updated.id,
        });
        sendSuccess(res, { release: updated });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/rollback",
    validate({ params: IdParams, body: RollbackAppReleaseSchema.optional() }),
    async (req, res, next) => {
      try {
        const result = await releasesStore.rollbackToRelease(
          String(req.params.id),
          req.auth!.userId,
          req.body?.reason
        );
        sendSuccess(res, {
          ...result,
          note: result.downgradeWarning
            ? "Channel pointer rolled back without deleting historical APKs. Note: Android cannot downgrade devices that already installed a higher versionCode — publish a new forward versionCode containing the restored build to update those devices."
            : "Channel pointer updated to the selected release. Historical APKs remain preserved.",
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id/download-url",
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const release = await releasesStore.getReleaseById(String(req.params.id));
        if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");
        const signed = await storage.createSignedDownloadUrl(release.storagePath, 600);
        sendSuccess(res, {
          releaseId: release.id,
          versionName: release.versionName,
          versionCode: release.versionCode,
          apkFilename: release.apkFilename,
          fileSizeBytes: release.fileSizeBytes,
          sha256Hex: release.sha256Hex,
          signingCertSha256: release.signingCertSha256,
          signedDownloadUrl: signed.signedUrl,
          expiresInSec: signed.expiresInSec,
        } satisfies SignedReleaseDownloadResponse);
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id",
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const deleted = await releasesStore.deleteDraftRelease(String(req.params.id));
        await storage.deleteObject(deleted.storagePath);
        await releasesStore.recordAuditLog({
          actorId: req.auth!.userId,
          action: "app_release.draft_deleted",
          targetId: deleted.id,
          metadata: { storagePath: deleted.storagePath },
        });
        sendSuccess(res, { deleted: true, id: deleted.id });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export function createPublicAppUpdatesRouter(deps: {
  releasesStore: ReleasesStore;
  storage: ReleaseStorageAdapter;
  redis: Redis | null;
}) {
  const { releasesStore, storage, redis } = deps;
  const router = Router();
  const updateCheckLimit = createRateLimiter({
    keyPrefix: "app_updates",
    max: 60,
    windowMs: 60_000,
    redis,
    keyBy: "ip",
  });

  router.get(
    "/android",
    updateCheckLimit,
    validate({ query: AndroidUpdateQuery }),
    async (req, res, next) => {
      try {
        const currentVersionCode = Number(req.query.currentVersionCode ?? 0);
        const channel = (req.query.channel as AppReleaseChannel) ?? "production";
        const includeUrl =
          req.query.includeUrl === "1" || req.query.includeUrl === "true";

        const active = await releasesStore.getActiveReleaseForChannel("android", channel);
        if (!active) {
          sendSuccess(res, {
            platform: "android",
            channel,
            currentVersionCode,
            updateAvailable: false,
            mandatory: false,
            minSupportedVersionCode: 1,
            downgradeBlocked: false,
            latest: null,
          } satisfies AndroidUpdateCheckResponse);
          return;
        }

        const updateAvailable = active.versionCode > currentVersionCode;
        const downgradeBlocked = currentVersionCode > active.versionCode;
        const mandatory =
          updateAvailable &&
          (active.isMandatory || currentVersionCode < active.minSupportedVersionCode);

        let signedDownloadUrl: string | null = null;
        let signedUrlExpiresInSec: number | null = null;
        if (updateAvailable && includeUrl && storage.isConfigured()) {
          const signed = await storage
            .createSignedDownloadUrl(active.storagePath, 600)
            .catch(() => null);
          if (signed) {
            signedDownloadUrl = signed.signedUrl;
            signedUrlExpiresInSec = signed.expiresInSec;
          }
        }

        sendSuccess(res, {
          platform: "android",
          channel,
          currentVersionCode,
          updateAvailable,
          mandatory,
          minSupportedVersionCode: active.minSupportedVersionCode,
          downgradeBlocked,
          latest: {
            id: active.id,
            versionName: active.versionName,
            versionCode: active.versionCode,
            title: active.title,
            releaseNotes: active.releaseNotes,
            apkFilename: active.apkFilename,
            fileSizeBytes: active.fileSizeBytes,
            sha256Hex: active.sha256Hex,
            signingCertSha256: active.signingCertSha256,
            isMandatory: active.isMandatory,
            minSupportedVersionCode: active.minSupportedVersionCode,
            publishedAt: active.publishedAt,
            signedDownloadUrl,
            signedUrlExpiresInSec,
          },
        } satisfies AndroidUpdateCheckResponse);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/android/:id/download-url",
    updateCheckLimit,
    validate({ params: IdParams, body: DownloadUrlBody.optional() }),
    async (req, res, next) => {
      try {
        const release = await releasesStore.getReleaseById(String(req.params.id));
        if (!release || !release.isActiveForChannel) {
          throw new AppError(404, "NOT_FOUND", "Published release not found.");
        }
        const signed = await storage.createSignedDownloadUrl(release.storagePath, 600);
        await releasesStore.recordDownloadEvent({
          releaseId: release.id,
          deviceId: req.body?.deviceId ?? null,
          installedVersionCode: req.body?.installedVersionCode ?? null,
          eventType: "download_requested",
          incrementCount: true,
        });
        sendSuccess(res, {
          releaseId: release.id,
          versionName: release.versionName,
          versionCode: release.versionCode,
          apkFilename: release.apkFilename,
          fileSizeBytes: release.fileSizeBytes,
          sha256Hex: release.sha256Hex,
          signingCertSha256: release.signingCertSha256,
          signedDownloadUrl: signed.signedUrl,
          expiresInSec: signed.expiresInSec,
        } satisfies SignedReleaseDownloadResponse);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/android/:id/install-result",
    updateCheckLimit,
    validate({ params: IdParams, body: ReportInstallResultSchema }),
    async (req, res, next) => {
      try {
        const release = await releasesStore.getReleaseById(String(req.params.id));
        if (!release) throw new AppError(404, "NOT_FOUND", "Release not found.");
        await releasesStore.recordDownloadEvent({
          releaseId: release.id,
          deviceId: req.body.deviceId ?? null,
          installedVersionCode: req.body.installedVersionCode ?? null,
          eventType: req.body.status,
          errorMessage: req.body.errorMessage ?? null,
        });
        sendSuccess(res, { recorded: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
