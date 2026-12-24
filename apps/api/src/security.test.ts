import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import {
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
  redactSecurityObject,
  verifyTotpCode,
} from "./modules/security/totp.js";
import type { SecurityStore } from "./repositories/security-store.js";
import type { NodusStore } from "./repositories/store.js";

function createTestSecurityStore(): SecurityStore {
  const savedHashes = new Set<string>();
  return {
    async getOverview() {
      return {
        statusLabel: "Protected",
        passkeyCount: 0,
        mfaEnabled: false,
        recoveryCodesRemaining: savedHashes.size,
        activeDeviceCount: 1,
        unreadAlertsCount: 0,
        encryptionMatrix: [],
        standardsNote: "Not certified.",
      };
    },
    async listPasskeys() { return []; },
    async revokePasskey() { return false; },
    async listMfaMethods() { return []; },
    async replaceRecoveryCodes(_u, hashes) {
      savedHashes.clear();
      for (const h of hashes) savedHashes.add(h);
    },
    async consumeRecoveryCode(_u, h) { return savedHashes.delete(h); },
    async listKeyVerifications() { return []; },
    async recordKeyVerification(u, i) { return { id: "v1", userId: u, peerUserId: i.peerUserId, peerDeviceId: i.peerDeviceId ?? null, fingerprintHex: i.fingerprintHex, method: i.method, status: "verified", verifiedAt: new Date().toISOString() }; },
    async listKeyTransparency() { return []; },
    async recordBackupMetadata() { return { id: "b1", createdAt: new Date().toISOString() }; },
    async listSecurityEvents() { return []; },
    async listSecurityAlerts() { return []; },
    async acknowledgeAlert() { return true; },
    async logEvent() {},
    async requestDataExport(u) { return { id: "e1", userId: u, status: "pending", requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString() }; },
    async listDataExports() { return []; },
    async scheduleAccountDeletion() { return { id: "d1", scheduledAt: new Date(Date.now() + 7 * 86400_000).toISOString() }; },
  };
}

describe("@nodus/api Phase 10 security, TOTP, recovery codes & redaction", () => {
  it("generates and verifies RFC 6238 TOTP codes and rejects wrong codes", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const valid = generateTotpCode(secret, now);
    expect(verifyTotpCode(secret, valid, now)).toBe(true);
    expect(verifyTotpCode(secret, valid, now + 29_000)).toBe(true);
    expect(verifyTotpCode(secret, "000000", now)).toBe(false);
    expect(verifyTotpCode(secret, "abc", now)).toBe(false);
  });

  it("redacts sensitive fields from audit log objects", () => {
    const clean = redactSecurityObject({
      action: "login",
      password: "secret",
      accessToken: "eyJ...",
      recoveryKey: "ABCD",
      deviceName: "Pixel 9",
    });
    expect(clean.password).toBe("[REDACTED]");
    expect(clean.accessToken).toBe("[REDACTED]");
    expect(clean.recoveryKey).toBe("[REDACTED]");
    expect(clean.deviceName).toBe("Pixel 9");
  });

  it("generates single-use SHA-256 hashed recovery codes and enforces account-deletion confirmation", async () => {
    const secStore = createTestSecurityStore();
    const app = createApp({
      env: loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" }),
      logger: createLogger("silent"),
      store: { isConfigured: () => true, isAuthSessionRevoked: async () => false } as unknown as NodusStore,
      securityStore: secStore,
      redis: null,
      tokenVerifier: {
        async verify() {
          return { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "a@example.com", sessionId: "s", role: "user" };
        },
      },
    });

    const regen = await request(app).post("/api/v1/security/recovery-codes/regenerate").set("Authorization", "Bearer ok");
    expect(regen.status).toBe(201);
    expect(regen.body.data.codes.length).toBe(10);
    const firstHash = hashRecoveryCode(regen.body.data.codes[0]);
    expect(await secStore.consumeRecoveryCode("a", firstHash)).toBe(true);
    // Replay rejected!
    expect(await secStore.consumeRecoveryCode("a", firstHash)).toBe(false);

    // Wrong deletion phrase rejected (400)
    const badDel = await request(app)
      .post("/api/v1/security/privacy/delete-account")
      .set("Authorization", "Bearer ok")
      .send({ confirmationPhrase: "delete" });
    expect(badDel.status).toBe(400);

    const okDel = await request(app)
      .post("/api/v1/security/privacy/delete-account")
      .set("Authorization", "Bearer ok")
      .send({ confirmationPhrase: "DELETE MY ACCOUNT" });
    expect(okDel.status).toBe(201);
    expect(okDel.body.data.disclosure).toContain("already delivered");
    void generateRecoveryCodes;
  });
});
