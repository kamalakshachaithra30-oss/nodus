import { z } from "zod";

// -----------------------------------------------------------------------------
// Phase 10: Advanced Privacy, Security, Trust & Digital Identity
// -----------------------------------------------------------------------------

export const VERIFICATION_BADGES = [
  "email_verified",
  "phone_verified",
  "passkey_registered",
  "device_verified",
  "contact_fingerprint_verified",
  "org_verified",
] as const;
export type VerificationBadge = (typeof VERIFICATION_BADGES)[number];

export const VERIFICATION_BADGE_MEANINGS: Readonly<Record<VerificationBadge, string>> = {
  email_verified: "Email mailbox control verified — does NOT establish real-world legal identity.",
  phone_verified: "Phone number control verified — does NOT establish real-world legal identity.",
  passkey_registered: "Phishing-resistant WebAuthn passkey enrolled on this account.",
  device_verified: "Device public key confirmed by another trusted device or user.",
  contact_fingerprint_verified: "Compared cryptographic key fingerprint matches — verify in person for offline identity.",
  org_verified: "Organization membership claim verified by issuer.",
};

export const CreatePasskeyChallengeSchema = z.object({
  purpose: z.enum(["register", "authenticate"]).default("register"),
  label: z.string().trim().min(1).max(60).optional(),
});

export const SetupTotpSchema = z.object({
  label: z.string().trim().min(1).max(60).default("Authenticator App"),
});

export const VerifyTotpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter a 6-digit authenticator code."),
});

export const RecordKeyVerificationSchema = z.object({
  peerUserId: z.string().uuid(),
  peerDeviceId: z.string().uuid().optional(),
  fingerprintHex: z.string().trim().min(12).max(128),
  method: z.enum(["qr_scan", "safety_number", "manual"]),
});

export const RegisterBackupMetadataSchema = z.object({
  version: z.number().int().min(1).default(1),
  kdfAlgorithm: z.enum(["argon2id", "pbkdf2-sha256"]),
  cipherAlgorithm: z.enum(["aes-256-gcm", "xchacha20-poly1305"]),
  saltBase64: z.string().min(16).max(128),
  sizeBytes: z.number().int().min(1).max(500 * 1024 * 1024),
  sha256Hex: z.string().length(64),
});

export const RequestAccountDeletionSchema = z.object({
  confirmationPhrase: z.literal("DELETE MY ACCOUNT"),
  reason: z.string().max(300).optional(),
});

export interface PasskeyRecord {
  id: string;
  userId: string;
  label: string;
  credentialIdPreview: string;
  aaguid: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface MfaMethodRecord {
  id: string;
  userId: string;
  methodType: "totp" | "passkey" | "recovery_codes";
  label: string;
  enabled: boolean;
  verifiedAt: string | null;
  createdAt: string;
}

export interface KeyVerificationRecord {
  id: string;
  userId: string;
  peerUserId: string;
  peerDeviceId: string | null;
  fingerprintHex: string;
  method: "qr_scan" | "safety_number" | "manual";
  status: "verified" | "key_changed" | "revoked";
  verifiedAt: string;
}

export interface KeyTransparencyRecord {
  seq: number;
  userId: string;
  deviceId: string | null;
  publicKeySha256: string;
  eventType: "device_registered" | "key_rotated" | "device_revoked";
  recordedAt: string;
}

export interface SecurityEventRecord {
  id: string;
  userId: string;
  eventType: string;
  riskLevel: "low" | "medium" | "high" | "critical";
  outcome: "success" | "blocked" | "failed";
  summary: string;
  createdAt: string;
}

export interface SecurityAlertRecord {
  id: string;
  userId: string;
  alertType: string;
  severity: "info" | "warning" | "high";
  message: string;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface SecurityOverviewResponse {
  statusLabel: "Protected" | "Needs attention" | "Verified";
  passkeyCount: number;
  mfaEnabled: boolean;
  recoveryCodesRemaining: number;
  activeDeviceCount: number;
  unreadAlertsCount: number;
  encryptionMatrix: Array<{
    surface: string;
    status: "protected" | "partial" | "pending";
    protocol: string;
    note: string;
  }>;
  standardsNote: string;
}

export interface DataExportJobRecord {
  id: string;
  userId: string;
  status: "pending" | "ready" | "expired";
  requestedAt: string;
  expiresAt: string;
}
