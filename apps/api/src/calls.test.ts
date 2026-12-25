import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  canTransitionCallState,
  classifyCallQuality,
  type CallPrivacySettingsRecord,
  type CallSessionRecord,
  type GroupCallRoomRecord,
} from "@nodus/shared-types";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { AppError } from "./lib/errors.js";
import type { CallsStore } from "./repositories/calls-store.js";
import type { NodusStore } from "./repositories/store.js";

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function createTestCallsStore(): CallsStore {
  const calls = new Map<string, CallSessionRecord>();
  const privacy = new Map<string, CallPrivacySettingsRecord>();
  const rooms = new Map<string, GroupCallRoomRecord>();

  const defaultPrivacy = (uid: string): CallPrivacySettingsRecord => ({
    userId: uid,
    allowCallsFrom: "everyone",
    allowGroupCalls: true,
    allowCommunityCalls: true,
    silenceUnknownCallers: false,
    doNotDisturb: false,
    updatedAt: new Date().toISOString(),
  });

  return {
    async getPrivacySettings(uid) { return privacy.get(uid) ?? defaultPrivacy(uid); },
    async updatePrivacySettings(uid, patch) {
      const next = { ...(privacy.get(uid) ?? defaultPrivacy(uid)), ...patch, updatedAt: new Date().toISOString() };
      privacy.set(uid, next);
      return next;
    },
    async listCallHistory(uid) {
      return [...calls.values()].filter((c) => c.initiatorUserId === uid || c.peerUserId === uid);
    },
    async getCall(cid, uid) {
      const c = calls.get(cid);
      if (!c || (c.initiatorUserId !== uid && c.peerUserId !== uid)) return null;
      return c;
    },
    async isCallParticipant(cid, uid) {
      const c = calls.get(cid);
      return Boolean(c && (c.initiatorUserId === uid || c.peerUserId === uid));
    },
    async initiateCall(p) {
      if (p.peerUserId && privacy.get(p.peerUserId)?.allowCallsFrom === "nobody") {
        throw new AppError(403, "FORBIDDEN", "Recipient is not accepting calls.");
      }
      const id = randomUUID();
      const rec: CallSessionRecord = {
        id,
        conversationId: p.conversationId,
        callType: p.callType,
        mediaKind: p.mediaKind,
        route: p.route,
        initiatorUserId: p.initiatorUserId,
        peerUserId: p.peerUserId,
        state: "RINGING",
        startedAt: new Date().toISOString(),
        connectedAt: null,
        endedAt: null,
        durationSec: null,
        endReason: null,
      };
      calls.set(id, rec);
      return rec;
    },
    async transitionCallState({ callId, actorUserId, nextState, endReason }) {
      const cur = calls.get(callId);
      if (!cur || (cur.initiatorUserId !== actorUserId && cur.peerUserId !== actorUserId)) {
        throw new AppError(404, "NOT_FOUND", "Call not found.");
      }
      if (!canTransitionCallState(cur.state, nextState)) {
        throw new AppError(409, "CONFLICT", `Invalid transition ${cur.state} -> ${nextState}`);
      }
      const next = { ...cur, state: nextState, endReason: endReason ?? null };
      calls.set(callId, next);
      return next;
    },
    async hideCallHistoryEntry() {},
    async createGroupRoom(p) {
      const id = randomUUID();
      const room: GroupCallRoomRecord = {
        id,
        conversationId: p.conversationId,
        callSessionId: randomUUID(),
        title: p.title,
        mediaKind: p.mediaKind,
        hostUserId: p.hostUserId,
        locked: p.locked,
        participantCount: 1,
        status: "active",
        sfuProvider: "livekit",
        createdAt: new Date().toISOString(),
      };
      rooms.set(id, room);
      return room;
    },
    async listActiveRoomsForConversation(convId) {
      return [...rooms.values()].filter((r) => r.conversationId === convId && r.status === "active");
    },
    async endGroupRoom(rid, uid) {
      const r = rooms.get(rid);
      if (!r || r.hostUserId !== uid) throw new AppError(403, "FORBIDDEN", "Host only.");
      r.status = "ended";
    },
  };
}

