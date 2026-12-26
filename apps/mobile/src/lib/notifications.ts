import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo-modules-core";
import * as Notifications from "expo-notifications";
import { AppState, Linking, Platform } from "react-native";
import { mobileApiRequest } from "./api-client";
import { MOBILE_CONFIG } from "./config";
import { claimMessageNotificationSlot } from "./db/sqlite";
import {
  formatNotificationPreview,
  getCachedNotificationPrefs,
  loadNotificationPrefs,
} from "./notification-prefs";

interface NativeNotifHelper {
  setActiveConversationNative?(conversationId: string | null): Promise<boolean>;
  setAppForegroundNative?(inForeground: boolean): Promise<boolean>;
  claimMessageNotifiedNative?(messageId: string): Promise<boolean>;
  dismissNativeConversationNotifications?(conversationId: string): Promise<boolean>;
  dismissNativeCallNotification?(callId: string): Promise<boolean>;
  openNotificationSettings?(): Promise<boolean>;
  getPendingNativeReplies?(): Promise<string>;
  clearPendingNativeReplies?(): Promise<boolean>;
}

let cachedNativeNotif: NativeNotifHelper | null | undefined;
function getNativeNotif(): NativeNotifHelper | null {
  if (Platform.OS !== "android") return null;
  if (cachedNativeNotif === undefined) {
    try {
      cachedNativeNotif = requireOptionalNativeModule("NodusNearby") as NativeNotifHelper | null;
    } catch {
      cachedNativeNotif = null;
    }
  }
  return cachedNativeNotif;
}

let activeConversationId: string | null = null;
const inMemoryNotifiedIds = new Set<string>();
const handledResponseKeys = new Set<string>();

export function setActiveNotificationConversation(conversationId: string | null): void {
  activeConversationId = conversationId;
  void getNativeNotif()?.setActiveConversationNative?.(conversationId)?.catch(() => {});
}

export function setAppForegroundNotificationState(inForeground: boolean): void {
  const mod = getNativeNotif();
  void mod?.setAppForegroundNative?.(inForeground)?.catch(() => {});
  if (!inForeground) {
    void mod?.setActiveConversationNative?.(null)?.catch(() => {});
  } else if (activeConversationId) {
    void mod?.setActiveConversationNative?.(activeConversationId)?.catch(() => {});
  }
}

/**
 * Prevents duplicate navigation/action handling when the same notification tap
 * arrives via both cold-start `getLastNotificationResponseAsync()` and live listener.
 */
export function claimNotificationResponseKey(key: string): boolean {
  if (!key) return true;
  if (handledResponseKeys.has(key)) return false;
  handledResponseKeys.add(key);
  if (handledResponseKeys.size > 200) {
    const first = handledResponseKeys.values().next().value;
    if (first) handledResponseKeys.delete(first);
  }
  return true;
}

export interface PendingNativeReply {
  conversationId: string;
  body: string;
  clientMsgId: string;
  createdAt: string;
}

export async function consumePendingNativeReplies(): Promise<PendingNativeReply[]> {
  const mod = getNativeNotif();
  if (!mod?.getPendingNativeReplies) return [];
  try {
    const raw = await mod.getPendingNativeReplies();
    const parsed = JSON.parse(raw) as PendingNativeReply[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      await mod.clearPendingNativeReplies?.();
      return parsed.filter((r) => r.conversationId && r.body && r.clientMsgId);
    }
  } catch {
    // Non-fatal
  }
  return [];
}

export async function openSystemNotificationSettings(): Promise<void> {
  const mod = getNativeNotif();
  if (mod?.openNotificationSettings) {
    await mod.openNotificationSettings().catch(() => {});
    return;
  }
  await Linking.openSettings().catch(() => {});
}

/**
 * Keeps the OS app icon badge synchronized with the true unread count
 * (never negative).
 */
export async function updateAppBadgeCount(totalUnread: number): Promise<void> {
  const safe = Math.max(0, Math.floor(totalUnread));
  try {
    await Notifications.setBadgeCountAsync(safe);
  } catch {
    // Non-fatal on launchers that do not expose numeric badges
  }
}

