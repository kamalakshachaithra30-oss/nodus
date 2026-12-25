import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";

const SUPABASE_FREE_TIER_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB

export interface ReleaseStorageAdapter {
  isConfigured(): boolean;
  getBucketName(): string;
  getMaxFileSizeBytes?(): Promise<number | null>;
  createSignedUploadUrl(path: string, fileSizeBytes?: number): Promise<{
    bucket: string;
    path: string;
    signedUrl: string;
    token: string;
  }>;
  createSignedDownloadUrl(
    path: string,
    expiresInSec?: number
  ): Promise<{ signedUrl: string; expiresInSec: number }>;
  downloadObjectToFile(path: string, destFilePath: string): Promise<void>;
  deleteObject(path: string): Promise<void>;
}

export class SupabaseReleaseStorage implements ReleaseStorageAdapter {
  private client: SupabaseClient | null = null;
  private bucketReady = false;
  private bucketMaxSizeBytes: number | null = null;

  constructor(private readonly env: AppEnv) {}

  getBucketName(): string {
    return this.env.STORAGE_APP_RELEASES_BUCKET;
  }

  isConfigured(): boolean {
    return Boolean(this.env.SUPABASE_URL && this.env.SUPABASE_SERVICE_ROLE_KEY);
  }

  private getClient(): SupabaseClient {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        "SERVICE_UNAVAILABLE",
        "Supabase Storage credentials (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) are not configured on this server."
      );
    }
    if (!this.client) {
      this.client = createClient(
        this.env.SUPABASE_URL!,
        this.env.SUPABASE_SERVICE_ROLE_KEY!,
        { auth: { persistSession: false } }
      );
    }
    return this.client;
  }

  private parseBucketLimit(bucket: { file_size_limit?: number | string | null } | null): number | null {
    if (!bucket || bucket.file_size_limit == null) return null;
    const parsed = Number(bucket.file_size_limit);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  async getMaxFileSizeBytes(): Promise<number | null> {
    await this.ensurePrivateBucket();
    return this.bucketMaxSizeBytes;
  }

  private async ensurePrivateBucket(): Promise<void> {
    if (this.bucketReady) return;
    const admin = this.getClient();
    const bucketName = this.getBucketName();
    const { data: existing, error: getErr } = await admin.storage.getBucket(bucketName);
    if (!getErr && existing) {
      this.bucketMaxSizeBytes = this.parseBucketLimit(existing);
      this.bucketReady = true;
      return;
    }
    const baseOpts = {
      public: false,
      allowedMimeTypes: [
        "application/vnd.android.package-archive",
        "application/octet-stream",
      ],
    };
    const desiredLimit = Math.min(this.env.ANDROID_MAX_APK_SIZE_BYTES, SUPABASE_FREE_TIER_MAX_BYTES);
    let { error: createErr } = await admin.storage.createBucket(bucketName, {
      ...baseOpts,
      fileSizeLimit: desiredLimit,
    });
    // Supabase Free tier rejects bucket fileSizeLimit above the project's max limit
    // ("The object exceeded the maximum allowed size"). Fall back to omitting fileSizeLimit.
    if (createErr && /maximum allowed size|file size limit/i.test(createErr.message)) {
      const retry = await admin.storage.createBucket(bucketName, baseOpts);
      createErr = retry.error;
    }
    if (createErr && !/already exists/i.test(createErr.message)) {
      throw new AppError(
        500,
        "INTERNAL_ERROR",
        `Could not initialize private Supabase bucket "${bucketName}": ${createErr.message}`
      );
    }
    const { data: refreshed } = await admin.storage.getBucket(bucketName);
    this.bucketMaxSizeBytes = this.parseBucketLimit(refreshed ?? null);
    this.bucketReady = true;
  }

  async createSignedUploadUrl(path: string, fileSizeBytes?: number) {
    await this.ensurePrivateBucket();
    if (
      typeof fileSizeBytes === "number" &&
      this.bucketMaxSizeBytes !== null &&
      fileSizeBytes > this.bucketMaxSizeBytes
    ) {
      const fileMb = (fileSizeBytes / (1024 * 1024)).toFixed(2);
      const limitMb = (this.bucketMaxSizeBytes / (1024 * 1024)).toFixed(0);
      throw new AppError(
        413,
        "PAYLOAD_TOO_LARGE",
        `APK (${fileMb} MB) exceeds the Supabase bucket "${this.getBucketName()}" size limit (${limitMb} MB). Compress the APK below ${limitMb} MB or increase the bucket/plan limit in Supabase Storage.`
      );
    }
    const admin = this.getClient();
    const bucket = this.getBucketName();
    // `upsert: false` guarantees published/existing release binaries can NEVER be overwritten
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUploadUrl(path, { upsert: false });
    if (error || !data) {
      throw new AppError(
        error && /already exists|duplicate/i.test(error.message) ? 409 : 500,
        error && /already exists|duplicate/i.test(error.message) ? "CONFLICT" : "INTERNAL_ERROR",
        error?.message ?? "Failed to create Supabase signed upload URL."
      );
    }
    return {
      bucket,
      path: data.path,
      signedUrl: data.signedUrl,
      token: data.token,
    };
  }

  async createSignedDownloadUrl(path: string, expiresInSec = 600) {
    const admin = this.getClient();
    const bucket = this.getBucketName();
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUrl(path, expiresInSec);
    if (error || !data?.signedUrl) {
      throw new AppError(
        404,
        "NOT_FOUND",
        error?.message ?? "APK binary was not found in Supabase Storage."
      );
    }
    return { signedUrl: data.signedUrl, expiresInSec };
  }

  async downloadObjectToFile(path: string, destFilePath: string): Promise<void> {
    const { signedUrl } = await this.createSignedDownloadUrl(path, 300);
    const resp = await fetch(signedUrl);
    if (!resp.ok || !resp.body) {
      throw new AppError(
        resp.status === 404 ? 404 : 502,
        resp.status === 404 ? "NOT_FOUND" : "SERVICE_UNAVAILABLE",
        `Failed to fetch uploaded APK from Supabase Storage (HTTP ${resp.status}).`
      );
    }
    const contentLength = Number(resp.headers.get("content-length") ?? 0);
    if (contentLength > this.env.ANDROID_MAX_APK_SIZE_BYTES) {
      throw new AppError(
        413,
        "PAYLOAD_TOO_LARGE",
        "Uploaded APK exceeds the configured maximum size limit."
      );
    }
    const nodeStream = Readable.fromWeb(
      resp.body as unknown as Parameters<typeof Readable.fromWeb>[0]
    );
    await pipeline(nodeStream, fs.createWriteStream(destFilePath));
  }

  async deleteObject(path: string): Promise<void> {
    if (!this.isConfigured()) return;
    const admin = this.getClient();
    await admin.storage.from(this.getBucketName()).remove([path]).catch(() => {});
  }
}
