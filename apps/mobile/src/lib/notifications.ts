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

/**
 * Registers device push token with Nodus API (`/api/v1/devices/push-token`).
 * Respects privacy: push payloads carry deep-link IDs only — never plaintext
 * message bodies unless explicitly opted in.
 */
export async function registerForPushNotificationsAsync(
  accessToken: string,
  deviceId: string
): Promise<string | null> {
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("nodus_messages", {
        name: "Messages",
        importance: Notifications.AndroidImportance.HIGH,
      });
    }

    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== "granted") return null;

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
    // Gracefully ignore when push credentials / projectId are not configured yet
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
