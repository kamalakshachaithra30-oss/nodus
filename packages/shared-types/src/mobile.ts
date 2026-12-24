import { z } from "zod";

// -----------------------------------------------------------------------------
// Phase 5: Mobile Push Notifications & Native Device Capabilities
// -----------------------------------------------------------------------------

export const PushProviderSchema = z.enum(["expo", "fcm", "apns"]);
export type PushProvider = z.infer<typeof PushProviderSchema>;

export const RegisterPushTokenSchema = z.object({
  deviceId: z.string().uuid(),
  provider: PushProviderSchema,
  token: z.string().trim().min(16).max(512),
  appVersion: z.string().trim().max(32).default("0.5.0"),
});
export type RegisterPushTokenInput = z.infer<typeof RegisterPushTokenSchema>;

export interface PushTokenRecord {
  id: string;
  userId: string;
  deviceId: string;
  provider: PushProvider;
  tokenPreview: string; // Never leak full push tokens in list responses
  appVersion: string;
  enabled: boolean;
  updatedAt: string;
}

/**
 * Privacy-preserving push notification payload contract.
 * Never includes decrypted message bodies unless explicit preview is opted in.
 */
export interface NodusPushPayload {
  type: "message" | "contact_request" | "pairing_request" | "security_alert";
  conversationId?: string;
  messageId?: string;
  senderDisplayName?: string;
  previewText?: string | null;
  deepLink: string;
}
