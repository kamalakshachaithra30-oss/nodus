import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  NEARBY_SOCKET_EVENTS,
  type PairedDeviceRecord,
  type PairingRequestRecord,
} from "@nodus/shared-types";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { AppError } from "./lib/errors.js";
import { buildIceConfiguration } from "./modules/nearby/ice-config.js";
import { attachSocketServer, type RealtimeHub } from "./realtime/socket-server.js";
import type { MessagingStore } from "./repositories/messaging-store.js";
import type { NearbyStore } from "./repositories/nearby-store.js";
import type { NodusStore } from "./repositories/store.js";

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHARLIE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DEV_A = "11111111-1111-4111-8111-111111111111";
const DEV_B = "22222222-2222-4222-8222-222222222222";

function makeInMemoryNearbyStore(): NearbyStore {
  const paired = new Map<string, PairedDeviceRecord>();
  const requests = new Map<string, PairingRequestRecord>();

  return {
    async listPairedDevices(uid) {
      return [...paired.values()].filter((p) => p.userId === uid && p.trustStatus !== "revoked");
    },
    async updatePairedDevice(uid, id, patch) {
      const p = paired.get(id);
      if (!p || p.userId !== uid) throw new AppError(404, "NOT_FOUND", "Not found");
      const next = { ...p, ...patch };
      paired.set(id, next);
      return next;
    },
    async revokePairedDevice(uid, id) {
      const p = paired.get(id);
      if (!p || p.userId !== uid || p.trustStatus === "revoked") return null;
      p.trustStatus = "revoked";
      p.revokedAt = new Date().toISOString();
      for (const other of paired.values()) {
        if (other.userId === p.peerUserId && other.peerUserId === uid) {
          other.trustStatus = "revoked";
          other.revokedAt = p.revokedAt;
        }
      }
      return { peerUserId: p.peerUserId, peerDeviceId: p.peerDeviceId };
    },
    async isTrustedPeerPair(a, b) {
      return [...paired.values()].some(
        (p) => p.userId === a && p.peerUserId === b && p.trustStatus === "trusted"
      );
    },
    async listPairingRequests(uid) {
      return [...requests.values()].filter((r) => r.inviterUserId === uid || r.inviteeUserId === uid);
    },
    async createPairingRequest(params) {
      const r: PairingRequestRecord = {
        id: randomUUID(),
        inviterUserId: params.inviterUserId,
        inviterDeviceId: params.inviterDeviceId,
        inviterDeviceName: params.inviterDeviceName,
        inviterPublicKeySpki: params.inviterPublicKeySpki ?? null,
        inviterFingerprint: params.inviterFingerprint,
        inviteeUserId: null,
        inviteeDeviceId: null,
        inviteeDeviceName: null,
        inviteePublicKeySpki: null,
        inviteeFingerprint: null,
        nonce: randomBytes(24).toString("base64url"),
        status: "pending",
        expiresAt: new Date(Date.now() + params.ttlSeconds * 1000).toISOString(),
        createdAt: new Date().toISOString(),
      };
      requests.set(r.id, r);
      return r;
    },
    async respondPairingRequest(params) {
      const r = requests.get(params.requestId);
      if (!r) throw new AppError(404, "NOT_FOUND", "Not found");
      if (r.nonce !== params.nonce) throw new AppError(403, "FORBIDDEN", "Bad nonce");
      if (r.status !== "pending") throw new AppError(409, "CONFLICT", "Already used");
      if (new Date(r.expiresAt).getTime() <= Date.now()) {
        r.status = "expired";
        throw new AppError(409, "CONFLICT", "Expired");
      }
      if (params.action === "reject") {
        r.status = "rejected";
        return { request: r };
      }
      r.status = "approved";
      r.inviteeUserId = params.inviteeUserId;
      r.inviteeDeviceId = params.inviteeDeviceId;
      const now = new Date().toISOString();
      const invPair: PairedDeviceRecord = {
        id: randomUUID(),
        userId: r.inviterUserId,
        localDeviceId: r.inviterDeviceId,
        peerUserId: params.inviteeUserId,
        peerDeviceId: params.inviteeDeviceId,
        peerDeviceName: params.inviteeDeviceName,
        peerPlatform: params.inviteePlatform,
        peerPublicKeySpki: params.inviteePublicKeySpki ?? null,
        safetyFingerprint: params.inviteeFingerprint,
        trustStatus: "trusted",
        lastConnectedAt: null,
        pairedAt: now,
        revokedAt: null,
      };
      const eePair: PairedDeviceRecord = {
        id: randomUUID(),
        userId: params.inviteeUserId,
        localDeviceId: params.inviteeDeviceId,
        peerUserId: r.inviterUserId,
        peerDeviceId: r.inviterDeviceId,
        peerDeviceName: r.inviterDeviceName,
        peerPlatform: "web",
        peerPublicKeySpki: r.inviterPublicKeySpki,
        safetyFingerprint: r.inviterFingerprint,
        trustStatus: "trusted",
        lastConnectedAt: null,
        pairedAt: now,
        revokedAt: null,
      };
      paired.set(invPair.id, invPair);
      paired.set(eePair.id, eePair);
      return { request: r, pairedForInviter: invPair, pairedForInvitee: eePair };
    },
    async hasActivePairingBetween() {
      return false;
    },
    async listSessions() {
      return [];
    },
    async logSession(uid, input) {
      return {
        id: randomUUID(),
        userId: uid,
        pairedDeviceId: input.pairedDeviceId ?? null,
        peerDeviceId: input.peerDeviceId,
        connectionType: "webrtc_p2p",
        candidateType: input.candidateType ?? null,
        rttMs: input.rttMs ?? null,
        bytesSent: input.bytesSent,
        bytesReceived: input.bytesReceived,
        disconnectReason: input.disconnectReason ?? null,
        startedAt: new Date().toISOString(),
        endedAt: input.endedAt ?? null,
      };
    },
    async recordDirectReceipt() {},
  };
}

