import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const DEVICE_ID_KEY = "nodus_device_id_v1";
const ANON_TAG_KEY = "nodus_anon_tag_v1";

/** Returns a stable persistent device UUID stored in Keychain / EncryptedSharedPreferences. */
export async function getOrCreateMobileDeviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (existing && existing.length === 36) return existing;
  const fresh = Crypto.randomUUID();
  await SecureStore.setItemAsync(DEVICE_ID_KEY, fresh);
  return fresh;
}

export async function saveMobileDeviceId(deviceId: string): Promise<void> {
  await SecureStore.setItemAsync(DEVICE_ID_KEY, deviceId);
}

/** Generates a 12-hex-char rotating anonymous tag for nearby beacons (zero PII). */
export async function getOrRotateAnonymousTag(): Promise<string> {
  const existing = await SecureStore.getItemAsync(ANON_TAG_KEY);
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as { tag: string; expiresAtMs: number };
      if (parsed.tag && Date.now() < parsed.expiresAtMs) return parsed.tag;
    } catch {
      // regenerate
    }
  }
  const bytes = await Crypto.getRandomBytesAsync(6);
  const tag = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await SecureStore.setItemAsync(
    ANON_TAG_KEY,
    JSON.stringify({ tag, expiresAtMs: Date.now() + 15 * 60 * 1000 })
  );
  return tag;
}

export function detectMobilePlatform(): "android" | "ios" {
  return Platform.OS === "ios" ? "ios" : "android";
}

export function detectMobileDeviceName(): string {
  return Platform.OS === "ios" ? "Nodus for iPhone" : "Nodus for Android";
}
