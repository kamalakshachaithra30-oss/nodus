import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  roleHasPermission,
  type ChannelRecord,
  type CommunityRecord,
  type GroupEventRecord,
  type GroupInvitationRecord,
  type GroupMemberRecord,
  type GroupRecord,
  type GroupRole,
  type JoinRequestRecord,
  type ModerationActionRecord,
  type PollRecord,
} from "@nodus/shared-types";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { AppError } from "./lib/errors.js";
import type { GroupsStore } from "./repositories/groups-store.js";
import type { NodusStore } from "./repositories/store.js";

const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAROL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function createTestGroupsStore(): GroupsStore {
  const groups = new Map<string, GroupRecord>();
  const members = new Map<string, Map<string, GroupRole>>(); // groupId -> userId -> role
  const bans = new Map<string, Set<string>>();
  const invites = new Map<string, { rec: GroupInvitationRecord; token: string }>();
  const communities = new Map<string, CommunityRecord>();
  const commMembers = new Map<string, Map<string, GroupRole>>();
  const channels = new Map<string, ChannelRecord>();
  const polls = new Map<string, PollRecord>();
  const events = new Map<string, GroupEventRecord>();
  const modLogs = new Map<string, ModerationActionRecord[]>();

  const requireRole = (gid: string, uid: string, perm?: Parameters<typeof roleHasPermission>[1]) => {
    const r = members.get(gid)?.get(uid);
    if (!r) throw new AppError(403, "FORBIDDEN", "Not a member.");
    if (perm && !roleHasPermission(r, perm)) throw new AppError(403, "FORBIDDEN", "Permission denied.");
    return r;
  };

  return {
    async listMyGroups(uid) {
      return [...groups.values()]
        .filter((g) => members.get(g.id)?.has(uid))
        .map((g) => ({ ...g, myRole: members.get(g.id)!.get(uid)!, memberCount: members.get(g.id)!.size }));
    },
    async createGroup(uid, input) {
      const id = randomUUID();
      const rec: GroupRecord = {
        id,
        conversationId: randomUUID(),
        communityId: input.communityId ?? null,
        name: input.name,
        description: input.description,
        avatarUrl: null,
        category: input.category,
        visibility: input.visibility,
        rules: input.rules,
        historyVisibleToNewMembers: input.historyVisibleToNewMembers,
        keyEpoch: 1,
        memberCount: 1 + input.initialMemberIds.filter((m) => m !== uid).length,
        myRole: "owner",
        createdBy: uid,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      groups.set(id, rec);
      const m = new Map<string, GroupRole>([[uid, "owner"]]);
      for (const mid of input.initialMemberIds) if (mid !== uid) m.set(mid, "member");
      members.set(id, m);
      return rec;
    },
    async getGroupForUser(gid, uid) {
      const g = groups.get(gid);
      if (!g) return null;
      const r = members.get(gid)?.get(uid) ?? null;
      if (!r && g.visibility !== "public") return null;
      return { ...g, myRole: r, memberCount: members.get(gid)?.size ?? 0 };
    },
    async updateGroup(gid, uid, patch) {
      requireRole(gid, uid, "manage_settings");
      const next = { ...groups.get(gid)!, ...patch };
      groups.set(gid, next);
      return next;
    },
    async deleteGroup(gid, uid) {
      requireRole(gid, uid, "delete_group");
      const ids = [...(members.get(gid)?.keys() ?? [])];
      groups.delete(gid);
      members.delete(gid);
      return ids;
    },
    async listGroupMembers(gid, uid) {
      requireRole(gid, uid);
      return [...members.get(gid)!.entries()].map(([u, role]) => ({
        userId: u,
        username: `u_${u.slice(0, 4)}`,
        displayName: u,
        avatarUrl: null,
        role,
        restrictionReason: null,
        joinedAt: new Date().toISOString(),
      })) as GroupMemberRecord[];
    },
    async updateMemberRole(gid, actor, target, role) {
      requireRole(gid, actor, role === "restricted" ? "restrict_members" : "manage_roles");
      if (actor === target) throw new AppError(403, "FORBIDDEN", "Cannot change own role.");
      if (members.get(gid)?.get(target) === "owner") throw new AppError(403, "FORBIDDEN", "Cannot demote owner.");
      members.get(gid)!.set(target, role);
      return { userId: target, username: "u", displayName: "u", avatarUrl: null, role, restrictionReason: null, joinedAt: new Date().toISOString() };
    },
    async removeMember(gid, actor, target) {
      requireRole(gid, actor, "remove_members");
      members.get(gid)!.delete(target);
      groups.get(gid)!.keyEpoch += 1;
    },
    async leaveGroup(gid, uid) {
      const r = requireRole(gid, uid);
      if (r === "owner") throw new AppError(400, "VALIDATION_ERROR", "Transfer ownership first.");
      members.get(gid)!.delete(uid);
      groups.get(gid)!.keyEpoch += 1;
    },
    async transferOwnership(gid, owner, nextOwner) {
      requireRole(gid, owner, "transfer_ownership");
      members.get(gid)!.set(owner, "admin");
      members.get(gid)!.set(nextOwner, "owner");
    },
    async createInvitation(gid, uid, opts) {
      requireRole(gid, uid, "manage_invitations");
      const token = `inv_${randomUUID().replaceAll("-", "")}`;
      const rec: GroupInvitationRecord = {
        id: randomUUID(),
        groupId: gid,
        maxUses: opts.maxUses ?? null,
        usesCount: 0,
        expiresAt: new Date(Date.now() + opts.expiresInHours * 3600_000).toISOString(),
        revokedAt: null,
        createdAt: new Date().toISOString(),
      };
      invites.set(token, { rec, token });
      return { ...rec, token };
    },
    async listInvitations(gid, uid) {
      requireRole(gid, uid, "manage_invitations");
      return [...invites.values()].filter((v) => v.rec.groupId === gid).map((v) => v.rec);
    },
    async revokeInvitation(gid, uid, inviteId) {
      requireRole(gid, uid, "manage_invitations");
      for (const v of invites.values()) {
        if (v.rec.id === inviteId) v.rec.revokedAt = new Date().toISOString();
      }
    },
    async joinByInvitation(uid, token) {
      const entry = invites.get(token);
      if (!entry || entry.rec.revokedAt) throw new AppError(404, "NOT_FOUND", "Invalid or revoked.");
      if (entry.rec.maxUses !== null && entry.rec.usesCount >= entry.rec.maxUses) {
        throw new AppError(400, "VALIDATION_ERROR", "Max uses reached.");
      }
      if (bans.get(entry.rec.groupId)?.has(uid)) throw new AppError(403, "FORBIDDEN", "Banned.");
      members.get(entry.rec.groupId)!.set(uid, "member");
      entry.rec.usesCount += 1;
      groups.get(entry.rec.groupId)!.keyEpoch += 1;
      return groups.get(entry.rec.groupId)!;
    },
    async createJoinRequest(gid, uid, note): Promise<JoinRequestRecord> {
      return { id: randomUUID(), groupId: gid, userId: uid, username: "u", displayName: "u", note, status: "pending", createdAt: new Date().toISOString() };
    },
    async listJoinRequests(gid, uid) {
      requireRole(gid, uid, "approve_join_requests");
      return [];
    },
    async respondJoinRequest(gid, uid, rid, action): Promise<JoinRequestRecord> {
      requireRole(gid, uid, "approve_join_requests");
      return { id: rid, groupId: gid, userId: CAROL, username: "c", displayName: "c", note: "", status: action === "approve" ? "approved" : "rejected", createdAt: new Date().toISOString() };
    },
    async banMember(gid, actor, target) {
      requireRole(gid, actor, "ban_members");
      if (!bans.has(gid)) bans.set(gid, new Set());
      bans.get(gid)!.add(target);
      members.get(gid)!.delete(target);
      groups.get(gid)!.keyEpoch += 1;
    },
    async unbanMember(gid, actor, target) {
      requireRole(gid, actor, "ban_members");
      bans.get(gid)?.delete(target);
    },
    async createModerationAction(gid, actor, input) {
      requireRole(gid, actor, "restrict_members");
      const rec: ModerationActionRecord = { id: randomUUID(), groupId: gid, actorUserId: actor, targetUserId: input.targetUserId ?? null, targetMessageId: input.targetMessageId ?? null, actionType: input.actionType, reason: input.reason, createdAt: new Date().toISOString() };
      modLogs.set(gid, [rec, ...(modLogs.get(gid) ?? [])]);
      return rec;
    },
    async listModerationActions(gid, actor) {
      requireRole(gid, actor, "restrict_members");
      return modLogs.get(gid) ?? [];
    },
    async listPolls(gid, uid) {
      requireRole(gid, uid);
      return [...polls.values()].filter((p) => p.groupId === gid);
    },
    async createPoll(gid, uid, input) {
      requireRole(gid, uid, "create_polls");
      const id = randomUUID();
      const poll: PollRecord = {
        id,
        groupId: gid,
        question: input.question,
        allowMultiple: input.allowMultiple,
        isAnonymous: input.isAnonymous,
        closesAt: input.closesAt ?? null,
        createdBy: uid,
        createdAt: new Date().toISOString(),
        options: input.options.map((text) => ({ id: randomUUID(), text, voteCount: 0, votedByMe: false })),
      };
      polls.set(id, poll);
      return poll;
    },
    async votePoll(pollId, uid, optionIds) {
      const p = polls.get(pollId)!;
      requireRole(p.groupId, uid, "vote_polls");
      if (!p.allowMultiple && optionIds.length > 1) throw new AppError(400, "VALIDATION_ERROR", "Single choice only.");
      for (const o of p.options) {
        if (optionIds.includes(o.id) && !o.votedByMe) { o.voteCount += 1; o.votedByMe = true; }
      }
      return p;
    },
    async listEvents(gid, uid) {
      requireRole(gid, uid);
      return [...events.values()].filter((e) => e.groupId === gid);
    },
    async createEvent(gid, uid, input) {
      requireRole(gid, uid, "create_events");
      const id = randomUUID();
      const ev: GroupEventRecord = { id, groupId: gid, ...input, endsAt: input.endsAt ?? null, createdBy: uid, counts: { going: 0, maybe: 0, declined: 0 }, myRsvp: null, createdAt: new Date().toISOString() };
      events.set(id, ev);
      return ev;
    },
    async rsvpEvent(eid, uid, status) {
      const ev = events.get(eid)!;
      requireRole(ev.groupId, uid);
      ev.counts[status] += 1;
      ev.myRsvp = status;
      return ev;
    },
    async listMyCommunities(uid) {
      return [...communities.values()].filter((c) => commMembers.get(c.id)?.has(uid));
    },
    async discoverPublicCommunities() {
      return [...communities.values()].filter((c) => c.visibility === "public");
    },
    async createCommunity(uid, input) {
      const id = randomUUID();
      const comm: CommunityRecord = { id, ...input, logoUrl: null, coverUrl: null, ownerId: uid, memberCount: 1, channelCount: 0, myRole: "owner", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      communities.set(id, comm);
      commMembers.set(id, new Map([[uid, "owner"]]));
      return comm;
    },
    async getCommunityForUser(cid, uid) {
      const c = communities.get(cid);
      if (!c) return null;
      if (c.visibility !== "public" && !commMembers.get(cid)?.has(uid)) return null;
      return c;
    },
    async joinPublicCommunity(cid, uid) {
      const c = communities.get(cid)!;
      if (c.visibility !== "public") throw new AppError(403, "FORBIDDEN", "Private community.");
      commMembers.get(cid)!.set(uid, "member");
      return c;
    },
    async listChannels(cid, uid) {
      const c = communities.get(cid);
      if (!c || (c.visibility !== "public" && !commMembers.get(cid)?.has(uid))) throw new AppError(403, "FORBIDDEN", "Denied.");
      return [...channels.values()].filter((ch) => ch.communityId === cid);
    },
    async createChannel(cid, uid, input) {
      const role = commMembers.get(cid)?.get(uid);
      if (!role || !roleHasPermission(role, "manage_settings")) throw new AppError(403, "FORBIDDEN", "Admin required.");
      const id = randomUUID();
      const ch: ChannelRecord = { id, communityId: cid, conversationId: randomUUID(), ...input, createdAt: new Date().toISOString() };
      channels.set(id, ch);
      return ch;
    },
    async deleteChannel(chid, uid) {
      const ch = channels.get(chid)!;
      const role = commMembers.get(ch.communityId)?.get(uid);
      if (!role || !roleHasPermission(role, "manage_settings")) throw new AppError(403, "FORBIDDEN", "Admin required.");
      channels.delete(chid);
    },
  };
}

describe("@nodus/api Phase 7 groups, RBAC, invitations, bans, polls & communities", () => {
  const dummyStore = {
    isConfigured: () => true,
    isAuthSessionRevoked: async () => false,
  } as unknown as NodusStore;

  const app = createApp({
    env: loadEnv({ NODE_ENV: "test", LOG_LEVEL: "silent", WEB_ORIGIN: "http://localhost:3000" }),
    logger: createLogger("silent"),
    store: dummyStore,
    groupsStore: createTestGroupsStore(),
    redis: null,
    tokenVerifier: {
      async verify(tok: string) {
        const map: Record<string, string> = { a: ALICE, b: BOB, c: CAROL };
        return { userId: map[tok] ?? ALICE, email: `${tok}@example.com`, sessionId: `s-${tok}`, role: "user" };
      },
    },
  });

  it("enforces RBAC, single-use invites, bans blocking rejoin, key epoch bumps, private community isolation, polls & events", async () => {
    // Alice creates a private group with Bob
    const created = await request(app)
      .post("/api/v1/groups")
      .set("Authorization", "Bearer a")
      .send({ name: "Core Engineering", category: "teams", visibility: "private", initialMemberIds: [BOB] });
    expect(created.status).toBe(201);
    const gid = created.body.data.group.id;
    expect(created.body.data.group.keyEpoch).toBe(1);

    // Bob (member) cannot self-promote or delete group (403!)
    const escalate = await request(app)
      .patch(`/api/v1/groups/${gid}/members/${BOB}/role`)
      .set("Authorization", "Bearer b")
      .send({ role: "admin" });
    expect(escalate.status).toBe(403);
    const badDel = await request(app).delete(`/api/v1/groups/${gid}`).set("Authorization", "Bearer b");
    expect(badDel.status).toBe(403);

    // Alice creates a single-use invite; Carol joins; second reuse fails!
    const inv = await request(app)
      .post(`/api/v1/groups/${gid}/invitations`)
      .set("Authorization", "Bearer a")
      .send({ maxUses: 1, expiresInHours: 24 });
    expect(inv.status).toBe(201);
    const token = inv.body.data.invitation.token;

    const join1 = await request(app).post("/api/v1/groups/invitations/join").set("Authorization", "Bearer c").send({ token });
    expect(join1.status).toBe(200);
    expect(join1.body.data.group.keyEpoch).toBe(2);

    const joinReuse = await request(app).post("/api/v1/groups/invitations/join").set("Authorization", "Bearer c").send({ token });
    expect(joinReuse.status).toBe(400);

    // Banning Carol bumps keyEpoch and blocks rejoining even with a fresh invite!
    const ban = await request(app)
      .post(`/api/v1/groups/${gid}/bans`)
      .set("Authorization", "Bearer a")
      .send({ userId: CAROL, reason: "Spam" });
    expect(ban.status).toBe(201);
    const inv2 = await request(app).post(`/api/v1/groups/${gid}/invitations`).set("Authorization", "Bearer a").send({ maxUses: 5, expiresInHours: 24 });
    const rejoinBanned = await request(app).post("/api/v1/groups/invitations/join").set("Authorization", "Bearer c").send({ token: inv2.body.data.invitation.token });
    expect(rejoinBanned.status).toBe(403);

    // Single-choice poll rejects multi-option vote
    const poll = await request(app).post(`/api/v1/groups/${gid}/polls`).set("Authorization", "Bearer a").send({
      question: "Ship Phase 7?",
      options: ["Yes", "Now"],
      allowMultiple: false,
    });
    expect(poll.status).toBe(201);
    const badVote = await request(app)
      .post(`/api/v1/groups/polls/${poll.body.data.poll.id}/vote`)
      .set("Authorization", "Bearer b")
      .send({ optionIds: [poll.body.data.poll.options[0].id, poll.body.data.poll.options[1].id] });
    expect(badVote.status).toBe(400);
    const goodVote = await request(app)
      .post(`/api/v1/groups/polls/${poll.body.data.poll.id}/vote`)
      .set("Authorization", "Bearer b")
      .send({ optionIds: [poll.body.data.poll.options[0].id] });
    expect(goodVote.status).toBe(200);
    expect(goodVote.body.data.poll.options[0].voteCount).toBe(1);

    // Private community hidden from non-member Carol & discover search
    const comm = await request(app).post("/api/v1/communities").set("Authorization", "Bearer a").send({
      name: "Secret Lab",
      visibility: "private",
      category: "teams",
    });
    expect(comm.status).toBe(201);
    const discover = await request(app).get("/api/v1/communities/discover").set("Authorization", "Bearer c");
    expect(discover.body.data.communities.length).toBe(0);
    const privateRead = await request(app).get(`/api/v1/communities/${comm.body.data.community.id}`).set("Authorization", "Bearer c");
    expect(privateRead.status).toBe(404);
  });
});