function connectSocket(url: string, token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const s = createClient(url, {
      path: "/socket.io",
      transports: ["websocket"],
      auth: { token, deviceId: randomUUID() },
    });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

describe("@nodus/api Phase 4 nearby pairing, TURN creds & signaling", () => {
  let httpServer: ReturnType<typeof createServer>;
  let realtime: RealtimeHub | null = null;
  let baseUrl = "";
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const env = loadEnv({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      WEB_ORIGIN: "http://localhost:3000",
      STUN_URLS: "stun:stun.example.com:3478",
      TURN_URLS: "turn:turn.example.com:3478",
      TURN_AUTH_SECRET: "super-secret-coturn-key-never-exposed",
    });
    const logger = createLogger("silent");
    const nodusStore = {
      isConfigured: () => true,
      pingDb: async () => true,
      isAuthSessionRevoked: async () => false,
      getSettings: async () => ({ lastSeenVisibility: "everyone" }),
    } as unknown as NodusStore;
    const messagingStore = {
      isBlockedBetween: async () => ({ aBlockedB: false, bBlockedA: false }),
      listAcceptedPeerIds: async () => [],
    } as unknown as MessagingStore;
    const nearbyStore = makeInMemoryNearbyStore();
    const tokenVerifier = {
      async verify(token: string) {
        if (token === "tok-a") return { userId: ALICE, role: "user" as const };
        if (token === "tok-b") return { userId: BOB, role: "user" as const };
        if (token === "tok-c") return { userId: CHARLIE, role: "user" as const };
        throw new AppError(401, "UNAUTHORIZED", "Invalid");
      },
    };

    app = createApp({
      env,
      logger,
      store: nodusStore,
      messagingStore,
      nearbyStore,
      redis: null,
      tokenVerifier,
      getRealtime: () => realtime,
    });
    httpServer = createServer(app);
    realtime = attachSocketServer({
      httpServer,
      env,
      logger,
      store: nodusStore,
      messagingStore,
      nearbyStore,
      redis: null,
      tokenVerifier,
    });
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await realtime?.close();
    httpServer.close();
  });

  it("issues short-lived TURN credentials without exposing TURN_AUTH_SECRET", () => {
    const cfg = buildIceConfiguration(
      loadEnv({
        STUN_URLS: "stun:stun.l.google.com:19302,stun1.l.google.com:19302",
        TURN_URLS: "turn:turn.example.com:3478",
        TURN_AUTH_SECRET: "top-secret-permanent-key",
        TURN_CREDENTIAL_TTL_SEC: "600",
      }),
      ALICE
    );
    expect(cfg.hasTurn).toBe(true);
    expect(cfg.iceServers[0]?.urls).toEqual([
      "stun:stun.l.google.com:19302",
      "stun:stun1.l.google.com:19302",
    ]);
    expect(JSON.stringify(cfg)).not.toContain("top-secret-permanent-key");
    const turnEntry = cfg.iceServers.find((s) => s.username);
    expect(turnEntry?.username).toMatch(/^\d+:/);

    // Static TURN provider support (e.g., Metered.ca / ExpressTURN / Cloudflare static creds)
    const staticCfg = buildIceConfiguration(
      loadEnv({
        STUN_URLS: "",
        TURN_URLS: "turn:static.example.com:3478,turns:static.example.com:5349?transport=tcp",
        TURN_USERNAME: "static-user",
        TURN_CREDENTIAL: "static-pass",
      }),
      ALICE
    );
    expect(staticCfg.hasTurn).toBe(true);
    expect(staticCfg.iceServers[0]?.urls).toEqual([
      "stun:stun.l.google.com:19302",
      "stun:stun1.l.google.com:19302",
      "stun:stun2.l.google.com:19302",
    ]);
    const staticTurn = staticCfg.iceServers.find((s) => s.username === "static-user");
    expect(staticTurn?.credential).toBe("static-pass");
  });

  it("enforces pairing approval, nonce replay rejection, authorized signaling, and revocation", async () => {
    const sockA = await connectSocket(baseUrl, "tok-a");
    const sockB = await connectSocket(baseUrl, "tok-b");
    const sockC = await connectSocket(baseUrl, "tok-c");

    // Unpaired peer C CANNOT send WebRTC signal to A
    const unauthAck = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
      sockC.emit(
        NEARBY_SOCKET_EVENTS.SIGNAL,
        {
          targetUserId: ALICE,
          sessionId: "sess-12345678",
          signal: { type: "offer", sdp: "v=0" },
        },
        resolve
      )
    );
    expect(unauthAck.ok).toBe(false);
    expect(unauthAck.error).toBe("UNAUTHORIZED_PEER");

    // A creates pairing invitation -> B approves
    const createRes = await request(app)
      .post("/api/v1/nearby/pairing-requests")
      .set("Authorization", "Bearer tok-a")
      .send({
        deviceId: DEV_A,
        deviceName: "Alice Laptop",
        safetyFingerprint: "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",
      });
    expect(createRes.status).toBe(201);
    const pr = createRes.body.data.request as PairingRequestRecord;

    const approveRes = await request(app)
      .post(`/api/v1/nearby/pairing-requests/${pr.id}/respond`)
      .set("Authorization", "Bearer tok-b")
      .send({
        action: "approve",
        deviceId: DEV_B,
        deviceName: "Bob Phone",
        platform: "web",
        safetyFingerprint: "1111-2222-3333-4444-5555-6666",
        nonce: pr.nonce,
      });
    expect(approveRes.status).toBe(200);
    const bobPairId = approveRes.body.data.pairedDevice.id as string;

    // Replay attempt rejected with 409 CONFLICT
    const replayRes = await request(app)
      .post(`/api/v1/nearby/pairing-requests/${pr.id}/respond`)
      .set("Authorization", "Bearer tok-c")
      .send({
        action: "approve",
        deviceId: randomUUID(),
        deviceName: "Eve",
        platform: "web",
        safetyFingerprint: "DEAD-BEEF-0000-1111-2222-3333",
        nonce: pr.nonce,
      });
    expect(replayRes.status).toBe(409);

    // Now trusted pair A <-> B can relay WebRTC offer
    const bSignalPromise = new Promise<{ fromUserId: string; signal: { type: string } }>((resolve) =>
      sockB.once(NEARBY_SOCKET_EVENTS.SIGNAL, resolve)
    );
    const sigAck = await new Promise<{ ok: boolean }>((resolve) =>
      sockA.emit(
        NEARBY_SOCKET_EVENTS.SIGNAL,
        {
          targetUserId: BOB,
          sessionId: "sess-pair-1234",
          signal: { type: "offer", sdp: "v=0\r\n" },
        },
        resolve
      )
    );
    expect(sigAck.ok).toBe(true);
    expect((await bSignalPromise).fromUserId).toBe(ALICE);

    // Revoke pairing -> subsequent signaling immediately blocked!
    const rev = await request(app)
      .delete(`/api/v1/nearby/paired-devices/${bobPairId}`)
      .set("Authorization", "Bearer tok-b");
    expect(rev.status).toBe(200);

    const postRevAck = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
      sockA.emit(
        NEARBY_SOCKET_EVENTS.SIGNAL,
        {
          targetUserId: BOB,
          sessionId: "sess-pair-9999",
          signal: { type: "offer", sdp: "v=0\r\n" },
        },
        resolve
      )
    );
    expect(postRevAck.ok).toBe(false);
    expect(postRevAck.error).toBe("UNAUTHORIZED_PEER");

    sockA.disconnect();
    sockB.disconnect();
    sockC.disconnect();
  });
});
