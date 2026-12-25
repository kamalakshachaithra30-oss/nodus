import { z } from "zod";

// -----------------------------------------------------------------------------
// API Envelope & Error Codes
// -----------------------------------------------------------------------------
export const ApiErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
  "AUTH_NOT_CONFIGURED",
]);

export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export interface ApiMeta {
  requestId: string;
  cursor?: string | null;
  hasMore?: boolean;
}

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiFailure {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    requestId: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

// -----------------------------------------------------------------------------
// Theme & Accent Tokens (matches DESIGN_SYSTEM.md)
// -----------------------------------------------------------------------------
export const THEME_MODES = ["dark", "light", "system"] as const;
export const ThemeModeSchema = z.enum(THEME_MODES);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const ACCENT_COLORS = [
  "cobalt",
  "violet",
  "cyan",
  "emerald",
  "amber",
  "rose",
] as const;
export const AccentColorSchema = z.enum(ACCENT_COLORS);
export type AccentColor = z.infer<typeof AccentColorSchema>;

export const VISIBILITY_OPTIONS = ["everyone", "contacts", "nobody"] as const;
export const VisibilitySchema = z.enum(VISIBILITY_OPTIONS);
export type Visibility = z.infer<typeof VisibilitySchema>;

export const PLATFORM_ROLES = ["user", "moderator", "admin"] as const;
export const PlatformRoleSchema = z.enum(PLATFORM_ROLES);
export type PlatformRole = z.infer<typeof PlatformRoleSchema>;

export const ACCOUNT_STATUSES = ["active", "deactivated", "suspended"] as const;
export const AccountStatusSchema = z.enum(ACCOUNT_STATUSES);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const DEVICE_PLATFORMS = ["web", "pwa", "android", "ios", "desktop"] as const;
export const DevicePlatformSchema = z.enum(DEVICE_PLATFORMS);
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

// -----------------------------------------------------------------------------
// Username & Profile Validation
// -----------------------------------------------------------------------------
export const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "nodus",
  "support",
  "help",
  "system",
  "security",
  "moderator",
  "official",
  "api",
  "app",
  "auth",
  "login",
  "register",
  "settings",
  "profile",
  "chats",
  "contacts",
  "groups",
  "spaces",
  "null",
  "undefined",
]);

export const UsernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters.")
  .max(30, "Username must be at most 30 characters.")
  .regex(
    /^[a-zA-Z0-9_]+$/,
    "Username may contain only letters, numbers, and underscores."
  )
  .transform((v) => v.toLowerCase())
  .refine((v) => !RESERVED_USERNAMES.has(v), {
    message: "This username is reserved.",
  });

export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1, "Display name is required.")
  .max(64, "Display name must be at most 64 characters.");

export const BioSchema = z
  .string()
  .max(280, "About section must be at most 280 characters.");

export const StatusTextSchema = z
  .string()
  .max(120, "Status must be at most 120 characters.");

