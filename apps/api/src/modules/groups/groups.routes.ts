import { Router } from "express";
import { z } from "zod";
import {
  CastPollVoteSchema,
  CreateBanSchema,
  CreateChannelSchema,
  CreateCommunitySchema,
  CreateGroupEventSchema,
  CreateGroupSchema,
  CreateInvitationSchema,
  CreateJoinRequestSchema,
  CreateModerationActionSchema,
  CreatePollSchema,
  GROUP_SOCKET_EVENTS,
  GroupCategorySchema,
  JoinByInvitationSchema,
  RespondJoinRequestSchema,
  RsvpEventSchema,
  TransferOwnershipSchema,
  UpdateGroupSchema,
  UpdateMemberRoleSchema,
} from "@nodus/shared-types";
import { AppError } from "../../lib/errors.js";
import {
  CACHE_PREFIX,
  CACHE_TTL,
  CacheKeys,
  invalidateCommunityCache,
  invalidateGroupCache,
  RedisCache,
} from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";
import type { GroupsStore } from "../../repositories/groups-store.js";

const IdParams = z.object({ id: z.string().uuid() });
const MemberParams = z.object({ id: z.string().uuid(), userId: z.string().uuid() });
const InviteParams = z.object({ id: z.string().uuid(), inviteId: z.string().uuid() });
const ReqParams = z.object({ id: z.string().uuid(), reqId: z.string().uuid() });
const PollParams = z.object({ pollId: z.string().uuid() });
const EventParams = z.object({ eventId: z.string().uuid() });
const ChannelParams = z.object({ channelId: z.string().uuid() });
const DiscoverQuery = z.object({
  q: z.string().max(80).optional(),
  category: GroupCategorySchema.optional(),
});