function rememberNotifiedInMemory(key: string): boolean {
  if (inMemoryNotifiedIds.has(key)) return false;
  inMemoryNotifiedIds.add(key);
  if (inMemoryNotifiedIds.size > 500) {
    const first = inMemoryNotifiedIds.values().next().value;
    if (first) inMemoryNotifiedIds.delete(first);
  }
  return true;
}

/**
 * Atomically claims a notification slot for an incoming or missed call across
 * JS Socket.IO, Expo Push, and native Kotlin `NodusFcmService` so a single call
 * NEVER displays double incoming or double missed call notifications.
 */
export async function claimCallNotificationSlot(
  kind: "call_invite" | "call_missed",
  callId: string
): Promise<boolean> {
  if (!callId) return true;
  const dedupKey = `${kind}:${callId}`;
  if (!rememberNotifiedInMemory(dedupKey)) return false;
  const nativeMod = getNativeNotif();
  if (nativeMod?.claimMessageNotifiedNative) {
    const claimed = await nativeMod.claimMessageNotifiedNative(dedupKey).catch(() => true);
    if (!claimed) return false;
  }
  return true;
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data as
      | { type?: string; conversationId?: string; messageId?: string; callId?: string }
      | undefined;

    // Suppress banner/sound if the user is actively viewing this exact conversation
    if (
      data?.type === "message" &&
      data.conversationId &&
      activeConversationId === data.conversationId &&
      AppState.currentState === "active"
    ) {
      return {
        shouldShowAlert: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }

    // Deduplicate remote FCM + Expo + local Socket.IO call notifications by callId
    if ((data?.type === "call_invite" || data?.type === "call_missed") && data.callId) {
      const identifier = notification.request.identifier;
      // Local scheduled call notifications already claimed their slot before scheduling
      if (!identifier.startsWith("call:") && !identifier.startsWith("missed:")) {
        const claimed = await claimCallNotificationSlot(data.type, data.callId);
        if (!claimed) {
          return {
            shouldShowAlert: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }
      }
    }

    // Deduplicate remote FCM + Expo + local Socket.IO notifications sharing the same messageId
    if (data?.type === "message" && data.messageId) {
      const identifier = notification.request.identifier;
      // Local scheduled notifications use deterministic id "msg:<id>" and were already claimed
      if (!identifier.startsWith("msg:")) {
        if (!rememberNotifiedInMemory(data.messageId)) {
          return {
            shouldShowAlert: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }
        const nativeMod = getNativeNotif();
        if (nativeMod?.claimMessageNotifiedNative) {
          const claimedNative = await nativeMod
            .claimMessageNotifiedNative(data.messageId)
            .catch(() => true);
          if (!claimedNative) {
            return {
              shouldShowAlert: false,
              shouldPlaySound: false,
              shouldSetBadge: false,
            };
          }
        }
      }
    }

    const prefs = getCachedNotificationPrefs();
    return {
      shouldShowAlert: true,
      shouldPlaySound: prefs.soundEnabled,
      shouldSetBadge: true,
    };
  },
});

/**
 * Records that an incoming remote push notification for `messageId` has already
 * been received by this device, preventing Socket.IO or delta sync from posting
 * a duplicate local notification.
 */
export async function markRemoteNotificationReceived(
  ownerUserId: string,
  messageId: string,
  conversationId: string
): Promise<void> {
  rememberNotifiedInMemory(messageId);
  void getNativeNotif()?.claimMessageNotifiedNative?.(messageId)?.catch(() => {});
  await claimMessageNotificationSlot(ownerUserId, messageId, conversationId).catch(() => {});
}

/**
 * Clears all presented notifications (both Expo & native Kotlin grouped alerts
 * + summary) belonging to a conversation when the user opens or reads it.
 */
export async function dismissConversationNotifications(conversationId: string): Promise<void> {
  try {
    void getNativeNotif()?.dismissNativeConversationNotifications?.(conversationId)?.catch(() => {});
    const presented = await Notifications.getPresentedNotificationsAsync();
    const toDismiss = presented.filter((n) => {
      const data = n.request.content.data as { conversationId?: string; type?: string } | undefined;
      return data?.type === "message" && data.conversationId === conversationId;
    });
    await Promise.all(
      toDismiss.map((n) =>
        Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
      )
    );
  } catch {
    // Non-fatal on unsupported platforms
  }
}

let channelsReady = false;

/**
 * Ensures Android notification channels and interactive categories are configured.
 */
export async function ensureNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android" || channelsReady) return;
  try {
    await loadNotificationPrefs();
    await Notifications.setNotificationChannelAsync("nodus_messages", {
      name: "Messages",
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 200, 100, 200],
      sound: "default",
    });
    await Notifications.setNotificationChannelAsync("nodus_groups", {
      name: "Group Messages",
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 200, 100, 200],
      sound: "default",
    });
    await Notifications.setNotificationChannelAsync("nodus_calls", {
      name: "Voice & Video Calls",
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 500, 300, 500],
      sound: "default",
    });
    await Notifications.setNotificationChannelAsync("nodus_updates", {
      name: "App Updates",
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 200, 100, 200],
      sound: "default",
    });
    await Notifications.setNotificationCategoryAsync("nodus_message_actions", [
      {
        identifier: "reply_message",
        buttonTitle: "Reply",
        textInput: { submitButtonTitle: "Send", placeholder: "Reply..." },
        options: { opensAppToForeground: false },
      },
      {
        identifier: "mark_read",
        buttonTitle: "Mark as Read",
        options: { opensAppToForeground: false },
      },
    ]);
    await Notifications.setNotificationCategoryAsync("nodus_call_invite", [
      {
        identifier: "accept_call",
        buttonTitle: "Answer",
        options: { opensAppToForeground: true },
      },
      {
        identifier: "decline_call",
        buttonTitle: "Decline",
        options: { isDestructive: true, opensAppToForeground: false },
      },
    ]);
    channelsReady = true;
  } catch {
    // Non-fatal
  }
}

