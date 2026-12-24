import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type {
  BootstrapAuthInput,
  DeviceRecord,
  DeviceSessionRecord,
  Profile,
  PublicProfile,
  UpdateProfileInput,
  UpdateSettingsInput,
  UserSettings,
} from "@nodus/shared-types";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { truncateIpPrefix } from "./repositories/pg-store.js";
import type { BootstrapResult, NodusStore } from "./repositories/store.js";

// Test-only double verifying HTTP routing, validation, auth, and isolation.
function createTestStore(): NodusStore {
  const profiles = new Map<string, Profile>();
  const settings = new Map<string, UserSettings>();
  const devices = new Map<string, DeviceRecord>();
  const sessions = new Map<string, DeviceSessionRecord & { authSessionId?: string }>();

  const defaultSettings = (userId: string): UserSettings => ({
    userId,
    theme: "dark",
    accentColor: "cobalt",
    reducedMotion: false,
    lastSeenVisibility: "contacts",
    profilePhotoVisibility: "everyone",
    readReceiptsEnabled: true,
    typingIndicatorsEnabled: true,
    allowNearbyDiscovery: false,
    allowMeshRelay: false,
    relayMaxStorageMb: 50,
    relayMaxBandwidthMbDay: 100,
    aiExternalConsent: false,
    notificationPrefs: { messages: true, mentions: true, security: true, sound: true },
    updatedAt: new Date().toISOString(),
  });

  return {
    isConfigured: () => true,
    pingDb: async () => true,
    async bootstrapAccount({ userId, email, authSessionId, input }: {
      userId: string;
      email?: string;
      authSessionId?: string;
      ipPrefix: string | null;
      userAgent: string | null;
      input: BootstrapAuthInput;
    }): Promise<BootstrapResult> {
      const now = new Date().toISOString();
      let profile = profiles.get(userId);
      if (!profile) {
        profile = {
          id: userId,
          username: input.preferredUsername ?? `u_${userId.slice(0, 6)}`,
          displayName: input.preferredDisplayName ?? "Test User",
          email,
          bio: "",
          statusText: "",
          avatarUrl: null,
          role: "user",
          accountStatus: "active",
          isDiscoverable: true,
          isSuspended: false,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        };
        profiles.set(userId, profile);
      }
      const userSettings = settings.get(userId) ?? defaultSettings(userId);
      settings.set(userId, userSettings);
      const deviceId = input.deviceId ?? randomUUID();
      const device: DeviceRecord = {
        id: deviceId,
        userId,
        deviceName: input.deviceName,
        platform: input.platform,
        appVersion: input.appVersion,
        capabilities: { webrtc: true, indexeddb: true, nearbyNative: false, meshRelay: false },
        lastActiveAt: now,
        revokedAt: null,
        createdAt: now,
      };
      devices.set(deviceId, device);
      const sessionId = randomUUID();
      const session: DeviceSessionRecord & { authSessionId?: string } = {
        id: sessionId,
        userId,
        deviceId,
        deviceName: device.deviceName,
        platform: device.platform,
        ipPrefix: "127.0.0.0",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        lastSeenAt: now,
        createdAt: now,
        revokedAt: null,
        isCurrent: true,
        authSessionId,
      };
      sessions.set(sessionId, session);
      return { profile, settings: userSettings, device, session };
    },
    async isAuthSessionRevoked(authSessionId: string) {
      for (const s of sessions.values()) {
        if (s.authSessionId === authSessionId && s.revokedAt) return true;
      }
      return false;
    },
    async listSessions(userId: string) {
      return [...sessions.values()].filter((s) => s.userId === userId && !s.revokedAt);
    },
    async revokeSession(userId: string, sessionId: string) {
      const s = sessions.get(sessionId);
      if (!s || s.userId !== userId || s.revokedAt) return false;
      s.revokedAt = new Date().toISOString();
      return true;
    },
    async revokeCurrentSession(userId: string, authSessionId?: string) {
      for (const s of sessions.values()) {
        if (s.userId === userId && s.authSessionId === authSessionId) {
          s.revokedAt = new Date().toISOString();
          return true;
        }
      }
      return false;
    },
    async getProfileById(userId: string) {
      return profiles.get(userId) ?? null;
    },
    async getPublicProfile(idOrUsername: string): Promise<PublicProfile | null> {
      for (const p of profiles.values()) {
        if (
          (p.id === idOrUsername || p.username === idOrUsername) &&
          p.isDiscoverable
        ) {
          return {
            id: p.id,
            username: p.username,
            displayName: p.displayName,
            bio: p.bio,
            statusText: p.statusText,
            avatarUrl: p.avatarUrl,
            lastSeenAt: p.lastSeenAt,
            createdAt: p.createdAt,
          };
        }
      }
      return null;
    },
    async isUsernameAvailable(username: string, excludeUserId?: string) {
      for (const p of profiles.values()) {
        if (p.username === username && p.id !== excludeUserId) return false;
      }
      return true;
    },
    async updateProfile(userId: string, patch: UpdateProfileInput) {
      const p = profiles.get(userId)!;
      const updated = { ...p, ...patch, updatedAt: new Date().toISOString() };
      profiles.set(userId, updated);
      return updated;
    },
    async getSettings(userId: string) {
      const s = settings.get(userId) ?? defaultSettings(userId);
      settings.set(userId, s);
      return s;
    },
    async updateSettings(userId: string, patch: UpdateSettingsInput) {
      const s = settings.get(userId) ?? defaultSettings(userId);
      const updated: UserSettings = {
        ...s,
        ...patch,
        notificationPrefs: { ...s.notificationPrefs, ...patch.notificationPrefs },
        updatedAt: new Date().toISOString(),
      };
      settings.set(userId, updated);
      return updated;
    },
    async listDevices(userId: string) {
      return [...devices.values()].filter((d) => d.userId === userId && !d.revokedAt);
    },
    async revokeDevice(userId: string, deviceId: string) {
      const d = devices.get(deviceId);
      if (!d || d.userId !== userId || d.revokedAt) return false;
      d.revokedAt = new Date().toISOString();
      return true;
    },
    async upsertPushToken(userId, input) {
      return {
        id: randomUUID(),
        userId,
        deviceId: input.deviceId,
        provider: input.provider,
        tokenPreview: `${input.token.slice(0, 6)}…${input.token.slice(-4)}`,
        appVersion: input.appVersion,
        enabled: true,
        updatedAt: new Date().toISOString(),
      };
    },
    async deletePushToken() {
      return true;
    },
  };
}

