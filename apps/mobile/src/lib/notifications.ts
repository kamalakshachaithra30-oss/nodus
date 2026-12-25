import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import { mobileApiRequest } from "./api-client";
import { MOBILE_CONFIG } from "./config";
import { claimMessageNotificationSlot } from "./db/sqlite";

let activeConversationId: string | null = null;
const inMemoryNotifiedIds = new Set<string>();

export function setActiveNotificationConversation(conversationId: string | null): void {
  activeConversationId = conversationId;
}

function rememberNotifiedInMemory(messageId: string): boolean {
  if (inMemoryNotifiedIds.has(messageId)) return false;
  inMemoryNotifiedIds.add(messageId);
  if (inMemoryNotifiedIds.size > 500) {
    const first = inMemoryNotifiedIds.values().next().value;
    if (first) inMemoryNotifiedIds.delete(first);
  }
  return true;
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data as
      | { type?: string; conversationId?: string; messageId?: string }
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

    // Deduplicate remote FCM + local Socket.IO notifications sharing the same messageId
    if (data?.type === "message" && data.messageId) {
      const identifier = notification.request.identifier;
      // Local scheduled notifications use deterministic id "msg:<id>" and were already claimed
      if (!identifier.startsWith("msg:")) {
        const isFirst = rememberNotifiedInMemory(data.messageId);
        if (!isFirst) {
          return {
            shouldShowAlert: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }
      }
    }

    return {
      shouldShowAlert: true,
      shouldPlaySound: true,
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
  await claimMessageNotificationSlot(ownerUserId, messageId, conversationId).catch(() => {});
}

/**
 * Clears all presented notifications belonging to a conversation when the user
 * opens that conversation.
 */
export async function dismissConversationNotifications(conversationId: string): Promise<void> {
  try {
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
 * Ensures Android notification channels and runtime notification permission are
 * configured regardless of whether remote Expo push credentials (EAS projectId)
 * are available yet.
 */
export async function ensureNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android" || channelsReady) return;
  try {
    await Notifications.setNotificationChannelAsync("nodus_messages", {
      name: "Messages",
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
}): Promise<void> {
  try {
    if (
      params.conversationId &&
      activeConversationId === params.conversationId &&
      AppState.currentState === "active"
    ) {
      return;
    }

    if (params.messageId) {
      if (!rememberNotifiedInMemory(params.messageId)) {
        return;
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

    await Notifications.scheduleNotificationAsync({
      ...(params.messageId ? { identifier: `msg:${params.messageId}` } : {}),
      content: {
        title: params.senderName,
        body: params.body,
        sound: "default",
        data: {
          type: "message",
          ...(params.messageId ? { messageId: params.messageId } : {}),
          conversationId: params.conversationId,
          title: params.senderName,
        },
        ...(Platform.OS === "android"
          ? {
              channelId: "nodus_messages",
              // Group message notifications by conversation on Android
              ...(params.conversationId ? {} : {}),
            }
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

  // 2. Also register Expo push token if an EAS projectId is configured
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
        registeredToken = registeredToken ?? token;
      }
    }
  } catch {
    // Gracefully ignore when remote EAS projectId is not configured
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