export function createGroupsRouter(
  groupsStore: GroupsStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null,
  cache: RedisCache = new RedisCache(null)
) {
  const router = Router();

  const emitToGroup = async (
    groupId: string,
    actorUserId: string,
    event: string,
    payload: Record<string, unknown>,
    extraUserIds: string[] = []
  ) => {
    const hub = getRealtime();
    if (!hub) return;
    try {
      const members = await groupsStore.listGroupMembers(groupId, actorUserId);
      const ids = [...new Set([...members.map((m) => m.userId), ...extraUserIds])];
      if (ids.length > 0) hub.emitToUsers(ids, event, payload);
    } catch {
      // Non-fatal real-time fan-out failure
    }
  };

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const groups = await cache.getOrSet(
        CacheKeys.groupsList(req.auth!.userId),
        CACHE_TTL.groupsList,
        () => groupsStore.listMyGroups(req.auth!.userId)
      );
      sendSuccess(res, { groups });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", authenticate, validate({ body: CreateGroupSchema }), async (req, res, next) => {
    try {
      const group = await groupsStore.createGroup(req.auth!.userId, req.body);
      const memberIds = [req.auth!.userId, ...req.body.initialMemberIds];
      await invalidateGroupCache(cache, group.id, {
        memberUserIds: memberIds,
        includeMembers: true,
      });
      getRealtime()?.emitToUsers(
        memberIds,
        GROUP_SOCKET_EVENTS.GROUP_CREATED,
        { group }
      );
      sendSuccess(res, { group }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.post("/invitations/join", authenticate, validate({ body: JoinByInvitationSchema }), async (req, res, next) => {
    try {
      const group = await groupsStore.joinByInvitation(req.auth!.userId, req.body.token);
      await invalidateGroupCache(cache, group.id, {
        memberUserIds: [req.auth!.userId],
        includeMembers: true,
      });
      void emitToGroup(group.id, req.auth!.userId, GROUP_SOCKET_EVENTS.MEMBER_JOINED, {
        groupId: group.id,
        userId: req.auth!.userId,
      });
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.post("/polls/:pollId/vote", authenticate, validate({ params: PollParams, body: CastPollVoteSchema }), async (req, res, next) => {
    try {
      const poll = await groupsStore.votePoll(String(req.params.pollId), req.auth!.userId, req.body.optionIds);
      await invalidateGroupCache(cache, poll.groupId, { includePolls: true });
      void emitToGroup(poll.groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.POLL_VOTE_CAST, {
        groupId: poll.groupId,
        pollId: poll.id,
      });
      sendSuccess(res, { poll });
    } catch (err) {
      next(err);
    }
  });

  router.post("/events/:eventId/rsvp", authenticate, validate({ params: EventParams, body: RsvpEventSchema }), async (req, res, next) => {
    try {
      const event = await groupsStore.rsvpEvent(String(req.params.eventId), req.auth!.userId, req.body.status);
      await invalidateGroupCache(cache, event.groupId, { includeEvents: true });
      void emitToGroup(event.groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.EVENT_UPDATED, {
        groupId: event.groupId,
        eventId: event.id,
      });
      sendSuccess(res, { event });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const group = await cache.getOrSet(
        CacheKeys.groupDetail(req.auth!.userId, groupId),
        CACHE_TTL.groupDetail,
        () => groupsStore.getGroupForUser(groupId, req.auth!.userId)
      );
      if (!group) throw new AppError(404, "NOT_FOUND", "Group not found.");
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id", authenticate, validate({ params: IdParams, body: UpdateGroupSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const group = await groupsStore.updateGroup(groupId, req.auth!.userId, req.body);
      await invalidateGroupCache(cache, groupId, { invalidateAllGroupLists: true });
      void emitToGroup(groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.GROUP_UPDATED, { group });
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const members = await groupsStore.deleteGroup(groupId, req.auth!.userId);
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: members,
        includeMembers: true,
        includePolls: true,
        includeEvents: true,
      });
      getRealtime()?.emitToUsers(members, GROUP_SOCKET_EVENTS.GROUP_DELETED, { groupId });
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/members", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const members = await cache.getOrSet(
        CacheKeys.groupMembers(req.auth!.userId, groupId),
        CACHE_TTL.groupMembers,
        () => groupsStore.listGroupMembers(groupId, req.auth!.userId)
      );
      sendSuccess(res, { members });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/members/:userId/role", authenticate, validate({ params: MemberParams, body: UpdateMemberRoleSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const member = await groupsStore.updateMemberRole(
        groupId,
        req.auth!.userId,
        String(req.params.userId),
        req.body.role,
        req.body.restrictionReason
      );
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: [String(req.params.userId)],
        includeMembers: true,
      });
      void emitToGroup(groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.MEMBER_ROLE_UPDATED, {
        groupId,
        userId: String(req.params.userId),
        role: req.body.role,
      });
      sendSuccess(res, { member });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/members/:userId", authenticate, validate({ params: MemberParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      await groupsStore.removeMember(groupId, req.auth!.userId, String(req.params.userId));
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: [String(req.params.userId)],
        includeMembers: true,
      });
      void emitToGroup(
        groupId,
        req.auth!.userId,
        GROUP_SOCKET_EVENTS.MEMBER_REMOVED,
        { groupId, userId: String(req.params.userId) },
        [String(req.params.userId)]
      );
      sendSuccess(res, { removed: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/leave", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      await groupsStore.leaveGroup(groupId, req.auth!.userId);
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: [req.auth!.userId],
        includeMembers: true,
      });
      sendSuccess(res, { left: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/transfer-ownership", authenticate, validate({ params: IdParams, body: TransferOwnershipSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      await groupsStore.transferOwnership(groupId, req.auth!.userId, req.body.newOwnerUserId);
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: [req.auth!.userId, req.body.newOwnerUserId],
        includeMembers: true,
      });
      void emitToGroup(groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.MEMBER_ROLE_UPDATED, {
        groupId,
        userId: req.body.newOwnerUserId,
        role: "owner",
      });
      sendSuccess(res, { transferred: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/invitations", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { invitations: await groupsStore.listInvitations(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/invitations", authenticate, validate({ params: IdParams, body: CreateInvitationSchema }), async (req, res, next) => {
    try {
      const invitation = await groupsStore.createInvitation(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { invitation }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/invitations/:inviteId", authenticate, validate({ params: InviteParams }), async (req, res, next) => {
    try {
      await groupsStore.revokeInvitation(String(req.params.id), req.auth!.userId, String(req.params.inviteId));
      sendSuccess(res, { revoked: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/join-requests", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { requests: await groupsStore.listJoinRequests(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/join-requests", authenticate, validate({ params: IdParams, body: CreateJoinRequestSchema }), async (req, res, next) => {
    try {
      const request = await groupsStore.createJoinRequest(String(req.params.id), req.auth!.userId, req.body.note);
      sendSuccess(res, { request }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/join-requests/:reqId/respond", authenticate, validate({ params: ReqParams, body: RespondJoinRequestSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const request = await groupsStore.respondJoinRequest(groupId, req.auth!.userId, String(req.params.reqId), req.body.action);
      await invalidateGroupCache(cache, groupId, {
        invalidateAllGroupLists: req.body.action === "approve",
        includeMembers: req.body.action === "approve",
      });
      sendSuccess(res, { request });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/bans", authenticate, validate({ params: IdParams, body: CreateBanSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      await groupsStore.banMember(groupId, req.auth!.userId, req.body.userId, req.body.reason, req.body.durationHours);
      await invalidateGroupCache(cache, groupId, {
        memberUserIds: [req.body.userId],
        includeMembers: true,
      });
      sendSuccess(res, { banned: true }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/bans/:userId", authenticate, validate({ params: MemberParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      await groupsStore.unbanMember(groupId, req.auth!.userId, String(req.params.userId));
      await invalidateGroupCache(cache, groupId, { includeMembers: true });
      sendSuccess(res, { unbanned: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/moderation", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { actions: await groupsStore.listModerationActions(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/moderation", authenticate, validate({ params: IdParams, body: CreateModerationActionSchema }), async (req, res, next) => {
    try {
      const action = await groupsStore.createModerationAction(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { action }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/polls", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const polls = await cache.getOrSet(
        CacheKeys.groupPolls(req.auth!.userId, groupId),
        CACHE_TTL.groupPolls,
        () => groupsStore.listPolls(groupId, req.auth!.userId)
      );
      sendSuccess(res, { polls });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/polls", authenticate, validate({ params: IdParams, body: CreatePollSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const poll = await groupsStore.createPoll(groupId, req.auth!.userId, req.body);
      await invalidateGroupCache(cache, groupId, { includePolls: true });
      void emitToGroup(groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.POLL_CREATED, { groupId, poll });
      sendSuccess(res, { poll }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/events", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const events = await cache.getOrSet(
        CacheKeys.groupEvents(req.auth!.userId, groupId),
        CACHE_TTL.groupEvents,
        () => groupsStore.listEvents(groupId, req.auth!.userId)
      );
      sendSuccess(res, { events });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/events", authenticate, validate({ params: IdParams, body: CreateGroupEventSchema }), async (req, res, next) => {
    try {
      const groupId = String(req.params.id);
      const event = await groupsStore.createEvent(groupId, req.auth!.userId, req.body);
      await invalidateGroupCache(cache, groupId, { includeEvents: true });
      void emitToGroup(groupId, req.auth!.userId, GROUP_SOCKET_EVENTS.EVENT_CREATED, { groupId, event });
      sendSuccess(res, { event }, 201);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createCommunitiesRouter(
  groupsStore: GroupsStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  cache: RedisCache = new RedisCache(null)
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const communities = await cache.getOrSet(
        CacheKeys.communitiesList(req.auth!.userId),
        CACHE_TTL.communitiesList,
        () => groupsStore.listMyCommunities(req.auth!.userId)
      );
      sendSuccess(res, { communities });
    } catch (err) {
      next(err);
    }
  });

  router.get("/discover", authenticate, validate({ query: DiscoverQuery }), async (req, res, next) => {
    try {
      const q = req.query.q ? String(req.query.q) : undefined;
      const category = req.query.category as z.infer<typeof GroupCategorySchema> | undefined;
      const communities = await cache.getOrSet(
        CacheKeys.communitiesDiscover(q, category),
        CACHE_TTL.communitiesDiscover,
        () => groupsStore.discoverPublicCommunities(q, category)
      );
      sendSuccess(res, { communities });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", authenticate, validate({ body: CreateCommunitySchema }), async (req, res, next) => {
    try {
      const community = await groupsStore.createCommunity(req.auth!.userId, req.body);
      await invalidateCommunityCache(cache, community.id, {
        userId: req.auth!.userId,
        includeDiscover: true,
        includeChannels: true,
      });
      sendSuccess(res, { community }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const communityId = String(req.params.id);
      const community = await cache.getOrSet(
        CacheKeys.communityDetail(req.auth!.userId, communityId),
        CACHE_TTL.communityDetail,
        () => groupsStore.getCommunityForUser(communityId, req.auth!.userId)
      );
      if (!community) throw new AppError(404, "NOT_FOUND", "Community not found.");
      sendSuccess(res, { community });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/join", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const communityId = String(req.params.id);
      const community = await groupsStore.joinPublicCommunity(communityId, req.auth!.userId);
      await invalidateCommunityCache(cache, communityId, {
        userId: req.auth!.userId,
        includeDiscover: true,
      });
      sendSuccess(res, { community });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/channels", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const communityId = String(req.params.id);
      const channels = await cache.getOrSet(
        CacheKeys.communityChannels(req.auth!.userId, communityId),
        CACHE_TTL.communityChannels,
        () => groupsStore.listChannels(communityId, req.auth!.userId)
      );
      sendSuccess(res, { channels });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/channels", authenticate, validate({ params: IdParams, body: CreateChannelSchema }), async (req, res, next) => {
    try {
      const communityId = String(req.params.id);
      const channel = await groupsStore.createChannel(communityId, req.auth!.userId, req.body);
      await invalidateCommunityCache(cache, communityId, { includeChannels: true });
      sendSuccess(res, { channel }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/channels/:channelId", authenticate, validate({ params: ChannelParams }), async (req, res, next) => {
    try {
      await groupsStore.deleteChannel(String(req.params.channelId), req.auth!.userId);
      await cache.delByPrefix(`${CACHE_PREFIX}comm:channels:`);
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
