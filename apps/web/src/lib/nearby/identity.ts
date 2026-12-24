import { formatSafetyFingerprint, sha256Hex } from "@nodus/protocol";

export interface DeviceIdentityBundle {
  publicKeySpki: string;
  safetyFingerprint: string;
}

const IDENTITY_STORAGE_KEY = "nodus_device_ecdsa_spki_v1";

function arrayBufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Generates or retrieves the device's ECDSA P-256 pairing identity fingerprint.
 * Uses standard WebCrypto (zero custom crypto). Private key material is NEVER
 * transmitted to the server or included in QR codes.
 *
 * NOTE: Full Signal Double Ratchet E2EE across all chats lands in Phases 5–6;
 * this authenticates paired browser identities during WebRTC pairing.
 */
export async function getOrCreateDeviceIdentity(
  deviceId: string
): Promise<DeviceIdentityBundle> {
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    const fallbackDigest = await sha256Hex(`nodus-device:${deviceId}`);
    return {
      publicKeySpki: "",
      safetyFingerprint: formatSafetyFingerprint(fallbackDigest),
    };
  }

  const cached = window.localStorage.getItem(`${IDENTITY_STORAGE_KEY}_${deviceId}`);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as DeviceIdentityBundle;
      if (parsed.publicKeySpki && parsed.safetyFingerprint) {
        return parsed;
      }
    } catch {
      // Regenerate cleanly if corrupted
    }
  }

  const keyPair = await window.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false, // non-extractable private key!
    ["sign", "verify"]
  );
  const spki = await window.crypto.subtle.exportKey("spki", keyPair.publicKey);
  const publicKeySpki = arrayBufferToBase64Url(spki);
  const digest = await sha256Hex(publicKeySpki);
  const bundle: DeviceIdentityBundle = {
    publicKeySpki,
    safetyFingerprint: formatSafetyFingerprint(digest),
  };

  try {
    window.localStorage.setItem(
      `${IDENTITY_STORAGE_KEY}_${deviceId}`,
      JSON.stringify(bundle)
    );
  } catch {
    // Non-fatal if storage restricted
  }

  return bundle;
}
