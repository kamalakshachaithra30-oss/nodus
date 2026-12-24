import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import type {
  MeshAckRecord,
  MeshBundleRecord,
  MeshRelayPreferencesRecord,
  MeshStore,
} from "./repositories/mesh-store.js";
import type { NodusStore } from "./repositories/store.js";

function createTestMeshStore(): MeshStore {
  const prefs = new Map<string, MeshRelayPreferencesRecord>();
  const bundles = new Map<string, MeshBundleRecord>();
  const acks = new Map<string, MeshAckRecord>();

  const defaultPrefs = (userId: string): MeshRelayPreferencesRecord => ({
    userId,
    enabled: false,
    relayOnlyWhenCharging: false,
    relayOnlyOnWifi: true,
    allowTextBundles: true,
    allowAttachmentBundles: false,
    maxStorageMb: 50,
    maxDailyBandwidthMb: 100,
    maxStoredBundles: 500,
    maxSimultaneousPeers: 6,
    maxTtlHours: 24,
    maxHops: 5,
    routingStrategy: "adaptive",
    updatedAt: new Date().toISOString(),
  });

  return {
    async getPreferences(userId) {
      return prefs.get(userId) ?? defaultPrefs(userId);
    },
    async updatePreferences(userId, patch) {
      const next = { ...(prefs.get(userId) ?? defaultPrefs(userId)), ...patch, updatedAt: new Date().toISOString() };
      prefs.set(userId, next);
      return next;
    },
    async submitBundle(_userId, bundle) {
      const key = `${bundle.originalMessageId}:${bundle.recipientTag}`;
      if (bundles.has(key)) return { duplicate: true };
      bundles.set(key, { ...bundle, createdAt: new Date().toISOString() });
      return { duplicate: false };
    },
    async listInboxBundles(recipientTag) {
      return [...bundles.values()].filter((b) => b.recipientTag === recipientTag);
    },
    async recordAck(_userId, ack) {
      if (acks.has(ack.ackId)) return { duplicate: true };
      acks.set(ack.ackId, ack);
      return { duplicate: false };
    },
    async getRouteHistory(_userId, messageId) {
      return {
        events: [],
        acknowledgements: [...acks.values()].filter((a) => a.originalMessageId === messageId),
      };
    },
    async getDiagnostics() {
      return {
        activeRelayBundles: bundles.size,
        totalForwardedEvents: 0,
        totalDeliveredAcks: [...acks.values()].filter((a) => a.ackType === "RECIPIENT_PERSISTED").length,
        totalRelayBytes: [...bundles.values()].reduce((s, b) => s + b.payloadBytes, 0),
        lastForwardAt: null,
      };
    },
  };
}

describe("@nodus/api Phase 6 mesh relay bridge", () => {
  const dummyStore = {
    isConfigured: () => true,
    isAuthSessionRevoked: async () => false,
  } as unknown as NodusStore;

  const app = createApp({
    env: loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" }),
    logger: createLogger("silent"),
    store: dummyStore,
    meshStore: createTestMeshStore(),
    redis: null,
    tokenVerifier: {
      async verify() {
        return {
          userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          email: "alice@example.com",
          sessionId: "sess-a",
          role: "user",
        };
      },
    },
  });

  it("defaults relay opt-in to false, updates preferences, bridges opaque bundles idempotently, and records ACKs", async () => {
    const initial = await request(app)
      .get("/api/v1/mesh/preferences")
      .set("Authorization", "Bearer ok");
    expect(initial.status).toBe(200);
    expect(initial.body.data.preferences.enabled).toBe(false);

    const updated = await request(app)
      .patch("/api/v1/mesh/preferences")
      .set("Authorization", "Bearer ok")
      .send({ enabled: true, maxHops: 4, routingStrategy: "spray_and_wait" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.preferences.enabled).toBe(true);
    expect(updated.body.data.preferences.routingStrategy).toBe("spray_and_wait");

    const origMsgId = randomUUID();
    const bundleId = randomUUID();
    const convId = randomUUID();
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();

    const bundleBody = {
      bundleId,
      originalMessageId: origMsgId,
      conversationId: convId,
      senderTag: "ND1:A:aabbccddeeff",
      senderDeviceId: randomUUID(),
      recipientTag: "ND1:I:112233445566",
      protocolVersion: 1,
      priority: "high",
      kind: "text",
      hopCount: 1,
      maxHops: 4,
      remainingCopies: 2,
      payloadBytes: 256,
      encryptedPayload: { algorithm: "ECDH-P256-AES-256-GCM", ciphertextBase64: "opaque" },
      integritySha256: "a".repeat(64),
      expiresAt,
    };

    const first = await request(app).post("/api/v1/mesh/bundles").set("Authorization", "Bearer ok").send(bundleBody);
    expect(first.status).toBe(201);
    expect(first.body.data.duplicate).toBe(false);

    const dup = await request(app).post("/api/v1/mesh/bundles").set("Authorization", "Bearer ok").send(bundleBody);
    expect(dup.status).toBe(200);
    expect(dup.body.data.duplicate).toBe(true);

    const inbox = await request(app)
      .get("/api/v1/mesh/bundles/inbox?recipientTag=ND1:I:112233445566")
      .set("Authorization", "Bearer ok");
    expect(inbox.body.data.bundles.length).toBe(1);

    const ack = await request(app)
      .post("/api/v1/mesh/acknowledgements")
      .set("Authorization", "Bearer ok")
      .send({
        ackId: randomUUID(),
        bundleId,
        originalMessageId: origMsgId,
        conversationId: convId,
        ackType: "RECIPIENT_PERSISTED",
        fromDeviceTag: "ND1:I:112233445566",
        recipientTag: "ND1:A:aabbccddeeff",
        recordedAt: new Date().toISOString(),
        expiresAt,
      });
    expect(ack.status).toBe(201);

    const route = await request(app)
      .get(`/api/v1/mesh/messages/${origMsgId}/route`)
      .set("Authorization", "Bearer ok");
    expect(route.status).toBe(200);
    expect(route.body.data.acknowledgements.length).toBe(1);
    expect(route.body.data.acknowledgements[0].ackType).toBe("RECIPIENT_PERSISTED");
  });
});
