import { z } from "zod";

// -----------------------------------------------------------------------------
// Phase 7: Advanced Groups, Communities, Channels, Polls, Events & Moderation
//
// Core invariant:
//   Every group and community channel maps 1:1 to a canonical `conversation_id`
//   in `public.conversations` — ONE unified messaging engine across Web, Mobile,
//   Offline, Nearby, and Mesh!
// -----------------------------------------------------------------------------

export const GROUP_ROLES = ["owner", "admin", "moderator", "member", "restricted"] as const;
export const GroupRoleSchema = z.enum(GROUP_ROLES);
export type GroupRole = z.infer<typeof GroupRoleSchema>;

export const GROUP_CATEGORIES = [
  "friends",
  "family",
  "college",
  "classrooms",
  "organizations",
  "teams",
  "events",
  "gaming",
  "public_interest",
  "custom",
] as const;
export const GroupCategorySchema = z.enum(GROUP_CATEGORIES);
export type GroupCategory = z.infer<typeof GroupCategorySchema>;

export const COMMUNITY_VISIBILITIES = [
  "public",
  "private",
  "invite_only",
  "approval_required",
  "unlisted",
] as const;
export const CommunityVisibilitySchema = z.enum(COMMUNITY_VISIBILITIES);
export type CommunityVisibility = z.infer<typeof CommunityVisibilitySchema>;

export const CHANNEL_TYPES = [
  "general",
  "announcement",
  "readonly",
  "topic",
  "qa",
  "events",
  "media",
  "voice",
] as const;
export const ChannelTypeSchema = z.enum(CHANNEL_TYPES);
export type ChannelType = z.infer<typeof ChannelTypeSchema>;

export type GroupPermission =
  | "send_messages"
  | "share_media"
  | "create_polls"
  | "vote_polls"
  | "create_events"
  | "pin_messages"
  | "delete_any_message"
  | "manage_invitations"
  | "approve_join_requests"
  | "remove_members"
  | "ban_members"
  | "restrict_members"
  | "manage_roles"
  | "manage_settings"
  | "transfer_ownership"
  | "delete_group";

export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<GroupRole, ReadonlySet<GroupPermission>>> = {
  owner: new Set<GroupPermission>([
    "send_messages",
    "share_media",
    "create_polls",
    "vote_polls",
    "create_events",
    "pin_messages",
    "delete_any_message",
    "manage_invitations",
    "approve_join_requests",
    "remove_members",
    "ban_members",
    "restrict_members",
    "manage_roles",
    "manage_settings",
    "transfer_ownership",
    "delete_group",
  ]),
  admin: new Set<GroupPermission>([
    "send_messages",
    "share_media",
    "create_polls",
    "vote_polls",
    "create_events",
    "pin_messages",
    "delete_any_message",
    "manage_invitations",
    "approve_join_requests",
    "remove_members",
    "ban_members",
    "restrict_members",
    "manage_settings",
  ]),
  moderator: new Set<GroupPermission>([
    "send_messages",
    "share_media",
    "create_polls",
    "vote_polls",
    "pin_messages",
    "delete_any_message",
    "remove_members",
    "restrict_members",
  ]),
  member: new Set<GroupPermission>([
    "send_messages",
    "share_media",
    "create_polls",
    "vote_polls",
    "create_events",
  ]),
  restricted: new Set<GroupPermission>(["vote_polls"]),
};

export function roleHasPermission(role: GroupRole, perm: GroupPermission): boolean {
  return DEFAULT_ROLE_PERMISSIONS[role]?.has(perm) ?? false;
}

export const GROUP_SOCKET_EVENTS = {
  GROUP_CREATED: "group:created",
  GROUP_UPDATED: "group:updated",
  GROUP_DELETED: "group:deleted",
  MEMBER_JOINED: "group:member_joined",
  MEMBER_LEFT: "group:member_left",
  MEMBER_REMOVED: "group:member_removed",
  MEMBER_ROLE_UPDATED: "group:member_role_updated",
  INVITATION_CREATED: "group:invitation_created",
  JOIN_REQUEST_CREATED: "group:join_request_created",
  JOIN_REQUEST_RESPONDED: "group:join_request_responded",
  CHANNEL_CREATED: "community:channel_created",
  CHANNEL_UPDATED: "community:channel_updated",
  CHANNEL_DELETED: "community:channel_deleted",
  COMMUNITY_UPDATED: "community:updated",
  POLL_CREATED: "group:poll_created",
  POLL_VOTE_CAST: "group:poll_vote_cast",
  EVENT_CREATED: "group:event_created",
  EVENT_UPDATED: "group:event_updated",
  MODERATION_ACTION_CREATED: "group:moderation_action_created",
} as const;

// -----------------------------------------------------------------------------
// API Schemas
// -----------------------------------------------------------------------------
export const CreateGroupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).default(""),
  category: GroupCategorySchema.default("friends"),
  customCategory: z.string().trim().max(40).optional(),
  visibility: CommunityVisibilitySchema.default("private"),
  rules: z.string().trim().max(2000).default(""),
  communityId: z.string().uuid().nullable().optional(),
  initialMemberIds: z.array(z.string().uuid()).max(50).default([]),
  historyVisibleToNewMembers: z.boolean().default(false),
});
export type CreateGroupInput = z.infer<typeof CreateGroupSchema>;

