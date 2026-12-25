import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().optional(),
  DATABASE_SSL: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  DATABASE_SSL_REJECT_UNAUTHORIZED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  DATABASE_SSL_CA_PATH: z.string().optional(),
  SUPABASE_URL: z.string().optional(),
  SUPABASE_JWT_SECRET: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  REDIS_URL: z.string().optional(),
  // Storage
  STORAGE_AVATAR_BUCKET: z.string().default("avatars"),
  STORAGE_APP_RELEASES_BUCKET: z.string().default("nodus-app-releases"),
  // App Release Manager (Developer / Super Admin APK publishing)
  RELEASE_ADMIN_EMAILS: z.string().optional(),
  ANDROID_PACKAGE_ID: z.string().default("app.nodus.mobile"),
  ANDROID_EXPECTED_CERT_SHA256: z.string().optional(),
  ANDROID_MAX_APK_SIZE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(500 * 1024 * 1024)
    .default(250 * 1024 * 1024),
  // Phase 4 / Phase 8: Configurable STUN/TURN
  // Supports:
  //  - STUN_URLS (comma-separated, e.g. stun:stun.l.google.com:19302)
  //  - TURN_URLS + TURN_AUTH_SECRET (short-lived HMAC-SHA1 coturn REST creds)
  //  - TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL (static TURN providers like Metered.ca / ExpressTURN / Cloudflare)
  //  - TURN_CREDENTIAL_URL (optional backend-only JSON endpoint returning ICE server array, e.g. Metered.ca API URL)
  STUN_URLS: z.string().optional(),
  TURN_URLS: z.string().optional(),
  TURN_AUTH_SECRET: z.string().optional(),
  TURN_USERNAME: z.string().optional(),
  TURN_CREDENTIAL: z.string().optional(),
  TURN_CREDENTIAL_URL: z.string().optional(),
  TURN_CREDENTIAL_TTL_SEC: z.coerce.number().int().min(300).max(86400).default(3600),
  // Optional direct Firebase Cloud Messaging v1 service account JSON (backend-only!)
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  // Optional free-tier Google AI Studio Gemini key
  AI_DEFAULT_PROVIDER: z.enum(["gemini", "openai_compatible", "ollama"]).optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-2.0-flash"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().default("https://api.openai.com/v1"),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  OLLAMA_BASE_URL: z.string().optional(),
  OLLAMA_MODEL: z.string().default("llama3.2"),
  AI_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(1).max(10000).default(50),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid API environment configuration: ${details}`);
  }
  return parsed.data;
}

export function getAllowedOrigins(webOrigin: string): string[] {
  return webOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}
