import type {
  ChannelRecord,
  ChannelType,
  CommunityRecord,
  CommunityVisibility,
  GroupCategory,
  GroupEventRecord,
  GroupInvitationRecord,
  GroupMemberRecord,
  GroupRecord,
  GroupRole,
  JoinRequestRecord,
  ModerationActionRecord,
  PollRecord,
} from "@nodus/shared-types";

export interface GroupsStore {
  // Groups
  listMyGroups(userId: string): Promise<GroupRecord[]>;
  createGroup(
    userId: string,
    input: {
      name: string;
      description: string;
      category: GroupCategory;
      customCategory?: string;
      visibility: CommunityVisibility;
      rules: string;
      communityId?: string | null;
      initialMemberIds: string[];
      historyVisibleToNewMembers: boolean;
    }
  ): Promise<GroupRecord>;
  getGroupForUser(groupId: string, userId: string): Promise<GroupRecord | null>;
  updateGroup(
    groupId: string,
    actorUserId: string,
    patch: Partial<Pick<GroupRecord, "name" | "description" | "category" | "visibility" | "rules" | "historyVisibleToNewMembers">>
  ): Promise<GroupRecord>;
  deleteGroup(groupId: string, actorUserId: string): Promise<string[]>;

  // Members & Roles
  listGroupMembers(groupId: string, actorUserId: string): Promise<GroupMemberRecord[]>;
  updateMemberRole(
    groupId: string,
    actorUserId: string,
    targetUserId: string,
    role: Exclude<GroupRole, "owner">,
    restrictionReason?: string
  ): Promise<GroupMemberRecord>;
  removeMember(groupId: string, actorUserId: string, targetUserId: string): Promise<void>;
  leaveGroup(groupId: string, userId: string): Promise<void>;
  transferOwnership(groupId: string, currentOwnerId: string, newOwnerId: string): Promise<void>;

  // Invitations & Join Requests
  createInvitation(
    groupId: string,
    actorUserId: string,
    opts: { maxUses?: number | null; expiresInHours: number }
  ): Promise<GroupInvitationRecord>;
  listInvitations(groupId: string, actorUserId: string): Promise<GroupInvitationRecord[]>;
  revokeInvitation(groupId: string, actorUserId: string, inviteId: string): Promise<void>;
  joinByInvitation(userId: string, rawToken: string): Promise<GroupRecord>;
  createJoinRequest(groupId: string, userId: string, note: string): Promise<JoinRequestRecord>;
  listJoinRequests(groupId: string, actorUserId: string): Promise<JoinRequestRecord[]>;
  respondJoinRequest(
    groupId: string,
    actorUserId: string,
    requestId: string,
    action: "approve" | "reject"
  ): Promise<JoinRequestRecord>;

  // Moderation & Bans
  banMember(
    groupId: string,
    actorUserId: string,
    targetUserId: string,
    reason: string,
    durationHours?: number | null
  ): Promise<void>;
  unbanMember(groupId: string, actorUserId: string, targetUserId: string): Promise<void>;
  createModerationAction(
    groupId: string,
    actorUserId: string,
    input: {
      targetUserId?: string | null;
      targetMessageId?: string | null;
      actionType: string;
      reason: string;
    }
  ): Promise<ModerationActionRecord>;
  listModerationActions(groupId: string, actorUserId: string): Promise<ModerationActionRecord[]>;

  // Polls & Events
  listPolls(groupId: string, userId: string): Promise<PollRecord[]>;
  createPoll(
    groupId: string,
    actorUserId: string,
    input: {
      question: string;
      options: string[];
      allowMultiple: boolean;
      isAnonymous: boolean;
      closesAt?: string | null;
    }
  ): Promise<PollRecord>;
  votePoll(pollId: string, userId: string, optionIds: string[]): Promise<PollRecord>;

  listEvents(groupId: string, userId: string): Promise<GroupEventRecord[]>;
  createEvent(
    groupId: string,
    actorUserId: string,
    input: {
      title: string;
      description: string;
      startsAt: string;
      endsAt?: string | null;
      locationOrLink: string;
    }
  ): Promise<GroupEventRecord>;
  rsvpEvent(
    eventId: string,
    userId: string,
    status: "going" | "maybe" | "declined"
  ): Promise<GroupEventRecord>;

  // Communities & Channels
  listMyCommunities(userId: string): Promise<CommunityRecord[]>;
  discoverPublicCommunities(query?: string, category?: GroupCategory): Promise<CommunityRecord[]>;
  createCommunity(
    userId: string,
    input: {
      name: string;
      description: string;
      category: GroupCategory;
      visibility: CommunityVisibility;
      rules: string;
    }
  ): Promise<CommunityRecord>;
  getCommunityForUser(communityId: string, userId: string): Promise<CommunityRecord | null>;
  joinPublicCommunity(communityId: string, userId: string): Promise<CommunityRecord>;
  listChannels(communityId: string, userId: string): Promise<ChannelRecord[]>;
  createChannel(
    communityId: string,
    actorUserId: string,
    input: {
      name: string;
      description: string;
      channelType: ChannelType;
      allowAttachments: boolean;
      slowModeSeconds: number;
      historyVisibleToNewMembers: boolean;
      requiresModeration: boolean;
      minRoleToSend: GroupRole;
    }
  ): Promise<ChannelRecord>;
  deleteChannel(channelId: string, actorUserId: string): Promise<void>;
}