export const UpdateGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    category: GroupCategorySchema.optional(),
    visibility: CommunityVisibilitySchema.optional(),
    rules: z.string().trim().max(2000).optional(),
    historyVisibleToNewMembers: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one field." });

export const UpdateMemberRoleSchema = z.object({
  role: z.enum(["admin", "moderator", "member", "restricted"]),
  restrictionReason: z.string().trim().max(240).optional(),
});

export const TransferOwnershipSchema = z.object({
  newOwnerUserId: z.string().uuid(),
});

export const CreateInvitationSchema = z.object({
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(720).default(168), // 7 days default
});

export const JoinByInvitationSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

export const CreateJoinRequestSchema = z.object({
  note: z.string().trim().max(300).default(""),
});

export const RespondJoinRequestSchema = z.object({
  action: z.enum(["approve", "reject"]),
});

export const CreateBanSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().min(2).max(280),
  durationHours: z.number().int().min(1).max(8760).nullable().optional(), // null = permanent
});

export const CreateModerationActionSchema = z.object({
  targetUserId: z.string().uuid().nullable().optional(),
  targetMessageId: z.string().uuid().nullable().optional(),
  actionType: z.enum(["warn", "restrict", "unrestrict", "remove", "temp_ban", "perm_ban", "unban", "message_removed", "appeal"]),
  reason: z.string().trim().min(2).max(400),
});

export const CreateCommunitySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).default(""),
  category: GroupCategorySchema.default("public_interest"),
  visibility: CommunityVisibilitySchema.default("private"),
  rules: z.string().trim().max(3000).default(""),
});

export const UpdateCommunitySchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(1000).optional(),
    category: GroupCategorySchema.optional(),
    visibility: CommunityVisibilitySchema.optional(),
    rules: z.string().trim().max(3000).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one field." });

export const CreateChannelSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(400).default(""),
  channelType: ChannelTypeSchema.default("general"),
  allowAttachments: z.boolean().default(true),
  slowModeSeconds: z.number().int().min(0).max(3600).default(0),
  historyVisibleToNewMembers: z.boolean().default(true),
  requiresModeration: z.boolean().default(false),
  minRoleToSend: GroupRoleSchema.default("member"),
});

export const UpdateChannelSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    description: z.string().trim().max(400).optional(),
    channelType: ChannelTypeSchema.optional(),
    allowAttachments: z.boolean().optional(),
    slowModeSeconds: z.number().int().min(0).max(3600).optional(),
    minRoleToSend: GroupRoleSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one field." });

export const CreatePollSchema = z.object({
  question: z.string().trim().min(3).max(240),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(10),
  allowMultiple: z.boolean().default(false),
  isAnonymous: z.boolean().default(false),
  closesAt: z.string().datetime().nullable().optional(),
});

export const CastPollVoteSchema = z.object({
  optionIds: z.array(z.string().uuid()).min(1).max(10),
});

export const CreateGroupEventSchema = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(""),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().nullable().optional(),
  locationOrLink: z.string().trim().max(300).default(""),
});

export const RsvpEventSchema = z.object({
  status: z.enum(["going", "maybe", "declined"]),
});

// -----------------------------------------------------------------------------
// Read Models
// -----------------------------------------------------------------------------
export interface GroupRecord {
  id: string;
  conversationId: string;
  communityId: string | null;
  name: string;
  description: string;
  avatarUrl: string | null;
  category: GroupCategory;
  visibility: CommunityVisibility;
  rules: string;
  historyVisibleToNewMembers: boolean;
  keyEpoch: number;
  memberCount: number;
  myRole: GroupRole | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMemberRecord {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: GroupRole;
  restrictionReason: string | null;
  joinedAt: string;
}

export interface GroupInvitationRecord {
  id: string;
  groupId: string;
  maxUses: number | null;
  usesCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  /** Returned ONLY once on creation! */
  token?: string;
}

export interface JoinRequestRecord {
  id: string;
  groupId: string;
  userId: string;
  username: string;
  displayName: string;
  note: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

export interface ModerationActionRecord {
  id: string;
  groupId: string;
  actorUserId: string;
  targetUserId: string | null;
  targetMessageId: string | null;
  actionType: string;
  reason: string;
  createdAt: string;
}

export interface CommunityRecord {
  id: string;
  name: string;
  description: string;
  logoUrl: string | null;
  coverUrl: string | null;
  category: GroupCategory;
  visibility: CommunityVisibility;
  rules: string;
  ownerId: string;
  memberCount: number;
  channelCount: number;
  myRole: GroupRole | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelRecord {
  id: string;
  communityId: string;
  conversationId: string;
  name: string;
  description: string;
  channelType: ChannelType;
  allowAttachments: boolean;
  slowModeSeconds: number;
  historyVisibleToNewMembers: boolean;
  requiresModeration: boolean;
  minRoleToSend: GroupRole;
  createdAt: string;
}

export interface PollRecord {
  id: string;
  groupId: string;
  question: string;
  allowMultiple: boolean;
  isAnonymous: boolean;
  closesAt: string | null;
  createdBy: string;
  createdAt: string;
  options: Array<{
    id: string;
    text: string;
    voteCount: number;
    votedByMe: boolean;
  }>;
}

export interface GroupEventRecord {
  id: string;
  groupId: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string | null;
  locationOrLink: string;
  createdBy: string;
  counts: { going: number; maybe: number; declined: number };
  myRsvp: "going" | "maybe" | "declined" | null;
  createdAt: string;
}
