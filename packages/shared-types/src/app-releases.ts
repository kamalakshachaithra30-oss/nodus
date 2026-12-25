import { z } from "zod";

// =============================================================================
// Nodus App Release Manager & Android Update Distribution Contracts
// =============================================================================

export const APP_RELEASE_PLATFORMS = ["android"] as const;
export const AppReleasePlatformSchema = z.enum(APP_RELEASE_PLATFORMS);
export type AppReleasePlatform = z.infer<typeof AppReleasePlatformSchema>;

export const APP_RELEASE_CHANNELS = ["internal", "beta", "production"] as const;
export const AppReleaseChannelSchema = z.enum(APP_RELEASE_CHANNELS);
export type AppReleaseChannel = z.infer<typeof AppReleaseChannelSchema>;

export const APP_RELEASE_STATUSES = [
  "uploading",
  "draft",
  "validated",
  "published",
  "disabled",
  "rolled_back",
  "failed",
] as const;
export const AppReleaseStatusSchema = z.enum(APP_RELEASE_STATUSES);
export type AppReleaseStatus = z.infer<typeof AppReleaseStatusSchema>;

export const MAX_APK_SIZE_BYTES = 250 * 1024 * 1024; // 250 MB hard cap
export const DEFAULT_ANDROID_PACKAGE_ID = "app.nodus.mobile";
export const APP_RELEASES_BUCKET_DEFAULT = "nodus-app-releases";

export const VersionNameSchema = z
  .string()
  .trim()
  .regex(
    /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/,
    "Use semantic version format like 1.0.0 or 1.2.0-beta.1."
  );

export const ApkFilenameSchema = z
  .string()
  .trim()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.apk$/i,
    "Filename must end with .apk and contain only letters, numbers, dots, underscores, or hyphens."
  );

export interface ApkValidationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ApkValidationReport {
  valid: boolean;
  requiresCertVerification: boolean;
  parsedPackageId: string | null;
  parsedVersionName: string | null;
  parsedVersionCode: number | null;
  fileSizeBytes: number;
  sha256Hex: string;
  signingScheme: "v2_v3" | "v1_jar" | "none";
  signingCertSha256: string | null;
  signingCertSubject: string | null;
  expectedCertSha256: string | null;
  hasAndroidManifest: boolean;
  hasDex: boolean;
  hasResourcesArsc: boolean;
  checks: ApkValidationCheck[];
  errors: string[];
  warnings: string[];
  validatedAt: string;
  verificationNote: string;
}

export interface AppReleaseRecord {
  id: string;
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
  sha256Hex: string | null;
  signingCertSha256: string | null;
  minSupportedVersionCode: number;
  isMandatory: boolean;
  status: AppReleaseStatus;
  validationResult: ApkValidationReport | null;
  downloadCount: number;
  isActiveForChannel: boolean;
  createdBy: string;
  publishedBy: string | null;
  publishedAt: string | null;
  scheduledPublishAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppReleaseChannelPointer {
  platform: AppReleasePlatform;
  channel: AppReleaseChannel;
  activeReleaseId: string | null;
  previousReleaseId: string | null;
  updatedAt: string;
  activeRelease: AppReleaseRecord | null;
}

export interface AppReleaseSummaryStats {
  currentProductionVersion: string | null;
  currentProductionVersionCode: number | null;
  latestBetaVersion: string | null;
  latestBetaVersionCode: number | null;
  totalPublishedReleases: number;
  totalDownloads: number;
  latestUploadStatus: AppReleaseStatus | null;
  trustedCertSha256: string | null;
  storageConfigured: boolean;
  expectedPackageId: string;
}

export const CreateAppReleaseUploadUrlSchema = z.object({
  platform: AppReleasePlatformSchema.default("android"),
  channel: AppReleaseChannelSchema.default("production"),
  versionName: VersionNameSchema,
  versionCode: z.number().int().min(1).max(2_100_000_000),
  title: z.string().trim().min(1, "Release title is required.").max(120),
  releaseNotes: z.string().trim().max(10_000).default(""),
  apkFilename: ApkFilenameSchema,
  fileSizeBytes: z
    .number()
    .int()
    .positive()
    .max(MAX_APK_SIZE_BYTES, "APK exceeds 250 MB maximum size limit."),
  minSupportedVersionCode: z.number().int().min(1).max(2_100_000_000).default(1),
  isMandatory: z.boolean().default(false),
  scheduledPublishAt: z.string().datetime().nullable().optional(),
  saveAsDraft: z.boolean().default(false),
});
export type CreateAppReleaseUploadUrlInput = z.infer<typeof CreateAppReleaseUploadUrlSchema>;

export const CompleteAppReleaseUploadSchema = z.object({
  releaseId: z.string().uuid(),
  expectedSha256: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{64}$/, "Expected SHA-256 must be 64 hex characters.")
    .optional(),
});

export const PublishAppReleaseSchema = z.object({
  releaseId: z.string().uuid(),
  confirmInitialCertificate: z.boolean().optional(),
});

export const UpdateAppReleaseSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  releaseNotes: z.string().trim().max(10_000).optional(),
  minSupportedVersionCode: z.number().int().min(1).max(2_100_000_000).optional(),
  isMandatory: z.boolean().optional(),
  scheduledPublishAt: z.string().datetime().nullable().optional(),
});

export const RollbackAppReleaseSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const ReportInstallResultSchema = z.object({
  deviceId: z.string().uuid().optional(),
  installedVersionCode: z.number().int().min(0).optional(),
  status: z.enum(["downloaded", "checksum_failed", "installer_launched", "install_error"]),
  errorMessage: z.string().trim().max(500).optional(),
});

export interface AndroidUpdateCheckResponse {
  platform: "android";
  channel: AppReleaseChannel;
  currentVersionCode: number;
  updateAvailable: boolean;
  mandatory: boolean;
  minSupportedVersionCode: number;
  downgradeBlocked: boolean;
  latest: {
    id: string;
    versionName: string;
    versionCode: number;
    title: string;
    releaseNotes: string;
    apkFilename: string;
    fileSizeBytes: number;
    sha256Hex: string | null;
    signingCertSha256: string | null;
    isMandatory: boolean;
    minSupportedVersionCode: number;
    publishedAt: string | null;
    signedDownloadUrl: string | null;
    signedUrlExpiresInSec: number | null;
  } | null;
}

export interface SignedReleaseDownloadResponse {
  releaseId: string;
  versionName: string;
  versionCode: number;
  apkFilename: string;
  fileSizeBytes: number;
  sha256Hex: string | null;
  signingCertSha256: string | null;
  signedDownloadUrl: string;
  expiresInSec: number;
}