function makeTestApp() {
  const store = createTestStore();
  const app = createApp({
    env: loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" }),
    logger: createLogger("silent"),
    store,
    redis: null,
    tokenVerifier: {
      async verify(token: string) {
        if (token === "token-user-a") {
          return {
            userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            email: "alice@example.com",
            sessionId: "sess-a",
            role: "user",
          };
        }
        if (token === "token-user-b") {
          return {
            userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            email: "bob@example.com",
            sessionId: "sess-b",
            role: "user",
          };
        }
        throw Object.assign(new Error("Invalid"), { status: 401 });
      },
    },
  });
  return app;
}

describe("@nodus/api Phase 1 endpoints", () => {
  it("reports liveness and readiness", async () => {
    const app = makeTestApp();
    const live = await request(app).get("/api/v1/health/live");
    expect(live.status).toBe(200);
    expect(live.body.ok).toBe(true);
    expect(live.body.data.status).toBe("ok");

    const ready = await request(app).get("/api/v1/health/ready");
    expect(ready.status).toBe(200);
    expect(ready.body.data.checks.database).toBe("ok");
  });

  it("rejects unauthenticated access to protected endpoints", async () => {
    const app = makeTestApp();
    const res = await request(app).get("/api/v1/profiles/me");
    expect(res.status).toBe(401);
    expect(res.body.ok).toBe(false);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("registers and removes mobile push tokens without exposing raw tokens", async () => {
    const app = makeTestApp();
    const deviceId = randomUUID();
    const reg = await request(app)
      .post("/api/v1/devices/push-token")
      .set("Authorization", "Bearer token-user-a")
      .send({
        deviceId,
        provider: "expo",
        token: "ExponentPushToken[abcdefghijklmnop1234]",
        appVersion: "0.5.0",
      });
    expect(reg.status).toBe(201);
    expect(reg.body.data.pushToken.tokenPreview).toBe("Expone…234]");
    expect(reg.body.data.pushToken.token).toBeUndefined();

    const del = await request(app)
      .delete(`/api/v1/devices/push-token/${deviceId}`)
      .set("Authorization", "Bearer token-user-a");
    expect(del.status).toBe(200);
    expect(del.body.data.deleted).toBe(true);
  });

  it("bootstraps account, edits profile, rejects duplicate username, and enforces session isolation", async () => {
    const app = makeTestApp();

    // Alice bootstraps
    const bootA = await request(app)
      .post("/api/v1/auth/bootstrap")
      .set("Authorization", "Bearer token-user-a")
      .send({
        deviceName: "Chrome Desktop",
        platform: "web",
        preferredUsername: "alice_nodus",
        preferredDisplayName: "Alice",
      });
    expect(bootA.status).toBe(200);
    expect(bootA.body.data.profile.username).toBe("alice_nodus");
    const aliceSessionId = bootA.body.data.session.id;

    // Username check reports unavailable
    const taken = await request(app).get("/api/v1/profiles/check-username?username=alice_nodus");
    expect(taken.status).toBe(200);
    expect(taken.body.data.available).toBe(false);

    // Bob tries to take Alice's username → 409 CONFLICT
    await request(app)
      .post("/api/v1/auth/bootstrap")
      .set("Authorization", "Bearer token-user-b")
      .send({ deviceName: "Safari Mobile", platform: "web", preferredUsername: "bob_nodus" });

    const steal = await request(app)
      .patch("/api/v1/profiles/me")
      .set("Authorization", "Bearer token-user-b")
      .send({ username: "alice_nodus" });
    expect(steal.status).toBe(409);
    expect(steal.body.error.code).toBe("CONFLICT");

    // Bob cannot revoke Alice's session → 404
    const crossRevoke = await request(app)
      .delete(`/api/v1/auth/sessions/${aliceSessionId}`)
      .set("Authorization", "Bearer token-user-b");
    expect(crossRevoke.status).toBe(404);

    // Alice updates settings
    const patchSettings = await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", "Bearer token-user-a")
      .send({ theme: "light", accentColor: "violet", allowMeshRelay: true });
    expect(patchSettings.status).toBe(200);
    expect(patchSettings.body.data.settings.accentColor).toBe("violet");
    expect(patchSettings.body.data.settings.allowMeshRelay).toBe(true);

    // Validation failure on invalid accent
    const badSettings = await request(app)
      .patch("/api/v1/settings")
      .set("Authorization", "Bearer token-user-a")
      .send({ accentColor: "neon-pizza" });
    expect(badSettings.status).toBe(400);
    expect(badSettings.body.error.code).toBe("VALIDATION_ERROR");

    // Alice revokes own session → subsequent call rejected with 401
    const revokeOwn = await request(app)
      .delete(`/api/v1/auth/sessions/${aliceSessionId}`)
      .set("Authorization", "Bearer token-user-a");
    expect(revokeOwn.status).toBe(200);

    const afterRevoke = await request(app)
      .get("/api/v1/profiles/me")
      .set("Authorization", "Bearer token-user-a");
    expect(afterRevoke.status).toBe(401);
  });

  it("returns 404 envelope for unknown routes", async () => {
    const app = makeTestApp();
    const res = await request(app).get("/api/v1/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("truncates IPv4 and IPv6 addresses into valid PostgreSQL inet syntax", () => {
    expect(truncateIpPrefix("::1")).toBe("::1");
    expect(truncateIpPrefix("::ffff:127.0.0.1")).toBe("127.0.0.0");
    expect(truncateIpPrefix("192.168.1.42")).toBe("192.168.1.0");
    expect(truncateIpPrefix("2001:db8:abcd:1234::5")).toBe("2001:db8:abcd::");
    expect(truncateIpPrefix("not-an-ip")).toBeNull();
    expect(truncateIpPrefix(undefined)).toBeNull();
  });
});
