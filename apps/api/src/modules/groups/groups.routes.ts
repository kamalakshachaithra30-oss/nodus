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
  getRealtime: () => RealtimeHub | null
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { groups: await groupsStore.listMyGroups(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", authenticate, validate({ body: CreateGroupSchema }), async (req, res, next) => {
    try {
      const group = await groupsStore.createGroup(req.auth!.userId, req.body);
      getRealtime()?.emitToUsers(
        [req.auth!.userId, ...req.body.initialMemberIds],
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
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.post("/polls/:pollId/vote", authenticate, validate({ params: PollParams, body: CastPollVoteSchema }), async (req, res, next) => {
    try {
      const poll = await groupsStore.votePoll(String(req.params.pollId), req.auth!.userId, req.body.optionIds);
      sendSuccess(res, { poll });
    } catch (err) {
      next(err);
    }
  });

  router.post("/events/:eventId/rsvp", authenticate, validate({ params: EventParams, body: RsvpEventSchema }), async (req, res, next) => {
    try {
      const event = await groupsStore.rsvpEvent(String(req.params.eventId), req.auth!.userId, req.body.status);
      sendSuccess(res, { event });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const group = await groupsStore.getGroupForUser(String(req.params.id), req.auth!.userId);
      if (!group) throw new AppError(404, "NOT_FOUND", "Group not found.");
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id", authenticate, validate({ params: IdParams, body: UpdateGroupSchema }), async (req, res, next) => {
    try {
      const group = await groupsStore.updateGroup(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { group });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const members = await groupsStore.deleteGroup(String(req.params.id), req.auth!.userId);
      getRealtime()?.emitToUsers(members, GROUP_SOCKET_EVENTS.GROUP_DELETED, { groupId: String(req.params.id) });
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/members", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { members: await groupsStore.listGroupMembers(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/members/:userId/role", authenticate, validate({ params: MemberParams, body: UpdateMemberRoleSchema }), async (req, res, next) => {
    try {
      const member = await groupsStore.updateMemberRole(
        String(req.params.id),
        req.auth!.userId,
        String(req.params.userId),
        req.body.role,
        req.body.restrictionReason
      );
      sendSuccess(res, { member });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/members/:userId", authenticate, validate({ params: MemberParams }), async (req, res, next) => {
    try {
      await groupsStore.removeMember(String(req.params.id), req.auth!.userId, String(req.params.userId));
      sendSuccess(res, { removed: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/leave", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      await groupsStore.leaveGroup(String(req.params.id), req.auth!.userId);
      sendSuccess(res, { left: true });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/transfer-ownership", authenticate, validate({ params: IdParams, body: TransferOwnershipSchema }), async (req, res, next) => {
    try {
      await groupsStore.transferOwnership(String(req.params.id), req.auth!.userId, req.body.newOwnerUserId);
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
      const request = await groupsStore.respondJoinRequest(String(req.params.id), req.auth!.userId, String(req.params.reqId), req.body.action);
      sendSuccess(res, { request });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/bans", authenticate, validate({ params: IdParams, body: CreateBanSchema }), async (req, res, next) => {
    try {
      await groupsStore.banMember(String(req.params.id), req.auth!.userId, req.body.userId, req.body.reason, req.body.durationHours);
      sendSuccess(res, { banned: true }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/bans/:userId", authenticate, validate({ params: MemberParams }), async (req, res, next) => {
    try {
      await groupsStore.unbanMember(String(req.params.id), req.auth!.userId, String(req.params.userId));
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
      sendSuccess(res, { polls: await groupsStore.listPolls(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/polls", authenticate, validate({ params: IdParams, body: CreatePollSchema }), async (req, res, next) => {
    try {
      const poll = await groupsStore.createPoll(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { poll }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/events", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { events: await groupsStore.listEvents(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/events", authenticate, validate({ params: IdParams, body: CreateGroupEventSchema }), async (req, res, next) => {
    try {
      const event = await groupsStore.createEvent(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { event }, 201);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createCommunitiesRouter(
  groupsStore: GroupsStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { communities: await groupsStore.listMyCommunities(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/discover", authenticate, validate({ query: DiscoverQuery }), async (req, res, next) => {
    try {
      const communities = await groupsStore.discoverPublicCommunities(
        req.query.q ? String(req.query.q) : undefined,
        req.query.category as z.infer<typeof GroupCategorySchema> | undefined
      );
      sendSuccess(res, { communities });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", authenticate, validate({ body: CreateCommunitySchema }), async (req, res, next) => {
    try {
      const community = await groupsStore.createCommunity(req.auth!.userId, req.body);
      sendSuccess(res, { community }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const community = await groupsStore.getCommunityForUser(String(req.params.id), req.auth!.userId);
      if (!community) throw new AppError(404, "NOT_FOUND", "Community not found.");
      sendSuccess(res, { community });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/join", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const community = await groupsStore.joinPublicCommunity(String(req.params.id), req.auth!.userId);
      sendSuccess(res, { community });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/channels", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { channels: await groupsStore.listChannels(String(req.params.id), req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/channels", authenticate, validate({ params: IdParams, body: CreateChannelSchema }), async (req, res, next) => {
    try {
      const channel = await groupsStore.createChannel(String(req.params.id), req.auth!.userId, req.body);
      sendSuccess(res, { channel }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/channels/:channelId", authenticate, validate({ params: ChannelParams }), async (req, res, next) => {
    try {
      await groupsStore.deleteChannel(String(req.params.channelId), req.auth!.userId);
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
