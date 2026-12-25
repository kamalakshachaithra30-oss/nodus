import { isIPv4, isIPv6 } from "node:net";
import type pg from "pg";
import type {
  BootstrapAuthInput,
  DeviceCapabilities,
  DevicePlatform,
  DeviceRecord,
  DeviceSessionRecord,
  NotificationPrefs,
  Profile,
  PublicProfile,
  PushProvider,
  PushTokenRecord,
  RegisterPushTokenInput,
  UpdateProfileInput,
  UpdateSettingsInput,
  UserSettings,
} from "@nodus/shared-types";
import { AppError, isPgUniqueViolation } from "../lib/errors.js";
import type { BootstrapResult, NodusStore } from "./store.js";

function mapProfile(row: Record<string, unknown>, email?: string): Profile {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    email,
    bio: String(row.bio ?? ""),
    statusText: String(row.status_text ?? ""),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    role: row.role as Profile["role"],
    accountStatus: row.account_status as Profile["accountStatus"],
    isDiscoverable: Boolean(row.is_discoverable),
    isSuspended: Boolean(row.is_suspended),
    lastSeenAt: row.last_seen_at ? new Date(String(row.last_seen_at)).toISOString() : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function mapSettings(row: Record<string, unknown>): UserSettings {
  const prefs = (row.notification_prefs ?? {}) as Partial<NotificationPrefs>;
  return {
    userId: String(row.user_id),
    theme: row.theme as UserSettings["theme"],
    accentColor: row.accent_color as UserSettings["accentColor"],
    reducedMotion: Boolean(row.reduced_motion),
    lastSeenVisibility: row.last_seen_visibility as UserSettings["lastSeenVisibility"],
    profilePhotoVisibility: row.profile_photo_visibility as UserSettings["profilePhotoVisibility"],
    readReceiptsEnabled: Boolean(row.read_receipts_enabled),
    typingIndicatorsEnabled: Boolean(row.typing_indicators_enabled),
    allowNearbyDiscovery: Boolean(row.allow_nearby_discovery),
    allowMeshRelay: Boolean(row.allow_mesh_relay),
    relayMaxStorageMb: Number(row.relay_max_storage_mb),
    relayMaxBandwidthMbDay: Number(row.relay_max_bandwidth_mb_day),
    aiExternalConsent: Boolean(row.ai_external_consent),
    notificationPrefs: {
      messages: prefs.messages ?? true,
      mentions: prefs.mentions ?? true,
      security: prefs.security ?? true,
      sound: prefs.sound ?? true,
    },
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function mapDevice(row: Record<string, unknown>): DeviceRecord {
  const caps = (row.capabilities ?? {}) as Partial<DeviceCapabilities>;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    deviceName: String(row.device_name),
    platform: row.platform as DevicePlatform,
    appVersion: String(row.app_version ?? "0.1.0"),
    capabilities: {
      webrtc: caps.webrtc ?? true,
      indexeddb: caps.indexeddb ?? true,
      nearbyNative: caps.nearbyNative ?? false,
      meshRelay: caps.meshRelay ?? false,
    },
    lastActiveAt: new Date(String(row.last_active_at)).toISOString(),
    revokedAt: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function mapSession(
  row: Record<string, unknown>,
  currentAuthSessionId?: string
): DeviceSessionRecord {
  const authSessionId = row.auth_session_id ? String(row.auth_session_id) : null;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    deviceId: String(row.device_id),
    deviceName: String(row.device_name ?? "Unknown device"),
    platform: (row.platform ?? "web") as DevicePlatform,
    ipPrefix: row.ip_prefix ? String(row.ip_prefix) : null,
    userAgent: row.user_agent ? String(row.user_agent) : null,
    expiresAt: new Date(String(row.expires_at)).toISOString(),
    lastSeenAt: new Date(String(row.last_seen_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    revokedAt: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
    isCurrent: Boolean(currentAuthSessionId && authSessionId === currentAuthSessionId),
  };
}

export function truncateIpPrefix(rawIp: string | undefined): string | null {
  if (!rawIp) return null;
  const cleaned = rawIp.trim().replace(/^::ffff:/, "");
  if (isIPv4(cleaned)) {
    const parts = cleaned.split(".");
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
    }
  }
  if (isIPv6(cleaned)) {
    if (cleaned === "::1" || cleaned === "::") {
      return cleaned;
    }
    // Expand :: shorthand safely before truncating to a /48 prefix
    const [head = "", tail = ""] = cleaned.split("::");
    const headParts = head ? head.split(":").filter(Boolean) : [];
    const tailParts = tail ? tail.split(":").filter(Boolean) : [];
    const missing = cleaned.includes("::")
      ? Math.max(0, 8 - headParts.length - tailParts.length)
      : 0;
    const full = [...headParts, ...Array(missing).fill("0"), ...tailParts];
    if (full.length === 8) {
      const prefix = `${full[0]}:${full[1]}:${full[2]}::`;
      if (isIPv6(prefix)) return prefix;
    }
  }
  return null;
}

export class PostgresStore implements NodusStore {
  constructor(private readonly pool: pg.Pool | null) {}

  isConfigured(): boolean {
    return this.pool !== null;
  }

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(
        503,
        "SERVICE_UNAVAILABLE",
        "Database connection is not configured yet."
      );
    }
    return this.pool;
  }

  async pingDb(): Promise<boolean> {
    if (!this.pool) return false;
    try {
      await this.pool.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async bootstrapAccount(params: {
    userId: string;
    email?: string;
    authSessionId?: string;
    ipPrefix: string | null;
    userAgent: string | null;
    input: BootstrapAuthInput;
  }): Promise<BootstrapResult> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");

      const fallbackUsername =
        params.input.preferredUsername ??
        `user_${params.userId.replace(/-/g, "").slice(0, 8)}`;
      const fallbackDisplay =
        params.input.preferredDisplayName ??
        params.email?.split("@")[0]?.slice(0, 64) ??
        "Nodus User";

      const profileRes = await client.query(
        `
        INSERT INTO public.profiles (id, username, display_name)
        VALUES ($1, $2, $3)
        ON CONFLICT (id) DO NOTHING
        RETURNING *
        `,
        [params.userId, fallbackUsername, fallbackDisplay]
      );

      let profileRow = profileRes.rows[0];
      if (!profileRow) {
        const existing = await client.query(
          "SELECT * FROM public.profiles WHERE id = $1",
          [params.userId]
        );
        profileRow = existing.rows[0];
      }

      if (!profileRow) {
        // Handle username collision for brand new user cleanly
        const uniqueFallback = `user_${params.userId.replace(/-/g, "").slice(0, 12)}`;
        const retry = await client.query(
          `
          INSERT INTO public.profiles (id, username, display_name)
          VALUES ($1, $2, $3)
          RETURNING *
          `,
          [params.userId, uniqueFallback, fallbackDisplay]
        );
        profileRow = retry.rows[0];
      }

      await client.query(
        `INSERT INTO public.user_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
        [params.userId]
      );
      const settingsRes = await client.query(
        "SELECT * FROM public.user_settings WHERE user_id = $1",
        [params.userId]
      );

      const caps = params.input.capabilities ?? {
        webrtc: true,
        indexeddb: true,
        nearbyNative: false,
        meshRelay: false,
      };

      let deviceRow: Record<string, unknown> | undefined;
      if (params.input.deviceId) {
        const updated = await client.query(
          `
          UPDATE public.devices
          SET device_name = $3,
              platform = $4,
              app_version = $5,
              capabilities = $6::jsonb,
              last_active_at = now(),
              revoked_at = NULL
          WHERE id = $1 AND user_id = $2
          RETURNING *
          `,
          [
            params.input.deviceId,
            params.userId,
            params.input.deviceName,
            params.input.platform,
            params.input.appVersion,
            JSON.stringify(caps),
          ]
        );
        deviceRow = updated.rows[0];
      }

      if (!deviceRow) {
        const inserted = params.input.deviceId
          ? await client.query(
              `
              INSERT INTO public.devices (id, user_id, device_name, platform, app_version, capabilities)
              VALUES ($1, $2, $3, $4, $5, $6::jsonb)
              ON CONFLICT (id) DO UPDATE
                SET last_active_at = now(),
                    device_name = EXCLUDED.device_name,
                    capabilities = EXCLUDED.capabilities
              WHERE public.devices.user_id = EXCLUDED.user_id
              RETURNING *
              `,
              [
                params.input.deviceId,
                params.userId,
                params.input.deviceName,
                params.input.platform,
                params.input.appVersion,
                JSON.stringify(caps),
              ]
            )
          : await client.query(
              `
              INSERT INTO public.devices (user_id, device_name, platform, app_version, capabilities)
              VALUES ($1, $2, $3, $4, $5::jsonb)
              RETURNING *
              `,
              [
                params.userId,
                params.input.deviceName,
                params.input.platform,
                params.input.appVersion,
                JSON.stringify(caps),
              ]
            );
        deviceRow = inserted.rows[0];
        if (!deviceRow && params.input.deviceId) {
          // Cross-account deviceId collision on a shared browser: issue a brand-new isolated UUID
          // for this user so Account B NEVER collides with or leaks Account A's device record.
          const isolatedInsert = await client.query(
            `
            INSERT INTO public.devices (user_id, device_name, platform, app_version, capabilities)
            VALUES ($1, $2, $3, $4, $5::jsonb)
            RETURNING *
            `,
            [
              params.userId,
              params.input.deviceName,
              params.input.platform,
              params.input.appVersion,
              JSON.stringify(caps),
            ]
          );
          deviceRow = isolatedInsert.rows[0];
        }
      }

      if (!deviceRow) {
        throw new AppError(500, "INTERNAL_ERROR", "Failed to register device.");
      }

      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const sessionRes = params.authSessionId
        ? await client.query(
            `
            INSERT INTO public.device_sessions (user_id, device_id, auth_session_id, ip_prefix, user_agent, expires_at)
            VALUES ($1, $2, $3, $4::inet, $5, $6)
            ON CONFLICT (auth_session_id) DO UPDATE
              SET device_id = EXCLUDED.device_id,
                  ip_prefix = EXCLUDED.ip_prefix,
                  user_agent = EXCLUDED.user_agent,
                  last_seen_at = now(),
                  expires_at = EXCLUDED.expires_at
            RETURNING *, $7::text AS device_name, $8::text AS platform
            `,
            [
              params.userId,
              deviceRow.id,
              params.authSessionId,
              params.ipPrefix,
              params.userAgent?.slice(0, 240) ?? null,
              expiresAt,
              deviceRow.device_name,
              deviceRow.platform,
            ]
          )
        : await client.query(
            `
            INSERT INTO public.device_sessions (user_id, device_id, ip_prefix, user_agent, expires_at)
            VALUES ($1, $2, $3::inet, $4, $5)
            RETURNING *, $6::text AS device_name, $7::text AS platform
            `,
            [
              params.userId,
              deviceRow.id,
              params.ipPrefix,
              params.userAgent?.slice(0, 240) ?? null,
              expiresAt,
              deviceRow.device_name,
              deviceRow.platform,
            ]
          );

      await client.query(
        `
        INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, ip_prefix, metadata)
        VALUES ($1, 'session.bootstrap', 'device', $2, $3::inet, $4::jsonb)
        `,
        [
          params.userId,
          String(deviceRow.id),
          params.ipPrefix,
          JSON.stringify({ platform: params.input.platform }),
        ]
      );

      await client.query("COMMIT");

      return {
        profile: mapProfile(profileRow, params.email),
        settings: mapSettings(settingsRes.rows[0]!),
        device: mapDevice(deviceRow),
        session: mapSession(sessionRes.rows[0]!, params.authSessionId),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async isAuthSessionRevoked(authSessionId: string): Promise<boolean> {
    const res = await this.getPool().query(
      "SELECT revoked_at FROM public.device_sessions WHERE auth_session_id = $1 LIMIT 1",
      [authSessionId]
    );
    if (res.rowCount === 0) return false;
    return res.rows[0]!.revoked_at !== null;
  }

  async listSessions(
    userId: string,
    currentAuthSessionId?: string
  ): Promise<DeviceSessionRecord[]> {
    const res = await this.getPool().query(
      `
      SELECT s.*, d.device_name, d.platform
      FROM public.device_sessions s
      JOIN public.devices d ON d.id = s.device_id
      WHERE s.user_id = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
      ORDER BY s.last_seen_at DESC
      `,
      [userId]
    );
    return res.rows.map((r) => mapSession(r, currentAuthSessionId));
  }

  async revokeSession(
    userId: string,
    sessionId: string,
    ipPrefix: string | null
  ): Promise<boolean> {
    const res = await this.getPool().query(
      `
      UPDATE public.device_sessions
      SET revoked_at = now()
      WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
      RETURNING id
      `,
      [sessionId, userId]
    );
    if ((res.rowCount ?? 0) > 0) {
      await this.getPool().query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, ip_prefix) VALUES ($1, 'session.revoked', 'session', $2, $3::inet)`,
        [userId, sessionId, ipPrefix]
      );
      return true;
    }
    return false;
  }

  async revokeCurrentSession(
    userId: string,
    authSessionId?: string,
    deviceId?: string
  ): Promise<boolean> {
    if (authSessionId) {
      const res = await this.getPool().query(
        `UPDATE public.device_sessions SET revoked_at = now() WHERE user_id = $1 AND auth_session_id = $2 AND revoked_at IS NULL`,
        [userId, authSessionId]
      );
      return (res.rowCount ?? 0) > 0;
    }
    if (deviceId) {
      const res = await this.getPool().query(
        `UPDATE public.device_sessions SET revoked_at = now() WHERE user_id = $1 AND device_id = $2 AND revoked_at IS NULL`,
        [userId, deviceId]
      );
      return (res.rowCount ?? 0) > 0;
    }
    return false;
  }

  async getProfileById(userId: string): Promise<Profile | null> {
    const res = await this.getPool().query(
      "SELECT * FROM public.profiles WHERE id = $1",
      [userId]
    );
    return res.rows[0] ? mapProfile(res.rows[0]) : null;
  }

  async getPublicProfile(idOrUsername: string): Promise<PublicProfile | null> {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        idOrUsername
      );
    const res = await this.getPool().query(
      isUuid
        ? `SELECT id, username, display_name, bio, status_text, avatar_url, last_seen_at, created_at
           FROM public.profiles WHERE id = $1 AND is_discoverable = true AND is_suspended = false`
        : `SELECT id, username, display_name, bio, status_text, avatar_url, last_seen_at, created_at
           FROM public.profiles WHERE username = $1 AND is_discoverable = true AND is_suspended = false`,
      [idOrUsername]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      username: String(r.username),
      displayName: String(r.display_name),
      bio: String(r.bio ?? ""),
      statusText: String(r.status_text ?? ""),
      avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
      lastSeenAt: r.last_seen_at ? new Date(String(r.last_seen_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async isUsernameAvailable(
    username: string,
    excludeUserId?: string
  ): Promise<boolean> {
    const res = excludeUserId
      ? await this.getPool().query(
          "SELECT 1 FROM public.profiles WHERE username = $1 AND id <> $2 LIMIT 1",
          [username, excludeUserId]
        )
      : await this.getPool().query(
          "SELECT 1 FROM public.profiles WHERE username = $1 LIMIT 1",
          [username]
        );
    return res.rowCount === 0;
  }

  async updateProfile(userId: string, patch: UpdateProfileInput & { avatarUrl?: string | null }): Promise<Profile> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (patch.username !== undefined) {
      sets.push(`username = $${idx++}`);
      values.push(patch.username);
    }
    if (patch.displayName !== undefined) {
      sets.push(`display_name = $${idx++}`);
      values.push(patch.displayName);
    }
    if (patch.bio !== undefined) {
      sets.push(`bio = $${idx++}`);
      values.push(patch.bio);
    }
    if (patch.avatarUrl !== undefined) {
      sets.push(`avatar_url = $${idx++}`);
      values.push(patch.avatarUrl);
    }
    if (patch.statusText !== undefined) {
      sets.push(`status_text = $${idx++}`);
      values.push(patch.statusText);
    }
    if (patch.isDiscoverable !== undefined) {
      sets.push(`is_discoverable = $${idx++}`);
      values.push(patch.isDiscoverable);
    }

    values.push(userId);
    try {
      const res = await this.getPool().query(
        `UPDATE public.profiles SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`,
        values
      );
      if (!res.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "Profile not found.");
      }
      return mapProfile(res.rows[0]);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(409, "CONFLICT", "That username is already taken.");
      }
      throw err;
    }
  }

  async getSettings(userId: string): Promise<UserSettings> {
    await this.getPool().query(
      "INSERT INTO public.user_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
      [userId]
    );
    const res = await this.getPool().query(
      "SELECT * FROM public.user_settings WHERE user_id = $1",
      [userId]
    );
    return mapSettings(res.rows[0]!);
  }

  async updateSettings(
    userId: string,
    patch: UpdateSettingsInput
  ): Promise<UserSettings> {
    await this.getSettings(userId);
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    const map: Array<[keyof UpdateSettingsInput, string]> = [
      ["theme", "theme"],
      ["accentColor", "accent_color"],
      ["reducedMotion", "reduced_motion"],
      ["lastSeenVisibility", "last_seen_visibility"],
      ["profilePhotoVisibility", "profile_photo_visibility"],
      ["readReceiptsEnabled", "read_receipts_enabled"],
      ["typingIndicatorsEnabled", "typing_indicators_enabled"],
      ["allowNearbyDiscovery", "allow_nearby_discovery"],
      ["allowMeshRelay", "allow_mesh_relay"],
      ["relayMaxStorageMb", "relay_max_storage_mb"],
      ["relayMaxBandwidthMbDay", "relay_max_bandwidth_mb_day"],
      ["aiExternalConsent", "ai_external_consent"],
    ];

    for (const [key, column] of map) {
      if (patch[key] !== undefined) {
        sets.push(`${column} = $${idx++}`);
        values.push(patch[key]);
      }
    }

    if (patch.notificationPrefs !== undefined) {
      sets.push(`notification_prefs = notification_prefs || $${idx++}::jsonb`);
      values.push(JSON.stringify(patch.notificationPrefs));
    }

    values.push(userId);
    const res = await this.getPool().query(
      `UPDATE public.user_settings SET ${sets.join(", ")} WHERE user_id = $${idx} RETURNING *`,
      values
    );
    return mapSettings(res.rows[0]!);
  }

  async listDevices(userId: string): Promise<DeviceRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.devices WHERE user_id = $1 AND revoked_at IS NULL ORDER BY last_active_at DESC`,
      [userId]
    );
    return res.rows.map(mapDevice);
  }

  async revokeDevice(
    userId: string,
    deviceId: string,
    ipPrefix: string | null
  ): Promise<boolean> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `UPDATE public.devices SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
        [deviceId, userId]
      );
      if ((res.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `UPDATE public.device_sessions SET revoked_at = now() WHERE device_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [deviceId, userId]
      );
      await client.query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, ip_prefix) VALUES ($1, 'device.revoked', 'device', $2, $3::inet)`,
        [userId, deviceId, ipPrefix]
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertPushToken(
    userId: string,
    input: RegisterPushTokenInput
  ): Promise<PushTokenRecord> {
    const devCheck = await this.getPool().query(
      `SELECT 1 FROM public.devices WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL LIMIT 1`,
      [input.deviceId, userId]
    );
    if ((devCheck.rowCount ?? 0) === 0) {
      throw new AppError(404, "NOT_FOUND", "Active device not found for this account.");
    }
    const res = await this.getPool().query(
      `INSERT INTO public.push_tokens (user_id, device_id, provider, token, app_version, enabled, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, now())
       ON CONFLICT (device_id, provider) DO UPDATE
         SET token = EXCLUDED.token,
             app_version = EXCLUDED.app_version,
             enabled = true,
             updated_at = now()
       WHERE public.push_tokens.user_id = EXCLUDED.user_id
       RETURNING id, user_id, device_id, provider, token, app_version, enabled, updated_at`,
      [userId, input.deviceId, input.provider, input.token, input.appVersion]
    );
    const row = res.rows[0]!;
    const rawToken = String(row.token);
    return {
      id: String(row.id),
      userId: String(row.user_id),
      deviceId: String(row.device_id),
      provider: row.provider as PushProvider,
      tokenPreview: `${rawToken.slice(0, 6)}…${rawToken.slice(-4)}`,
      appVersion: String(row.app_version),
      enabled: Boolean(row.enabled),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  async deletePushToken(userId: string, deviceId: string): Promise<boolean> {
    const res = await this.getPool().query(
      `DELETE FROM public.push_tokens WHERE user_id = $1 AND device_id = $2`,
      [userId, deviceId]
    );
    return (res.rowCount ?? 0) > 0;
  }
}
