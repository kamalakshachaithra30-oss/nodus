import { requireOptionalNativeModule } from "expo-modules-core";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export interface NotificationPrivacyPrefs {
  showPreviews: boolean;
  senderNameOnly: boolean;
  hideLockScreenContent: boolean;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  groupNotificationsEnabled: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrivacyPrefs = {
  showPreviews: true,
  senderNameOnly: false,
  hideLockScreenContent: true,
  soundEnabled: true,
  vibrationEnabled: true,
  groupNotificationsEnabled: true,
};

const STORAGE_KEY = "nodus_notification_privacy_prefs_v1";

interface NativeNotifBridge {
  syncNotificationPrefs?(
    showPreviews: boolean,
    senderNameOnly: boolean,
    hideLockScreenContent: boolean,
    soundEnabled: boolean,
    vibrationEnabled: boolean,
    groupNotificationsEnabled: boolean
  ): Promise<boolean>;
}

let cachedPrefs: NotificationPrivacyPrefs = { ...DEFAULT_NOTIFICATION_PREFS };
let loaded = false;

function getNativeBridge(): NativeNotifBridge | null {
  if (Platform.OS !== "android") return null;
  try {
    return requireOptionalNativeModule("NodusNearby") as NativeNotifBridge | null;
  } catch {
    return null;
  }
}

function pushPrefsToNative(prefs: NotificationPrivacyPrefs): void {
  const mod = getNativeBridge();
  void mod
    ?.syncNotificationPrefs?.(
      prefs.showPreviews,
      prefs.senderNameOnly,
      prefs.hideLockScreenContent,
      prefs.soundEnabled,
      prefs.vibrationEnabled,
      prefs.groupNotificationsEnabled
    )
    ?.catch(() => {});
}

export async function loadNotificationPrefs(): Promise<NotificationPrivacyPrefs> {
  if (loaded) return cachedPrefs;
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationPrivacyPrefs>;
      cachedPrefs = {
        showPreviews: parsed.showPreviews ?? DEFAULT_NOTIFICATION_PREFS.showPreviews,
        senderNameOnly: parsed.senderNameOnly ?? DEFAULT_NOTIFICATION_PREFS.senderNameOnly,
        hideLockScreenContent:
          parsed.hideLockScreenContent ?? DEFAULT_NOTIFICATION_PREFS.hideLockScreenContent,
        soundEnabled: parsed.soundEnabled ?? DEFAULT_NOTIFICATION_PREFS.soundEnabled,
        vibrationEnabled: parsed.vibrationEnabled ?? DEFAULT_NOTIFICATION_PREFS.vibrationEnabled,
        groupNotificationsEnabled:
          parsed.groupNotificationsEnabled ?? DEFAULT_NOTIFICATION_PREFS.groupNotificationsEnabled,
      };
    }
  } catch {
    cachedPrefs = { ...DEFAULT_NOTIFICATION_PREFS };
  }
  loaded = true;
  pushPrefsToNative(cachedPrefs);
  return cachedPrefs;
}

export function getCachedNotificationPrefs(): NotificationPrivacyPrefs {
  return cachedPrefs;
}

export async function saveNotificationPrefs(
  patch: Partial<NotificationPrivacyPrefs>
): Promise<NotificationPrivacyPrefs> {
  const current = await loadNotificationPrefs();
  const next: NotificationPrivacyPrefs = { ...current, ...patch };
  cachedPrefs = next;
  loaded = true;
  pushPrefsToNative(next);
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal
  }
  return next;
}

export function formatNotificationPreview(
  params: { title: string; body: string },
  prefs: Pick<NotificationPrivacyPrefs, "showPreviews" | "senderNameOnly">
): { title: string; body: string } {
  if (!prefs.showPreviews || prefs.senderNameOnly) {
    return { title: params.title, body: "New message" };
  }
  return { title: params.title, body: params.body || "New message" };
}
