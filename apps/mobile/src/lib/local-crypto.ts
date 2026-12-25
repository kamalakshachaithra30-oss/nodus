import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

interface NativeCryptoBridge {
  encryptSensitiveText?(plaintext: string): Promise<string>;
  decryptSensitiveText?(payload: string): Promise<string>;
}

function getNativeCrypto(): NativeCryptoBridge | null {
  if (Platform.OS !== "android") return null;
  try {
    return requireOptionalNativeModule("NodusNearby") as NativeCryptoBridge | null;
  } catch {
    return null;
  }
}

export function isKeystoreAesAvailable(): boolean {
  return Boolean(getNativeCrypto()?.encryptSensitiveText);
}

/**
 * Encrypts sensitive UTF-8 text using hardware/TEE-backed Android Keystore
 * AES-256-GCM. Returns `null` if the native Keystore module is unavailable.
 */
export async function encryptWithKeystore(plaintext: string): Promise<string | null> {
  const mod = getNativeCrypto();
  if (!mod?.encryptSensitiveText) return null;
  try {
    return await mod.encryptSensitiveText(plaintext);
  } catch {
    return null;
  }
}

export async function decryptWithKeystore(payload: string): Promise<string | null> {
  const mod = getNativeCrypto();
  if (!mod?.decryptSensitiveText) return null;
  try {
    return await mod.decryptSensitiveText(payload);
  } catch {
    return null;
  }
}

export interface LocalSecurityPosture {
  sessionStorage: string;
  keystoreAesGcm: boolean;
  androidBackupExcluded: boolean;
  sqliteFileEncrypted: boolean;
  sqliteFileEncryptionNote: string;
}

/**
 * Honest runtime security capability summary — never overclaims SQLCipher
 * when running standard `expo-sqlite`.
 */
export function getLocalSecurityPosture(): LocalSecurityPosture {
  return {
    sessionStorage: "Expo SecureStore (Keystore / Keychain)",
    keystoreAesGcm: isKeystoreAesAvailable(),
    androidBackupExcluded: Platform.OS === "android",
    sqliteFileEncrypted: false,
    sqliteFileEncryptionNote:
      "Standard expo-sqlite v15 is NOT compiled with SQLCipher in this build. Database tables are isolated by owner_user_id and excluded from Android Auto Backup. Full DB file-header encryption requires migrating to a native SQLCipher build.",
  };
}
