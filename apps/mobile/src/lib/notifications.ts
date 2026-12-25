import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { mobileApiRequest } from "./api-client";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

let channelsReady = false;

/**
 * Ensures Android notification channels and runtime notification permission are
 * configured regardless of whether remote Expo push credentials (EAS projectId)
 * are available yet.
 */
export async function ensureNotificationPermissionsAndChannels(): Promise<boolean> {
  try {
    if (Platform.OS === "android" && !channelsReady) {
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
      channelsReady = true;
    }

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

/**
 * Shows an immediate local notification when a new message arrives on the mobile
 * app (foreground on another screen or backgrounded while the socket is alive).
 */
export async function showIncomingMessageNotification(params: {
  conversationId: string;
  senderName: string;
  body: string;
}): Promise<void> {
  try {
    const granted = await ensureNotificationPermissionsAndChannels();
    if (!granted) return;

    await Notifications.scheduleNotificationAsync({
      content: {
        title: params.senderName,
        body: params.body,
        sound: "default",
        data: {
          type: "message",
          conversationId: params.conversationId,
          title: params.senderName,
        },
        ...(Platform.OS === "android" ? { channelId: "nodus_messages" } : {}),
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
    const granted = await ensureNotificationPermissionsAndChannels();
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
        title: "Nodus v1.2.0",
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
            appVersion: "1.2.0",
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
            appVersion: "1.2.0",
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