export async function dismissCallNotification(callId: string): Promise<void> {
  try {
    void getNativeNotif()?.dismissNativeCallNotification?.(callId)?.catch(() => {});
    await Notifications.dismissNotificationAsync(`call:${callId}`).catch(() => {});
  } catch {
    // Non-fatal
  }
}

export async function ensureNotificationPermissionsAndChannels(): Promise<boolean> {
  try {
    await ensureNotificationChannels();
    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    return finalStatus === "granted";
  } catch {
    return false;
  }
}

async function hasNotificationPermissionQuietly(): Promise<boolean> {
  try {
    await ensureNotificationChannels();
    const { status } = await Notifications.getPermissionsAsync();
    return status === "granted";
  } catch {
    return false;
  }
}

/**
 * Shows an immediate local notification when a new message arrives on the mobile
 * app (foreground on another screen or backgrounded while the socket is alive).
 * Deduplicates by `messageId` across FCM, Socket.IO, and delta sync using BOTH
 * an in-memory set, SQLite `notified_messages`, and a deterministic notification
 * identifier (`msg:<messageId>`).
 */
export async function showIncomingMessageNotification(params: {
  ownerUserId?: string;
  messageId?: string;
  conversationId: string;
  senderName: string;
  body: string;
  isGroup?: boolean;
}): Promise<void> {
  try {
    if (
      params.conversationId &&
      activeConversationId === params.conversationId &&
      AppState.currentState === "active"
    ) {
      return;
    }

    const prefs = await loadNotificationPrefs();
    if (params.isGroup && !prefs.groupNotificationsEnabled) {
      return;
    }

    if (params.messageId) {
      if (!rememberNotifiedInMemory(params.messageId)) {
        return;
      }
      const nativeMod = getNativeNotif();
      if (nativeMod?.claimMessageNotifiedNative) {
        const claimedNative = await nativeMod.claimMessageNotifiedNative(params.messageId).catch(() => true);
        if (!claimedNative) return;
      }
      if (params.ownerUserId) {
        const claimed = await claimMessageNotificationSlot(
          params.ownerUserId,
          params.messageId,
          params.conversationId
        ).catch(() => true);
        if (!claimed) return;
      }
    }

    const granted = await hasNotificationPermissionQuietly();
    if (!granted) return;

    const formatted = formatNotificationPreview(
      { title: params.senderName, body: params.body },
      prefs
    );

    await Notifications.scheduleNotificationAsync({
      ...(params.messageId ? { identifier: `msg:${params.messageId}` } : {}),
      content: {
        title: formatted.title,
        body: formatted.body,
        sound: prefs.soundEnabled ? "default" : undefined,
        categoryIdentifier: "nodus_message_actions",
        data: {
          type: "message",
          ...(params.messageId ? { messageId: params.messageId } : {}),
          conversationId: params.conversationId,
          isGroup: params.isGroup ? "1" : "0",
          title: params.senderName,
        },
        ...(Platform.OS === "android"
          ? { channelId: params.isGroup ? "nodus_groups" : "nodus_messages" }
          : { threadIdentifier: params.conversationId }),
      },
      trigger: null,
    });
  } catch {
    // Non-fatal if OS blocks notification scheduling
  }
}

