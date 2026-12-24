// =============================================================================
// @nodus/mesh-core — Standard WebCrypto Envelope Sealing (ECDH P-256 + AES-GCM)
//
// Uses ONLY audited platform WebCrypto primitives — zero custom crypto!
// Relay nodes NEVER receive the recipient's private key and CANNOT decrypt
// sealed bundles.
//
// HONESTY NOTE: This provides per-bundle asymmetric recipient-bound sealing
// for mesh store-and-forward confidentiality. Full Signal Double Ratchet +
// forward secrecy + group MLS/Sender Keys remains a separate security milestone.
// =============================================================================

import type { MeshEncryptedPayload } from "./bundle.js";

function toBase64(bytes: Uint8Array): string {
  const g = globalThis as unknown as {
    Buffer?: { from(input: Uint8Array): { toString(enc: string): string } };
    btoa?: (s: string) => string;
  };
  if (g.Buffer) return g.Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return g.btoa!(s);
}

function fromBase64(base64: string): Uint8Array {
  const g = globalThis as unknown as {
    Buffer?: { from(input: string, enc: string): Uint8Array };
    atob?: (s: string) => string;
  };
  if (g.Buffer) {
    const b = g.Buffer.from(base64, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  const bin = g.atob!(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getCrypto(): Crypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.subtle) {
    throw new Error("WebCrypto subtle API is required for mesh envelope encryption.");
  }
  return c;
}

function copyBuf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export interface MeshEcdhKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeySpkiBase64: string;
}

export async function generateMeshKeyPair(): Promise<MeshEcdhKeyPair> {
  const crypto = getCrypto();
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveKey"]
  );
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    publicKeySpkiBase64: toBase64(new Uint8Array(spki)),
  };
}

/**
 * Seals UTF-8 plaintext for ONE recipient using an ephemeral ECDH P-256 key
 * and AES-256-GCM authenticated encryption.
 */
export async function sealMeshPayload(
  recipientPublicKeySpkiBase64: string,
  plaintextUtf8: string,
  aadContext: string
): Promise<MeshEncryptedPayload> {
  const crypto = getCrypto();
  const recipientPub = await crypto.subtle.importKey(
    "spki",
    copyBuf(fromBase64(recipientPublicKeySpkiBase64)),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey"]
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: recipientPub },
    ephemeral.privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: copyBuf(iv),
      additionalData: copyBuf(enc.encode(aadContext)),
    },
    aesKey,
    copyBuf(enc.encode(plaintextUtf8))
  );

  const ephSpki = await crypto.subtle.exportKey("spki", ephemeral.publicKey);
  return {
    algorithm: "ECDH-P256-AES-256-GCM",
    ephemeralPublicKeySpki: toBase64(new Uint8Array(ephSpki)),
    ivBase64: toBase64(iv),
    ciphertextBase64: toBase64(new Uint8Array(ciphertext)),
  };
}

/**
 * Decrypts a sealed mesh payload using the recipient's private ECDH P-256 key.
 * Fails cleanly (throws) if called by a relay or if ciphertext/AAD is tampered.
 */
export async function openMeshPayload(
  recipientPrivateKey: CryptoKey,
  encrypted: MeshEncryptedPayload,
  aadContext: string
): Promise<string> {
  if (encrypted.algorithm !== "ECDH-P256-AES-256-GCM") {
    throw new Error(`Unsupported encryption algorithm: ${encrypted.algorithm}`);
  }
  const crypto = getCrypto();
  const ephPub = await crypto.subtle.importKey(
    "spki",
    copyBuf(fromBase64(encrypted.ephemeralPublicKeySpki)),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: ephPub },
    recipientPrivateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  const plainBuffer = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: copyBuf(fromBase64(encrypted.ivBase64)),
      additionalData: copyBuf(new TextEncoder().encode(aadContext)),
    },
    aesKey,
    copyBuf(fromBase64(encrypted.ciphertextBase64))
  );
  return new TextDecoder().decode(plainBuffer);
}