export interface Profile {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  bio: string;
  statusText: string;
  avatarUrl: string | null;
  role: PlatformRole;
  accountStatus: AccountStatus;
  isDiscoverable: boolean;
  isSuspended: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicProfile {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  statusText: string;
  avatarUrl: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export const UpdateProfileSchema = z
  .object({
    username: UsernameSchema.optional(),
    displayName: DisplayNameSchema.optional(),
    bio: BioSchema.optional(),
    statusText: StatusTextSchema.optional(),
    isDiscoverable: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update.",
  });

export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>;

// -----------------------------------------------------------------------------
// User Settings
// -----------------------------------------------------------------------------
export const NotificationPrefsSchema = z.object({
  messages: z.boolean(),
  mentions: z.boolean(),
  security: z.boolean(),
  sound: z.boolean(),
});

export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

export interface UserSettings {
  userId: string;
  theme: ThemeMode;
  accentColor: AccentColor;
  reducedMotion: boolean;
  lastSeenVisibility: Visibility;
  profilePhotoVisibility: Visibility;
  readReceiptsEnabled: boolean;
  typingIndicatorsEnabled: boolean;
  allowNearbyDiscovery: boolean;
  allowMeshRelay: boolean;
  relayMaxStorageMb: number;
  relayMaxBandwidthMbDay: number;
  aiExternalConsent: boolean;
  notificationPrefs: NotificationPrefs;
  updatedAt: string;
}

export const UpdateSettingsSchema = z
  .object({
    theme: ThemeModeSchema.optional(),
    accentColor: AccentColorSchema.optional(),
    reducedMotion: z.boolean().optional(),
    lastSeenVisibility: VisibilitySchema.optional(),
    profilePhotoVisibility: VisibilitySchema.optional(),
    readReceiptsEnabled: z.boolean().optional(),
    typingIndicatorsEnabled: z.boolean().optional(),
    allowNearbyDiscovery: z.boolean().optional(),
    allowMeshRelay: z.boolean().optional(),
    relayMaxStorageMb: z.number().int().min(0).max(500).optional(),
    relayMaxBandwidthMbDay: z.number().int().min(0).max(1024).optional(),
    aiExternalConsent: z.boolean().optional(),
    notificationPrefs: NotificationPrefsSchema.partial().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one setting to update.",
  });

export type UpdateSettingsInput = z.infer<typeof UpdateSettingsSchema>;

// -----------------------------------------------------------------------------
// Devices & Sessions
// -----------------------------------------------------------------------------
export interface DeviceCapabilities {
  webrtc: boolean;
  indexeddb: boolean;
  nearbyNative: boolean;
  meshRelay: boolean;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  deviceName: string;
  platform: DevicePlatform;
  appVersion: string;
  capabilities: DeviceCapabilities;
  lastActiveAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface DeviceSessionRecord {
  id: string;
  userId: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  ipPrefix: string | null;
  userAgent: string | null;
  expiresAt: string;
  lastSeenAt: string;
  createdAt: string;
  revokedAt: string | null;
  isCurrent: boolean;
}

export const BootstrapAuthSchema = z.object({
  deviceId: z.string().uuid().optional(),
  deviceName: z.string().trim().min(1).max(120).default("Web Browser"),
  platform: DevicePlatformSchema.default("web"),
  appVersion: z.string().trim().max(32).default("0.1.0"),
  preferredUsername: UsernameSchema.optional(),
  preferredDisplayName: DisplayNameSchema.optional(),
  capabilities: z
    .object({
      webrtc: z.boolean().default(true),
      indexeddb: z.boolean().default(true),
      nearbyNative: z.boolean().default(false),
      meshRelay: z.boolean().default(false),
    })
    .optional(),
});

export type BootstrapAuthInput = z.infer<typeof BootstrapAuthSchema>;

// -----------------------------------------------------------------------------
// Auth Form Schemas (shared between web forms & tests)
// -----------------------------------------------------------------------------
export const EmailSchema = z
  .string()
  .trim()
  .min(1, "Email is required.")
  .email("Enter a valid email address.");

export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(128, "Password is too long.")
  .regex(/[a-z]/, "Include at least one lowercase letter.")
  .regex(/[A-Z]/, "Include at least one uppercase letter.")
  .regex(/[0-9]/, "Include at least one number.");

export const LoginFormSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, "Password is required."),
});

export const RegisterFormSchema = z
  .object({
    displayName: DisplayNameSchema,
    username: UsernameSchema,
    email: EmailSchema,
    password: PasswordSchema,
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export const ForgotPasswordFormSchema = z.object({
  email: EmailSchema,
});

export const ResetPasswordFormSchema = z
  .object({
    password: PasswordSchema,
    confirmPassword: z.string().min(1, "Confirm your password."),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

// -----------------------------------------------------------------------------
// Avatar Upload Contract
// -----------------------------------------------------------------------------
export const ALLOWED_AVATAR_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export const RequestAvatarUploadSchema = z.object({
  mimeType: z.enum(ALLOWED_AVATAR_MIMES),
  sizeBytes: z.number().int().positive().max(5 * 1024 * 1024, "Max avatar size is 5 MB."),
});

export * from "./security.js";
export * from "./ai.js";
export * from "./calls.js";
export * from "./groups.js";
export * from "./mobile.js";
export * from "./messaging.js";
export * from "./nearby.js";
export * from "./app-releases.js";
