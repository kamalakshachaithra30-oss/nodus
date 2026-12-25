import { randomUUID } from "node:crypto";
import fs from "node:fs";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type {
  ApkValidationReport,
  AppReleaseChannel,
  AppReleaseChannelPointer,
  AppReleasePlatform,
  AppReleaseRecord,
  AppReleaseStatus,
} from "@nodus/shared-types";
import { createApp } from "../../app.js";
import { loadEnv } from "../../config/env.js";
import { createLogger } from "../../config/logger.js";
import type { ReleasesStore } from "../../repositories/releases-store.js";
import type { NodusStore } from "../../repositories/store.js";
import type { ReleaseStorageAdapter } from "./supabase-storage.js";

function createTestReleasesStore(): ReleasesStore {
  const releases = new Map<string, AppReleaseRecord>();
  const activeByChannel = new Map<string, string>();
  const prevByChannel = new Map<string, string>();

  const key = (p: AppReleasePlatform, c: AppReleaseChannel) => `${p}:${c}`;
  const clone = (r: AppReleaseRecord): AppReleaseRecord => ({
    ...r,
    isActiveForChannel: activeByChannel.get(key(r.platform, r.channel)) === r.id,
  });

  return {
    listReleases: async (p, c) =>
      [...releases.values()]
        .filter((r) => (!p || r.platform === p) && (!c || r.channel === c))
        .map(clone)
        .reverse(),
    listChannelPointers: async (p = "android") =>
      (["internal", "beta", "production"] as AppReleaseChannel[]).map((ch): AppReleaseChannelPointer => {
        const aid = activeByChannel.get(key(p, ch)) ?? null;
        return {
          platform: p,
          channel: ch,
          activeReleaseId: aid,
          previousReleaseId: prevByChannel.get(key(p, ch)) ?? null,
          updatedAt: new Date().toISOString(),
          activeRelease: aid && releases.get(aid) ? clone(releases.get(aid)!) : null,
        };
      }),
    getReleaseById: async (id) => (releases.get(id) ? clone(releases.get(id)!) : null),
    getActiveReleaseForChannel: async (p, c) => {
      const aid = activeByChannel.get(key(p, c));
      if (!aid) return null;
      const r = releases.get(aid);
      return r && ["published", "rolled_back"].includes(r.status) ? clone(r) : null;
    },
    getLatestTrustedCertSha256: async () => null,
    getHighestPublishedVersionCode: async (p, c) => {
      const vcs = [...releases.values()]
        .filter((r) => r.platform === p && r.channel === c && ["published", "rolled_back"].includes(r.status))
        .map((r) => r.versionCode);
      return vcs.length > 0 ? Math.max(...vcs) : null;
    },
    createUploadingRelease: async (params) => {
      const now = new Date().toISOString();
      const rec: AppReleaseRecord = {
        ...params,
        id: randomUUID(),
        sha256Hex: null,
        signingCertSha256: null,
        status: "uploading",
        validationResult: null,
        downloadCount: 0,
        isActiveForChannel: false,
        publishedBy: null,
        publishedAt: null,
        scheduledPublishAt: params.scheduledPublishAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
      releases.set(rec.id, rec);
      return clone(rec);
    },
    recordValidationResult: async ({ releaseId, report, nextStatus }) => {
      const cur = releases.get(releaseId)!;
      const next: AppReleaseRecord = {
        ...cur,
        fileSizeBytes: report.fileSizeBytes,
        sha256Hex: report.sha256Hex,
        signingCertSha256: report.signingCertSha256,
        validationResult: report,
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      };
      releases.set(releaseId, next);
      return clone(next);
    },
    updateReleaseMetadata: async (id, patch) => {
      const cur = releases.get(id)!;
      const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
      releases.set(id, next);
      return clone(next);
    },
    setReleaseStatus: async (id, status: AppReleaseStatus) => {
      const cur = releases.get(id)!;
      const next = { ...cur, status, updatedAt: new Date().toISOString() };
      releases.set(id, next);
      if (status === "disabled" && activeByChannel.get(key(cur.platform, cur.channel)) === id) {
        activeByChannel.delete(key(cur.platform, cur.channel));
      }
      return clone(next);
    },
    publishRelease: async (id, actorId) => {
      const cur = releases.get(id)!;
      const k = key(cur.platform, cur.channel);
      const prev = activeByChannel.get(k);
      if (prev && prev !== id) prevByChannel.set(k, prev);
      activeByChannel.set(k, id);
      const next: AppReleaseRecord = {
        ...cur,
        status: "published",
        publishedBy: actorId,
        publishedAt: new Date().toISOString(),
        isActiveForChannel: true,
      };
      releases.set(id, next);
      return clone(next);
    },
    rollbackToRelease: async (targetId) => {
      const cur = releases.get(targetId)!;
      const k = key(cur.platform, cur.channel);
      const prevId = activeByChannel.get(k);
      const prevVc = prevId ? releases.get(prevId)?.versionCode ?? null : null;
      if (prevId && prevId !== targetId) {
        const old = releases.get(prevId)!;
        releases.set(prevId, { ...old, status: "rolled_back" });
      }
      activeByChannel.set(k, targetId);
      releases.set(targetId, { ...cur, status: "published" });
      return {
        release: clone(releases.get(targetId)!),
        previousActiveVersionCode: prevVc,
        downgradeWarning: prevVc !== null && cur.versionCode < prevVc,
      };
    },
    deleteDraftRelease: async (id) => {
      const cur = releases.get(id)!;
      releases.delete(id);
      return cur;
    },
    recordDownloadEvent: async ({ releaseId, incrementCount }) => {
      if (incrementCount) {
        const cur = releases.get(releaseId)!;
        releases.set(releaseId, { ...cur, downloadCount: cur.downloadCount + 1 });
      }
    },
    listRecentDownloads: async () => [],
    recordAuditLog: async () => {},
  };
}

function createTestStorage(): ReleaseStorageAdapter {
  const deleted: string[] = [];
  return {
    isConfigured: () => true,
    getBucketName: () => "nodus-app-releases",
    createSignedUploadUrl: async (storagePath) => ({
      bucket: "nodus-app-releases",
      path: storagePath,
      signedUrl: `https://storage.example.test/upload/${storagePath}`,
      token: "signed-upload-token",
    }),
    createSignedDownloadUrl: async (storagePath, expiresInSec = 600) => ({
      signedUrl: `https://storage.example.test/download/${storagePath}`,
      expiresInSec,
    }),
    downloadObjectToFile: async (_storagePath, destFilePath) => {
      fs.writeFileSync(destFilePath, "fake-non-apk-bytes");
    },
    deleteObject: async (storagePath) => {
      deleted.push(storagePath);
    },
  };
}

const minimalStore = {
  isConfigured: () => true,
  pingDb: async () => true,
  isAuthSessionRevoked: async () => false,
  getProfileById: async () => null,
} as unknown as NodusStore;

describe("App Release Manager & Android Updates API", () => {
  const env = loadEnv({
    NODE_ENV: "test",
    RELEASE_ADMIN_EMAILS: "dev@nodus.app",
  });
  const logger = createLogger("silent");
  const releasesStore = createTestReleasesStore();
  const releaseStorage = createTestStorage();
  const app = createApp({
    env,
    logger,
    store: minimalStore,
    releasesStore,
    releaseStorage,
    redis: null,
    tokenVerifier: {
      verify: async (token) => {
        if (token === "admin-token") {
          return { userId: randomUUID(), email: "dev@nodus.app", role: "admin" };
        }
        if (token === "user-token") {
          return { userId: randomUUID(), email: "ordinary@nodus.app", role: "user" };
        }
        throw new Error("Invalid token");
      },
    },
  });

  it("rejects unauthenticated and non-admin access", async () => {
    const unauth = await request(app).get("/api/v1/admin/app-releases");
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .get("/api/v1/admin/app-releases")
      .set("Authorization", "Bearer user-token");
    expect(forbidden.status).toBe(403);
  });

  it("authorizes upload URL, validates APK failure for fake binary, and allows draft cleanup", async () => {
    const uploadResp = await request(app)
      .post("/api/v1/admin/app-releases/upload-url")
      .set("Authorization", "Bearer admin-token")
      .send({
        platform: "android",
        channel: "production",
        versionName: "0.6.0",
        versionCode: 6,
        title: "Nodus 0.6.0",
        releaseNotes: "Initial test release",
        apkFilename: "Nodus-0.6.0.apk",
        fileSizeBytes: 1024,
      });
    expect(uploadResp.status).toBe(201);
    expect(uploadResp.body.data.upload.path).toBe("android/releases/0.6.0/Nodus-0.6.0.apk");

    const releaseId = uploadResp.body.data.release.id as string;

    const completeResp = await request(app)
      .post("/api/v1/admin/app-releases/complete-upload")
      .set("Authorization", "Bearer admin-token")
      .send({ releaseId });
    expect(completeResp.status).toBe(200);
    expect(completeResp.body.data.validation.valid).toBe(false);
    expect(completeResp.body.data.release.status).toBe("failed");

    const publishBlocked = await request(app)
      .post("/api/v1/admin/app-releases/publish")
      .set("Authorization", "Bearer admin-token")
      .send({ releaseId });
    expect(publishBlocked.status).toBe(400);

    const delResp = await request(app)
      .delete(`/api/v1/admin/app-releases/${releaseId}`)
      .set("Authorization", "Bearer admin-token");
    expect(delResp.status).toBe(200);
  });

  it("serves public update check, enforces cert confirmation, publishes, and rolls back with downgrade warning", async () => {
    const empty = await request(app).get("/api/v1/app-updates/android?currentVersionCode=5");
    expect(empty.status).toBe(200);
    expect(empty.body.data.updateAvailable).toBe(false);

    const seedValidated = async (versionName: string, versionCode: number) => {
      const r = await releasesStore.createUploadingRelease({
        platform: "android",
        channel: "production",
        versionName,
        versionCode,
        packageId: "app.nodus.mobile",
        title: `Nodus ${versionName}`,
        releaseNotes: `Notes for ${versionName}`,
        storageBucket: "nodus-app-releases",
        storagePath: `android/releases/${versionName}/Nodus-${versionName}.apk`,
        apkFilename: `Nodus-${versionName}.apk`,
        fileSizeBytes: 75_000_000,
        minSupportedVersionCode: 5,
        isMandatory: false,
        createdBy: randomUUID(),
      });
      const report: ApkValidationReport = {
        valid: true,
        requiresCertVerification: true,
        parsedPackageId: "app.nodus.mobile",
        parsedVersionName: versionName,
        parsedVersionCode: versionCode,
        fileSizeBytes: 75_000_000,
        sha256Hex: "a".repeat(64),
        signingScheme: "v2_v3",
        signingCertSha256: "AA:".repeat(31) + "AA",
        signingCertSubject: "CN=Nodus",
        expectedCertSha256: null,
        hasAndroidManifest: true,
        hasDex: true,
        hasResourcesArsc: true,
        checks: [],
        errors: [],
        warnings: [],
        validatedAt: new Date().toISOString(),
        verificationNote: "ok",
      };
      return releasesStore.recordValidationResult({
        releaseId: r.id,
        report,
        nextStatus: "validated",
      });
    };

    const r6 = await seedValidated("0.6.0", 6);
    const needConfirm = await request(app)
      .post("/api/v1/admin/app-releases/publish")
      .set("Authorization", "Bearer admin-token")
      .send({ releaseId: r6.id });
    expect(needConfirm.status).toBe(409);

    const pub6 = await request(app)
      .post("/api/v1/admin/app-releases/publish")
      .set("Authorization", "Bearer admin-token")
      .send({ releaseId: r6.id, confirmInitialCertificate: true });
    expect(pub6.status).toBe(200);

    const r7 = await seedValidated("0.7.0", 7);
    await request(app)
      .post("/api/v1/admin/app-releases/publish")
      .set("Authorization", "Bearer admin-token")
      .send({ releaseId: r7.id, confirmInitialCertificate: true });

    const check = await request(app).get("/api/v1/app-updates/android?currentVersionCode=5");
    expect(check.status).toBe(200);
    expect(check.body.data.updateAvailable).toBe(true);
    expect(check.body.data.latest.versionCode).toBe(7);

    const dl = await request(app)
      .post(`/api/v1/app-updates/android/${r7.id}/download-url`)
      .send({ installedVersionCode: 5 });
    expect(dl.status).toBe(200);
    expect(dl.body.data.signedDownloadUrl).toContain("Nodus-0.7.0.apk");

    const rb = await request(app)
      .post(`/api/v1/admin/app-releases/${r6.id}/rollback`)
      .set("Authorization", "Bearer admin-token")
      .send({ reason: "Regression in 0.7.0" });
    expect(rb.status).toBe(200);
    expect(rb.body.data.downgradeWarning).toBe(true);

    const afterRb = await request(app).get("/api/v1/app-updates/android?currentVersionCode=7");
    expect(afterRb.body.data.updateAvailable).toBe(false);
    expect(afterRb.body.data.downgradeBlocked).toBe(true);
  });
});
