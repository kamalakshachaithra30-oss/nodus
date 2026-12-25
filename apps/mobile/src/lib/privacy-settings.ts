import * as SecureStore from "expo-secure-store";
import type { Visibility } from "@nodus/shared-types";

export interface CachedPrivacySettings {
  lastSeenVisibility: Visibility;
  profilePhotoVisibility: Visibility;
  readReceiptsEnabled: boolean;
  typingIndicatorsEnabled: boolean;
}

export const DEFAULT_PRIVACY_SETTINGS: CachedPrivacySettings = {
  lastSeenVisibility: "everyone",
  profilePhotoVisibility: "everyone",
  readReceiptsEnabled: true,
  typingIndicatorsEnabled: true,
};

function keyFor(userId: string): string {
  return `nodus_privacy_prefs_${userId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

export async function loadCachedPrivacySettings(userId: string): Promise<CachedPrivacySettings> {
  try {
    const raw = await SecureStore.getItemAsync(keyFor(userId));
    if (!raw) return { ...DEFAULT_PRIVACY_SETTINGS };
    const p = JSON.parse(raw) as Partial<CachedPrivacySettings>;
    return {
      lastSeenVisibility: p.lastSeenVisibility ?? DEFAULT_PRIVACY_SETTINGS.lastSeenVisibility,
      profilePhotoVisibility:
        p.profilePhotoVisibility ?? DEFAULT_PRIVACY_SETTINGS.profilePhotoVisibility,
      readReceiptsEnabled: p.readReceiptsEnabled ?? DEFAULT_PRIVACY_SETTINGS.readReceiptsEnabled,
      typingIndicatorsEnabled:
        p.typingIndicatorsEnabled ?? DEFAULT_PRIVACY_SETTINGS.typingIndicatorsEnabled,
    };
  } catch {
    return { ...DEFAULT_PRIVACY_SETTINGS };
  }
}

export async function saveCachedPrivacySettings(
  userId: string,
  settings: CachedPrivacySettings
): Promise<void> {
  try {
    await SecureStore.setItemAsync(keyFor(userId), JSON.stringify(settings));
  } catch {
    // Non-fatal
  }
}