describe("@nodus/api Phase 8 voice/video calls & state machine", () => {
  const dummyStore = {
    isConfigured: () => true,
    isAuthSessionRevoked: async () => false,
  } as unknown as NodusStore;

  const app = createApp({
    env: loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" }),
    logger: createLogger("silent"),
    store: dummyStore,
    callsStore: createTestCallsStore(),
    redis: null,
    tokenVerifier: {
      async verify(tok: string) {
        return {
          userId: tok === "bob" ? BOB : ALICE,
          email: `${tok}@example.com`,
          sessionId: `s-${tok}`,
          role: "user",
        };
      },
    },
  });

  it("enforces call state machine, privacy blocking, honest SFU status & quality classification", async () => {
    expect(classifyCallQuality({ rttMs: 45, packetLossPct: 0.2 })).toBe("excellent");
    expect(classifyCallQuality({ rttMs: 250, packetLossPct: 4 })).toBe("fair");
    expect(classifyCallQuality({ rttMs: 600, packetLossPct: 12 })).toBe("poor");
    expect(classifyCallQuality({ rttMs: 50, packetLossPct: 0, reconnecting: true })).toBe("reconnecting");

    const sfu = await request(app).get("/api/v1/calls/sfu-status").set("Authorization", "Bearer alice");
    expect(sfu.status).toBe(200);
    expect(sfu.body.data.provider).toBe("livekit");
    expect(sfu.body.data.configured).toBe(false);

    // Initiate call -> Decline -> Attempting to reactivate (accept) MUST return 409 Conflict!
    const convId = randomUUID();
    const call = await request(app)
      .post("/api/v1/calls")
      .set("Authorization", "Bearer alice")
      .send({ conversationId: convId, mediaKind: "video", callType: "direct", recipientUserId: BOB });
    expect(call.status).toBe(201);
    const callId = call.body.data.call.id;

    const declined = await request(app).post(`/api/v1/calls/${callId}/decline`).set("Authorization", "Bearer bob");
    expect(declined.status).toBe(200);
    expect(declined.body.data.call.state).toBe("DECLINED");

    const invalidAccept = await request(app).post(`/api/v1/calls/${callId}/accept`).set("Authorization", "Bearer bob");
    expect(invalidAccept.status).toBe(409);

    // Initiate -> Accept -> Connected (both peers reporting connected idempotently) MUST return 200
    const call2 = await request(app)
      .post("/api/v1/calls")
      .set("Authorization", "Bearer alice")
      .send({ conversationId: convId, mediaKind: "audio", callType: "direct", recipientUserId: BOB });
    expect(call2.status).toBe(201);
    const call2Id = call2.body.data.call.id;

    const accepted = await request(app)
      .post(`/api/v1/calls/${call2Id}/accept`)
      .set("Authorization", "Bearer bob");
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.call.state).toBe("ACCEPTED");

    const conn1 = await request(app)
      .post(`/api/v1/calls/${call2Id}/connected`)
      .set("Authorization", "Bearer bob");
    expect(conn1.status).toBe(200);
    expect(conn1.body.data.call.state).toBe("CONNECTED");

    const conn2 = await request(app)
      .post(`/api/v1/calls/${call2Id}/connected`)
      .set("Authorization", "Bearer alice");
    expect(conn2.status).toBe(200);
    expect(conn2.body.data.call.state).toBe("CONNECTED");

    // Privacy setting `nobody` blocks future calls
    await request(app).patch("/api/v1/calls/privacy").set("Authorization", "Bearer bob").send({ allowCallsFrom: "nobody" });
    const blocked = await request(app)
      .post("/api/v1/calls")
      .set("Authorization", "Bearer alice")
      .send({ conversationId: convId, mediaKind: "audio", callType: "direct", recipientUserId: BOB });
    expect(blocked.status).toBe(403);
  });
});
