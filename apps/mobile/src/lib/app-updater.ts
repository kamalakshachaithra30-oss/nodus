import Constants from "expo-constants";
import * as FileSystem from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";
import { Platform } from "react-native";
import type {
  AndroidUpdateCheckResponse,
  AppReleaseChannel,
  SignedReleaseDownloadResponse,
} from "@nodus/shared-types";
import { mobileApiRequest } from "./api-client";
import { MOBILE_CONFIG } from "./config";
import { computeFileSha256Hex } from "./sha256-stream";

export function getInstalledAndroidVersion(): {
  versionName: string;
  versionCode: number;
} {
  const versionName = Constants.expoConfig?.version ?? MOBILE_CONFIG.appVersion;
  const versionCode = Number(Constants.expoConfig?.android?.versionCode ?? 12);
  return { versionName, versionCode };
}

export async function checkForAndroidUpdate(
  channel: AppReleaseChannel = "production"
): Promise<AndroidUpdateCheckResponse | null> {
  if (Platform.OS !== "android") return null;
  const { versionCode } = getInstalledAndroidVersion();
  return mobileApiRequest<AndroidUpdateCheckResponse>(
    `/api/v1/app-updates/android?currentVersionCode=${versionCode}&channel=${channel}`,
    { method: "GET", timeoutMs: 20_000 }
  );
}

async function reportInstallTelemetry(
  releaseId: string,
  status: "downloaded" | "checksum_failed" | "installer_launched" | "install_error",
  opts: { deviceId?: string | null; errorMessage?: string }
): Promise<void> {
  const { versionCode } = getInstalledAndroidVersion();
  await mobileApiRequest(`/api/v1/app-updates/android/${releaseId}/install-result`, {
    method: "POST",
    body: {
      deviceId: opts.deviceId ?? undefined,
      installedVersionCode: versionCode,
      status,
      errorMessage: opts.errorMessage,
    },
  }).catch(() => {});
}

export interface DownloadAndInstallCallbacks {
  onStage?: (stage: "authorizing" | "downloading" | "verifying" | "launching") => void;
  onProgress?: (fraction: number, bytesWritten: number, totalBytes: number) => void;
}

/**
 * Downloads a signed Nodus APK via a short-lived Supabase Storage URL,
 * verifies its SHA-256 checksum chunk-by-chunk, and launches the official
 * Android package installer (`ACTION_VIEW` with `content://` URI).
 *
 * Existing SQLite chats, contacts, drafts, and SecureStore sessions are
 * preserved automatically by Android when package ID & signature match.
 */
export async function downloadVerifyAndInstallApk(
  releaseId: string,
  deviceId: string | null,
  callbacks: DownloadAndInstallCallbacks = {}
): Promise<void> {
  if (Platform.OS !== "android") {
    throw new Error("APK installation is only supported on Android devices.");
  }

  callbacks.onStage?.("authorizing");
  const { versionCode } = getInstalledAndroidVersion();
  const signed = await mobileApiRequest<SignedReleaseDownloadResponse>(
    `/api/v1/app-updates/android/${releaseId}/download-url`,
    {
      method: "POST",
      body: {
        deviceId: deviceId ?? undefined,
        installedVersionCode: versionCode,
      },
      timeoutMs: 20_000,
    }
  );

  const cacheDir = FileSystem.cacheDirectory;
  if (!cacheDir) throw new Error("Cache storage directory is unavailable.");
  const destUri = `${cacheDir}nodus-update-${signed.versionCode}.apk`;

  // Clean up any stale partial download for the same version
  await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});

  callbacks.onStage?.("downloading");
  const downloadResumable = FileSystem.createDownloadResumable(
    signed.signedDownloadUrl,
    destUri,
    {},
    (progress) => {
      const total = progress.totalBytesExpectedToWrite || signed.fileSizeBytes || 1;
      const frac = Math.min(1, Math.max(0, progress.totalBytesWritten / total));
      callbacks.onProgress?.(frac, progress.totalBytesWritten, total);
    }
  );

  const result = await downloadResumable.downloadAsync();
  if (!result || result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});
    const msg = `APK download failed (HTTP ${result?.status ?? "unknown"}).`;
    await reportInstallTelemetry(releaseId, "install_error", { deviceId, errorMessage: msg });
    throw new Error(msg);
  }

  await reportInstallTelemetry(releaseId, "downloaded", { deviceId });

  if (signed.sha256Hex) {
    callbacks.onStage?.("verifying");
    const actualSha256 = await computeFileSha256Hex(
      result.uri,
      signed.fileSizeBytes,
      (frac) => callbacks.onProgress?.(frac, 0, signed.fileSizeBytes)
    );
    if (actualSha256.toLowerCase() !== signed.sha256Hex.toLowerCase()) {
      await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});
      const msg = "Security check failed: downloaded APK SHA-256 checksum does not match server record.";
      await reportInstallTelemetry(releaseId, "checksum_failed", { deviceId, errorMessage: msg });
      throw new Error(msg);
    }
  }

  callbacks.onStage?.("launching");
  try {
    const contentUri = await FileSystem.getContentUriAsync(result.uri);
    await reportInstallTelemetry(releaseId, "installer_launched", { deviceId });
    await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
      data: contentUri,
      flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
      type: "application/vnd.android.package-archive",
    });
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Could not open Android package installer. Allow 'Install unknown apps' for Nodus in Android Settings.";
    await reportInstallTelemetry(releaseId, "install_error", { deviceId, errorMessage: msg });
    throw new Error(msg);
  }
}