export async function showAppUpdateNotification(params: {
  versionName: string;
  versionCode: number;
  fileSizeBytes: number;
  mandatory: boolean;
}): Promise<void> {
  try {
    const granted = await hasNotificationPermissionQuietly();
    if (!granted) return;
    const sizeMb = (params.fileSizeBytes / (1024 * 1024)).toFixed(1);
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `Nodus v${params.versionName} Available`,
        body: params.mandatory
          ? `Mandatory update (${sizeMb} MB). Tap to download and install.`
          : `New update ready (${sizeMb} MB). Tap to update your app.`,
        sound: "default",
        data: {
          type: "app_update",
          versionName: params.versionName,
          versionCode: String(params.versionCode),
        },
        ...(Platform.OS === "android" ? { channelId: "nodus_updates" } : {}),
      },
      trigger: null,
    });
  } catch {
    // Non-fatal
  }
}

export async function sendTestLocalNotification(): Promise<boolean> {
  try {
    const granted = await ensureNotificationPermissionsAndChannels();
    if (!granted) return false;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `Nodus v${MOBILE_CONFIG.appVersion}`,
        body: "Notifications are enabled and working on this device!",
        sound: "default",
        data: { type: "test" },
        ...(Platform.OS === "android" ? { channelId: "nodus_messages" } : {}),
      },
      trigger: null,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers device push token with Nodus API (`/api/v1/devices/push-token`)
 * so Render can deliver high-priority notifications via Expo Push / FCM even
 * when the Nodus app is completely closed or swiped away.
 */
export async function registerForPushNotificationsAsync(
  accessToken: string,
  deviceId: string
): Promise<string | null> {
  const granted = await ensureNotificationPermissionsAndChannels();
  if (!granted) return null;

  let registeredToken: string | null = null;

  // 1. Direct native FCM token (works with google-services.json — zero EAS account required!)
  if (Platform.OS === "android") {
    try {
      const nativeResp = await Notifications.getDevicePushTokenAsync();
      const fcmToken = typeof nativeResp.data === "string" ? nativeResp.data : null;
      if (fcmToken) {
        await mobileApiRequest("/api/v1/devices/push-token", {
          method: "POST",
          token: accessToken,
          deviceId,
          body: {
            deviceId,
            provider: "fcm",
            token: fcmToken,
            appVersion: MOBILE_CONFIG.appVersion,
          },
        });
        registeredToken = fcmToken;
      }
    } catch {
      // Ignore if Google Play Services is unavailable
    }
  }

  // 2. Register Expo push token ONLY if native FCM token was not registered
  // (prevents duplicate FCM + Expo pushes to the exact same Android device!)
  if (!registeredToken) {
    try {
      const projectId =
        (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas
          ?.projectId ??
        (Constants.easConfig as { projectId?: string } | undefined)?.projectId;

      if (projectId) {
        const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
        const token = tokenResp.data;
        if (token) {
          await mobileApiRequest("/api/v1/devices/push-token", {
            method: "POST",
            token: accessToken,
            deviceId,
            body: {
              deviceId,
              provider: "expo",
              token,
              appVersion: MOBILE_CONFIG.appVersion,
            },
          });
          registeredToken = token;
        }
      }
    } catch {
      // Gracefully ignore when remote EAS projectId is not configured
    }
  }

  return registeredToken;
}

export async function unregisterPushTokenAsync(
  accessToken: string,
  deviceId: string
): Promise<void> {
  try {
    await mobileApiRequest(`/api/v1/devices/push-token/${deviceId}`, {
      method: "DELETE",
      token: accessToken,
      deviceId,
    });
  } catch {
    // Non-blocking on logout
  }
}
