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

/**
 * Registers device push token with Nodus API (`/api/v1/devices/push-token`).
 * Respects privacy: push payloads carry deep-link IDs only — never plaintext
 * message bodies unless explicitly opted in.
 */
export async function registerForPushNotificationsAsync(
  accessToken: string,
  deviceId: string
): Promise<string | null> {
  const granted = await ensureNotificationPermissionsAndChannels();
  if (!granted) return null;

  try {
    const tokenResp = await Notifications.getExpoPushTokenAsync();
    const token = tokenResp.data;
    if (!token) return null;

    await mobileApiRequest("/api/v1/devices/push-token", {
      method: "POST",
      token: accessToken,
      deviceId,
      body: {
        deviceId,
        provider: "expo",
        token,
        appVersion: "0.5.0",
      },
    });
    return token;
  } catch {
    // Gracefully ignore when remote push credentials / EAS projectId are not configured yet
    return null;
  }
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
