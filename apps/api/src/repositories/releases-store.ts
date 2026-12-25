import type {
  ApkValidationReport,
  AppReleaseChannel,
  AppReleaseChannelPointer,
  AppReleasePlatform,
  AppReleaseRecord,
  AppReleaseStatus,
} from "@nodus/shared-types";

export interface ReleasesStore {
  listReleases(platform?: AppReleasePlatform, channel?: AppReleaseChannel): Promise<AppReleaseRecord[]>;
  listChannelPointers(platform?: AppReleasePlatform): Promise<AppReleaseChannelPointer[]>;
  getReleaseById(id: string): Promise<AppReleaseRecord | null>;
  getActiveReleaseForChannel(
    platform: AppReleasePlatform,
    channel: AppReleaseChannel
  ): Promise<AppReleaseRecord | null>;
  getLatestTrustedCertSha256(platform: AppReleasePlatform): Promise<string | null>;
  getHighestPublishedVersionCode(
    platform: AppReleasePlatform,
    channel: AppReleaseChannel
  ): Promise<number | null>;
  createUploadingRelease(params: {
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
  }): Promise<AppReleaseRecord>;
  recordValidationResult(params: {
    releaseId: string;
    report: ApkValidationReport;
    nextStatus: AppReleaseStatus;
  }): Promise<AppReleaseRecord>;
  updateReleaseMetadata(
    releaseId: string,
    patch: {
      title?: string;
      releaseNotes?: string;
      minSupportedVersionCode?: number;
      isMandatory?: boolean;
      scheduledPublishAt?: string | null;
    }
  ): Promise<AppReleaseRecord>;
  setReleaseStatus(releaseId: string, status: AppReleaseStatus): Promise<AppReleaseRecord>;
  publishRelease(releaseId: string, actorUserId: string): Promise<AppReleaseRecord>;
  rollbackToRelease(
    targetReleaseId: string,
    actorUserId: string,
    reason?: string
  ): Promise<{ release: AppReleaseRecord; previousActiveVersionCode: number | null; downgradeWarning: boolean }>;
  deleteDraftRelease(releaseId: string): Promise<AppReleaseRecord>;
  recordDownloadEvent(params: {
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
  }): Promise<void>;
  listRecentDownloads(releaseId: string, limit?: number): Promise<
    Array<{
      id: string;
      deviceId: string | null;
      installedVersionCode: number | null;
      eventType: string;
      errorMessage: string | null;
      createdAt: string;
    }>
  >;
  recordAuditLog(params: {
    actorId: string;
    action: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}
