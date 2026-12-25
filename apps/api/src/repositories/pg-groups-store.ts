import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import {
  roleHasPermission,
  type ChannelRecord,
  type ChannelType,
  type CommunityRecord,
  type CommunityVisibility,
  type GroupCategory,
  type GroupEventRecord,
  type GroupInvitationRecord,
  type GroupMemberRecord,
  type GroupPermission,
  type GroupRecord,
  type GroupRole,
  type JoinRequestRecord,
  type ModerationActionRecord,
  type PollRecord,
} from "@nodus/shared-types";
import { AppError } from "../lib/errors.js";
import type { GroupsStore } from "./groups-store.js";

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function mapGroup(r: Record<string, unknown>): GroupRecord {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    communityId: r.community_id ? String(r.community_id) : null,
    name: String(r.name),
    description: String(r.description ?? ""),
    avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
    category: r.category as GroupCategory,
    visibility: r.visibility as CommunityVisibility,
    rules: String(r.rules ?? ""),
    historyVisibleToNewMembers: Boolean(r.history_visible_to_new_members),
    keyEpoch: Number(r.key_epoch ?? 1),
    memberCount: Number(r.member_count ?? 1),
    myRole: r.my_role ? (r.my_role as GroupRole) : null,
    createdBy: r.created_by ? String(r.created_by) : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

function mapCommunity(r: Record<string, unknown>): CommunityRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ""),
    logoUrl: r.logo_url ? String(r.logo_url) : null,
    coverUrl: r.cover_url ? String(r.cover_url) : null,
    category: r.category as GroupCategory,
    visibility: r.visibility as CommunityVisibility,
    rules: String(r.rules ?? ""),
    ownerId: String(r.owner_id),
    memberCount: Number(r.member_count ?? 1),
    channelCount: Number(r.channel_count ?? 0),
    myRole: r.my_role ? (r.my_role as GroupRole) : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

function mapChannel(r: Record<string, unknown>): ChannelRecord {
  return {
    id: String(r.id),
    communityId: String(r.community_id),
    conversationId: String(r.conversation_id),
    name: String(r.name),
    description: String(r.description ?? ""),
    channelType: r.channel_type as ChannelType,
    allowAttachments: Boolean(r.allow_attachments),
    slowModeSeconds: Number(r.slow_mode_seconds ?? 0),
    historyVisibleToNewMembers: Boolean(r.history_visible_to_new_members),
    requiresModeration: Boolean(r.requires_moderation),
    minRoleToSend: r.min_role_to_send as GroupRole,
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

export class PostgresGroupsStore implements GroupsStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  private async getMembership(
    groupId: string,
    userId: string
  ): Promise<{ conversationId: string; role: GroupRole } | null> {
    const res = await this.getPool().query(
      `SELECT g.conversation_id, cm.role
       FROM public.groups g
       JOIN public.conversation_members cm
         ON cm.conversation_id = g.conversation_id AND cm.user_id = $2 AND cm.left_at IS NULL
       WHERE g.id = $1`,
      [groupId, userId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return { conversationId: String(row.conversation_id), role: row.role as GroupRole };
  }

  private async requirePerm(
    groupId: string,
    userId: string,
    perm?: GroupPermission
  ): Promise<{ conversationId: string; role: GroupRole }> {
    const mem = await this.getMembership(groupId, userId);
    if (!mem) throw new AppError(403, "FORBIDDEN", "You are not a member of this group.");
    if (perm && !roleHasPermission(mem.role, perm)) {
      throw new AppError(403, "FORBIDDEN", `Role '${mem.role}' lacks permission '${perm}'.`);
    }
    return mem;
  }

  private async bumpKeyEpoch(
    client: pg.PoolClient,
    groupId: string,
    actorId: string,
    reason: string
  ): Promise<void> {
    const res = await client.query(
      `UPDATE public.groups SET key_epoch = key_epoch + 1, updated_at = now() WHERE id = $1 RETURNING key_epoch`,
      [groupId]
    );
    const epoch = Number(res.rows[0]?.key_epoch ?? 1);
    await client.query(
      `INSERT INTO public.group_member_key_epochs (group_id, epoch, reason, actor_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (group_id, epoch) DO NOTHING`,
      [groupId, epoch, reason, actorId]
    );
  }

  async listMyGroups(userId: string): Promise<GroupRecord[]> {
    const res = await this.getPool().query(
      `SELECT g.*, cm.role AS my_role,
              (SELECT COUNT(*)::int FROM public.conversation_members m
               WHERE m.conversation_id = g.conversation_id AND m.left_at IS NULL) AS member_count
       FROM public.groups g
       JOIN public.conversation_members cm
         ON cm.conversation_id = g.conversation_id AND cm.user_id = $1 AND cm.left_at IS NULL
       ORDER BY g.updated_at DESC`,
      [userId]
    );
    return res.rows.map(mapGroup);
  }

  async createGroup(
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
  ): Promise<GroupRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const convRes = await client.query(
        `INSERT INTO public.conversations (type, title, description, created_by, is_e2ee, workspace_enabled)
         VALUES ('group', $1, $2, $3, false, true)
         RETURNING id`,
        [input.name, input.description, userId]
      );
      const conversationId = String(convRes.rows[0]!.id);

      await client.query(
        `INSERT INTO public.conversation_members (conversation_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [conversationId, userId]
      );

      const uniqueMembers = new Set(input.initialMemberIds.filter((id) => id !== userId));
      for (const memberId of uniqueMembers) {
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role)
           VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
          [conversationId, memberId]
        );
      }

      const grpRes = await client.query(
        `INSERT INTO public.groups (
           conversation_id, community_id, name, description, category, custom_category,
           visibility, rules, history_visible_to_new_members, key_epoch, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10)
         RETURNING *`,
        [
          conversationId,
          input.communityId ?? null,
          input.name,
          input.description,
          input.category,
          input.customCategory ?? null,
          input.visibility,
          input.rules,
          input.historyVisibleToNewMembers,
          userId,
        ]
      );
      const group = grpRes.rows[0]!;
      await client.query(
        `INSERT INTO public.group_member_key_epochs (group_id, epoch, reason, actor_id)
         VALUES ($1, 1, 'group_created', $2)`,
        [group.id, userId]
      );
      await client.query("COMMIT");
      return mapGroup({ ...group, my_role: "owner", member_count: uniqueMembers.size + 1 });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getGroupForUser(groupId: string, userId: string): Promise<GroupRecord | null> {
    const res = await this.getPool().query(
      `SELECT g.*, cm.role AS my_role,
              (SELECT COUNT(*)::int FROM public.conversation_members m
               WHERE m.conversation_id = g.conversation_id AND m.left_at IS NULL) AS member_count
       FROM public.groups g
       LEFT JOIN public.conversation_members cm
         ON cm.conversation_id = g.conversation_id AND cm.user_id = $2 AND cm.left_at IS NULL
       WHERE g.id = $1 AND (g.visibility = 'public' OR cm.user_id IS NOT NULL)`,
      [groupId, userId]
    );
    return res.rows[0] ? mapGroup(res.rows[0]) : null;
  }

  async updateGroup(
    groupId: string,
    actorUserId: string,
    patch: Partial<Pick<GroupRecord, "name" | "description" | "category" | "visibility" | "rules" | "historyVisibleToNewMembers">>
  ): Promise<GroupRecord> {
    const { conversationId } = await this.requirePerm(groupId, actorUserId, "manage_settings");
    const sets: string[] = ["updated_at = now()"];
    const vals: unknown[] = [];
    let i = 1;
    if (patch.name !== undefined) { sets.push(`name = $${i++}`); vals.push(patch.name); }
    if (patch.description !== undefined) { sets.push(`description = $${i++}`); vals.push(patch.description); }
    if (patch.category !== undefined) { sets.push(`category = $${i++}`); vals.push(patch.category); }
    if (patch.visibility !== undefined) { sets.push(`visibility = $${i++}`); vals.push(patch.visibility); }
    if (patch.rules !== undefined) { sets.push(`rules = $${i++}`); vals.push(patch.rules); }
    if (patch.historyVisibleToNewMembers !== undefined) {
      sets.push(`history_visible_to_new_members = $${i++}`);
      vals.push(patch.historyVisibleToNewMembers);
    }
    vals.push(groupId);
    await this.getPool().query(`UPDATE public.groups SET ${sets.join(", ")} WHERE id = $${i}`, vals);
    if (patch.name !== undefined || patch.description !== undefined) {
      await this.getPool().query(
        `UPDATE public.conversations SET title = COALESCE($2, title), description = COALESCE($3, description) WHERE id = $1`,
        [conversationId, patch.name ?? null, patch.description ?? null]
      );
    }
    return (await this.getGroupForUser(groupId, actorUserId))!;
  }

  async deleteGroup(groupId: string, actorUserId: string): Promise<string[]> {
    const { conversationId } = await this.requirePerm(groupId, actorUserId, "delete_group");
    const membersRes = await this.getPool().query(
      `SELECT user_id FROM public.conversation_members WHERE conversation_id = $1 AND left_at IS NULL`,
      [conversationId]
    );
    const memberIds = membersRes.rows.map((r) => String(r.user_id));
    await this.getPool().query(`DELETE FROM public.conversations WHERE id = $1`, [conversationId]);
    return memberIds;
  }

  async listGroupMembers(groupId: string, actorUserId: string): Promise<GroupMemberRecord[]> {
    const { conversationId } = await this.requirePerm(groupId, actorUserId);
    const res = await this.getPool().query(
      `SELECT p.id AS user_id, p.username, p.display_name, p.avatar_url, cm.role, cm.joined_at
       FROM public.conversation_members cm
       JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.conversation_id = $1 AND cm.left_at IS NULL
       ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 WHEN 'member' THEN 3 ELSE 4 END, cm.joined_at ASC`,
      [conversationId]
    );
    return res.rows.map((r) => ({
      userId: String(r.user_id),
      username: String(r.username),
      displayName: String(r.display_name),
      avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
      role: r.role as GroupRole,
      restrictionReason: null,
      joinedAt: new Date(String(r.joined_at)).toISOString(),
    }));
  }

  async updateMemberRole(
    groupId: string,
    actorUserId: string,
    targetUserId: string,
    role: Exclude<GroupRole, "owner">,
    restrictionReason?: string
  ): Promise<GroupMemberRecord> {
    const perm: GroupPermission = role === "restricted" ? "restrict_members" : "manage_roles";
    const { conversationId, role: actorRole } = await this.requirePerm(groupId, actorUserId, perm);
    if (actorUserId === targetUserId) {
      throw new AppError(403, "FORBIDDEN", "You cannot modify your own role.");
    }
    const targetRes = await this.getPool().query(
      `SELECT role FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, targetUserId]
    );
    if (!targetRes.rows[0]) throw new AppError(404, "NOT_FOUND", "Member not found.");
    const targetRole = String(targetRes.rows[0].role);
    if (targetRole === "owner") {
      throw new AppError(403, "FORBIDDEN", "Cannot demote the group owner.");
    }
    if (
      (targetRole === "admin" && actorRole !== "owner") ||
      (targetRole === "moderator" && actorRole === "moderator")
    ) {
      throw new AppError(403, "FORBIDDEN", "Insufficient role to modify this member.");
    }
    await this.getPool().query(
      `UPDATE public.conversation_members SET role = $3 WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, targetUserId, role]
    );
    await this.getPool().query(
      `INSERT INTO public.moderation_actions (group_id, actor_user_id, target_user_id, action_type, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [groupId, actorUserId, targetUserId, role === "restricted" ? "restrict" : "role_updated", restrictionReason ?? `Role set to ${role}`]
    );
    const members = await this.listGroupMembers(groupId, actorUserId);
    return members.find((m) => m.userId === targetUserId)!;
  }

  async removeMember(groupId: string, actorUserId: string, targetUserId: string): Promise<void> {
    const { conversationId, role: actorRole } = await this.requirePerm(groupId, actorUserId, "remove_members");
    const targetRes = await this.getPool().query(
      `SELECT role FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, targetUserId]
    );
    if (!targetRes.rows[0]) throw new AppError(404, "NOT_FOUND", "Member not found.");
    const targetRole = String(targetRes.rows[0].role);
    if (targetRole === "owner" || (targetRole === "admin" && actorRole !== "owner")) {
      throw new AppError(403, "FORBIDDEN", "Insufficient role to remove this member.");
    }

    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE public.conversation_members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, targetUserId]
      );
      await this.bumpKeyEpoch(client, groupId, actorUserId, "member_removed");
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async leaveGroup(groupId: string, userId: string): Promise<void> {
    const { conversationId, role } = await this.requirePerm(groupId, userId);
    if (role === "owner") {
      throw new AppError(400, "VALIDATION_ERROR", "Transfer ownership before leaving the group.");
    }
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE public.conversation_members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, userId]
      );
      await this.bumpKeyEpoch(client, groupId, userId, "member_left");
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async transferOwnership(groupId: string, currentOwnerId: string, newOwnerId: string): Promise<void> {
    const { conversationId } = await this.requirePerm(groupId, currentOwnerId, "transfer_ownership");
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const target = await client.query(
        `SELECT 1 FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
        [conversationId, newOwnerId]
      );
      if ((target.rowCount ?? 0) === 0) {
        throw new AppError(404, "NOT_FOUND", "Target member is not in this group.");
      }
      await client.query(
        `UPDATE public.conversation_members SET role = 'admin' WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, currentOwnerId]
      );
      await client.query(
        `UPDATE public.conversation_members SET role = 'owner' WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, newOwnerId]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async createInvitation(
    groupId: string,
    actorUserId: string,
    opts: { maxUses?: number | null; expiresInHours: number }
  ): Promise<GroupInvitationRecord> {
    await this.requirePerm(groupId, actorUserId, "manage_invitations");
    const rawToken = randomBytes(24).toString("base64url");
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + opts.expiresInHours * 3600_000).toISOString();

    const res = await this.getPool().query(
      `INSERT INTO public.group_invitations (group_id, created_by, token_hash, max_uses, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [groupId, actorUserId, tokenHash, opts.maxUses ?? null, expiresAt]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      groupId: String(r.group_id),
      maxUses: r.max_uses ? Number(r.max_uses) : null,
      usesCount: Number(r.uses_count ?? 0),
      expiresAt: new Date(String(r.expires_at)).toISOString(),
      revokedAt: null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      token: rawToken, // Shown ONLY once on creation!
    };
  }

  async listInvitations(groupId: string, actorUserId: string): Promise<GroupInvitationRecord[]> {
    await this.requirePerm(groupId, actorUserId, "manage_invitations");
    const res = await this.getPool().query(
      `SELECT id, group_id, max_uses, uses_count, expires_at, revoked_at, created_at
       FROM public.group_invitations WHERE group_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [groupId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      groupId: String(r.group_id),
      maxUses: r.max_uses ? Number(r.max_uses) : null,
      usesCount: Number(r.uses_count ?? 0),
      expiresAt: new Date(String(r.expires_at)).toISOString(),
      revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async revokeInvitation(groupId: string, actorUserId: string, inviteId: string): Promise<void> {
    await this.requirePerm(groupId, actorUserId, "manage_invitations");
    await this.getPool().query(
      `UPDATE public.group_invitations SET revoked_at = now() WHERE id = $1 AND group_id = $2`,
      [inviteId, groupId]
    );
  }

  async joinByInvitation(userId: string, rawToken: string): Promise<GroupRecord> {
    const tokenHash = hashToken(rawToken);
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const invRes = await client.query(
        `SELECT i.*, g.conversation_id
         FROM public.group_invitations i
         JOIN public.groups g ON g.id = i.group_id
         WHERE i.token_hash = $1 FOR UPDATE`,
        [tokenHash]
      );
      const inv = invRes.rows[0];
      if (!inv || inv.revoked_at) {
        throw new AppError(404, "NOT_FOUND", "Invitation is invalid or revoked.");
      }
      if (new Date(String(inv.expires_at)).getTime() <= Date.now()) {
        throw new AppError(400, "VALIDATION_ERROR", "Invitation has expired.");
      }
      if (inv.max_uses !== null && Number(inv.uses_count) >= Number(inv.max_uses)) {
        throw new AppError(400, "VALIDATION_ERROR", "Invitation has reached its maximum uses.");
      }
      const ban = await client.query(
        `SELECT 1 FROM public.group_bans
         WHERE group_id = $1 AND user_id = $2 AND (expires_at IS NULL OR expires_at > now())`,
        [inv.group_id, userId]
      );
      if ((ban.rowCount ?? 0) > 0) {
        throw new AppError(403, "FORBIDDEN", "You are banned from this group.");
      }

      await client.query(
        `INSERT INTO public.conversation_members (conversation_id, user_id, role, left_at)
         VALUES ($1, $2, 'member', NULL)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL, role = 'member'`,
        [inv.conversation_id, userId]
      );
      await client.query(
        `UPDATE public.group_invitations SET uses_count = uses_count + 1 WHERE id = $1`,
        [inv.id]
      );
      await this.bumpKeyEpoch(client, String(inv.group_id), userId, "member_joined_invite");
      await client.query("COMMIT");
      return (await this.getGroupForUser(String(inv.group_id), userId))!;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async createJoinRequest(groupId: string, userId: string, note: string): Promise<JoinRequestRecord> {
    const res = await this.getPool().query(
      `INSERT INTO public.group_join_requests (group_id, user_id, note, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (group_id, user_id) DO UPDATE SET note = EXCLUDED.note, status = 'pending', created_at = now()
       RETURNING *`,
      [groupId, userId, note]
    );
    const prof = await this.getPool().query(`SELECT username, display_name FROM public.profiles WHERE id = $1`, [userId]);
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      groupId: String(r.group_id),
      userId,
      username: String(prof.rows[0]?.username ?? ""),
      displayName: String(prof.rows[0]?.display_name ?? ""),
      note: String(r.note ?? ""),
      status: "pending",
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listJoinRequests(groupId: string, actorUserId: string): Promise<JoinRequestRecord[]> {
    await this.requirePerm(groupId, actorUserId, "approve_join_requests");
    const res = await this.getPool().query(
      `SELECT r.*, p.username, p.display_name
       FROM public.group_join_requests r
       JOIN public.profiles p ON p.id = r.user_id
       WHERE r.group_id = $1 AND r.status = 'pending'
       ORDER BY r.created_at ASC`,
      [groupId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      groupId: String(r.group_id),
      userId: String(r.user_id),
      username: String(r.username),
      displayName: String(r.display_name),
      note: String(r.note ?? ""),
      status: r.status as JoinRequestRecord["status"],
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async respondJoinRequest(
    groupId: string,
    actorUserId: string,
    requestId: string,
    action: "approve" | "reject"
  ): Promise<JoinRequestRecord> {
    const { conversationId } = await this.requirePerm(groupId, actorUserId, "approve_join_requests");
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const status = action === "approve" ? "approved" : "rejected";
      const res = await client.query(
        `UPDATE public.group_join_requests
         SET status = $3, reviewed_by = $4, reviewed_at = now()
         WHERE id = $1 AND group_id = $2
         RETURNING *`,
        [requestId, groupId, status, actorUserId]
      );
      const r = res.rows[0];
      if (!r) throw new AppError(404, "NOT_FOUND", "Join request not found.");
      if (action === "approve") {
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role, left_at)
           VALUES ($1, $2, 'member', NULL)
           ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL, role = 'member'`,
          [conversationId, r.user_id]
        );
        await this.bumpKeyEpoch(client, groupId, actorUserId, "join_request_approved");
      }
      await client.query("COMMIT");
      const prof = await this.getPool().query(`SELECT username, display_name FROM public.profiles WHERE id = $1`, [r.user_id]);
      return {
        id: String(r.id),
        groupId,
        userId: String(r.user_id),
        username: String(prof.rows[0]?.username ?? ""),
        displayName: String(prof.rows[0]?.display_name ?? ""),
        note: String(r.note ?? ""),
        status,
        createdAt: new Date(String(r.created_at)).toISOString(),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async banMember(
    groupId: string,
    actorUserId: string,
    targetUserId: string,
    reason: string,
    durationHours?: number | null
  ): Promise<void> {
    const { conversationId } = await this.requirePerm(groupId, actorUserId, "ban_members");
    const expiresAt = durationHours ? new Date(Date.now() + durationHours * 3600_000).toISOString() : null;
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO public.group_bans (group_id, user_id, banned_by, reason, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (group_id, user_id) DO UPDATE SET reason = EXCLUDED.reason, expires_at = EXCLUDED.expires_at, banned_by = EXCLUDED.banned_by`,
        [groupId, targetUserId, actorUserId, reason, expiresAt]
      );
      await client.query(
        `UPDATE public.conversation_members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, targetUserId]
      );
      await client.query(
        `INSERT INTO public.moderation_actions (group_id, actor_user_id, target_user_id, action_type, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [groupId, actorUserId, targetUserId, durationHours ? "temp_ban" : "perm_ban", reason]
      );
      await this.bumpKeyEpoch(client, groupId, actorUserId, "member_banned");
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async unbanMember(groupId: string, actorUserId: string, targetUserId: string): Promise<void> {
    await this.requirePerm(groupId, actorUserId, "ban_members");
    await this.getPool().query(`DELETE FROM public.group_bans WHERE group_id = $1 AND user_id = $2`, [groupId, targetUserId]);
  }

  async createModerationAction(
    groupId: string,
    actorUserId: string,
    input: { targetUserId?: string | null; targetMessageId?: string | null; actionType: string; reason: string }
  ): Promise<ModerationActionRecord> {
    await this.requirePerm(groupId, actorUserId, "restrict_members");
    const res = await this.getPool().query(
      `INSERT INTO public.moderation_actions (group_id, actor_user_id, target_user_id, target_message_id, action_type, reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [groupId, actorUserId, input.targetUserId ?? null, input.targetMessageId ?? null, input.actionType, input.reason]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      groupId,
      actorUserId,
      targetUserId: r.target_user_id ? String(r.target_user_id) : null,
      targetMessageId: r.target_message_id ? String(r.target_message_id) : null,
      actionType: String(r.action_type),
      reason: String(r.reason),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listModerationActions(groupId: string, actorUserId: string): Promise<ModerationActionRecord[]> {
    await this.requirePerm(groupId, actorUserId, "restrict_members");
    const res = await this.getPool().query(
      `SELECT * FROM public.moderation_actions WHERE group_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [groupId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      groupId: String(r.group_id),
      actorUserId: String(r.actor_user_id),
      targetUserId: r.target_user_id ? String(r.target_user_id) : null,
      targetMessageId: r.target_message_id ? String(r.target_message_id) : null,
      actionType: String(r.action_type),
      reason: String(r.reason),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async listPolls(groupId: string, userId: string): Promise<PollRecord[]> {
    await this.requirePerm(groupId, userId);
    const pollsRes = await this.getPool().query(
      `SELECT * FROM public.polls WHERE group_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [groupId]
    );
    const results: PollRecord[] = [];
    for (const p of pollsRes.rows) {
      results.push(await this.hydratePoll(p, userId));
    }
    return results;
  }

  private async hydratePoll(p: Record<string, unknown>, userId: string): Promise<PollRecord> {
    const optsRes = await this.getPool().query(
      `SELECT o.id, o.text,
              COUNT(v.user_id)::int AS vote_count,
              BOOL_OR(v.user_id = $2) AS voted_by_me
       FROM public.poll_options o
       LEFT JOIN public.poll_votes v ON v.option_id = o.id
       WHERE o.poll_id = $1
       GROUP BY o.id, o.text, o.pos
       ORDER BY o.pos ASC`,
      [p.id, userId]
    );
    return {
      id: String(p.id),
      groupId: String(p.group_id),
      question: String(p.question),
      allowMultiple: Boolean(p.allow_multiple),
      isAnonymous: Boolean(p.is_anonymous),
      closesAt: p.closes_at ? new Date(String(p.closes_at)).toISOString() : null,
      createdBy: String(p.created_by),
      createdAt: new Date(String(p.created_at)).toISOString(),
      options: optsRes.rows.map((o) => ({
        id: String(o.id),
        text: String(o.text),
        voteCount: Number(o.vote_count ?? 0),
        votedByMe: Boolean(o.voted_by_me),
      })),
    };
  }

  async createPoll(
    groupId: string,
    actorUserId: string,
    input: { question: string; options: string[]; allowMultiple: boolean; isAnonymous: boolean; closesAt?: string | null }
  ): Promise<PollRecord> {
    await this.requirePerm(groupId, actorUserId, "create_polls");
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const pRes = await client.query(
        `INSERT INTO public.polls (group_id, question, allow_multiple, is_anonymous, closes_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [groupId, input.question, input.allowMultiple, input.isAnonymous, input.closesAt ?? null, actorUserId]
      );
      const poll = pRes.rows[0]!;
      for (let i = 0; i < input.options.length; i++) {
        await client.query(
          `INSERT INTO public.poll_options (poll_id, text, pos) VALUES ($1, $2, $3)`,
          [poll.id, input.options[i], i]
        );
      }
      await client.query("COMMIT");
      return this.hydratePoll(poll, actorUserId);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async votePoll(pollId: string, userId: string, optionIds: string[]): Promise<PollRecord> {
    const pRes = await this.getPool().query(`SELECT * FROM public.polls WHERE id = $1`, [pollId]);
    const poll = pRes.rows[0];
    if (!poll) throw new AppError(404, "NOT_FOUND", "Poll not found.");
    await this.requirePerm(String(poll.group_id), userId, "vote_polls");
    if (poll.closes_at && new Date(String(poll.closes_at)).getTime() <= Date.now()) {
      throw new AppError(400, "VALIDATION_ERROR", "This poll has closed.");
    }
    const uniqueOptionIds = [...new Set(optionIds)];
    if (!poll.allow_multiple && uniqueOptionIds.length > 1) {
      throw new AppError(400, "VALIDATION_ERROR", "Single-choice poll allows only one option.");
    }
    const validOptsRes = await this.getPool().query(
      `SELECT id FROM public.poll_options WHERE poll_id = $1 AND id = ANY($2::uuid[])`,
      [pollId, uniqueOptionIds]
    );
    if (validOptsRes.rows.length !== uniqueOptionIds.length) {
      throw new AppError(400, "VALIDATION_ERROR", "One or more poll options do not belong to this poll.");
    }
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM public.poll_votes WHERE poll_id = $1 AND user_id = $2`, [pollId, userId]);
      for (const optId of uniqueOptionIds) {
        await client.query(
          `INSERT INTO public.poll_votes (poll_id, option_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [pollId, optId, userId]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return this.hydratePoll(poll, userId);
  }

  async listEvents(groupId: string, userId: string): Promise<GroupEventRecord[]> {
    await this.requirePerm(groupId, userId);
    const res = await this.getPool().query(
      `SELECT * FROM public.group_events WHERE group_id = $1 ORDER BY starts_at ASC LIMIT 50`,
      [groupId]
    );
    const out: GroupEventRecord[] = [];
    for (const e of res.rows) {
      out.push(await this.hydrateEvent(e, userId));
    }
    return out;
  }

  private async hydrateEvent(e: Record<string, unknown>, userId: string): Promise<GroupEventRecord> {
    const rsvpRes = await this.getPool().query(
      `SELECT status, COUNT(*)::int AS c FROM public.event_rsvps WHERE event_id = $1 GROUP BY status`,
      [e.id]
    );
    const myRes = await this.getPool().query(
      `SELECT status FROM public.event_rsvps WHERE event_id = $1 AND user_id = $2`,
      [e.id, userId]
    );
    const counts = { going: 0, maybe: 0, declined: 0 };
    for (const r of rsvpRes.rows) {
      const k = String(r.status) as keyof typeof counts;
      if (k in counts) counts[k] = Number(r.c);
    }
    return {
      id: String(e.id),
      groupId: String(e.group_id),
      title: String(e.title),
      description: String(e.description ?? ""),
      startsAt: new Date(String(e.starts_at)).toISOString(),
      endsAt: e.ends_at ? new Date(String(e.ends_at)).toISOString() : null,
      locationOrLink: String(e.location_or_link ?? ""),
      createdBy: String(e.created_by),
      counts,
      myRsvp: (myRes.rows[0]?.status as GroupEventRecord["myRsvp"]) ?? null,
      createdAt: new Date(String(e.created_at)).toISOString(),
    };
  }

  async createEvent(
    groupId: string,
    actorUserId: string,
    input: { title: string; description: string; startsAt: string; endsAt?: string | null; locationOrLink: string }
  ): Promise<GroupEventRecord> {
    await this.requirePerm(groupId, actorUserId, "create_events");
    const res = await this.getPool().query(
      `INSERT INTO public.group_events (group_id, title, description, starts_at, ends_at, location_or_link, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [groupId, input.title, input.description, input.startsAt, input.endsAt ?? null, input.locationOrLink, actorUserId]
    );
    return this.hydrateEvent(res.rows[0]!, actorUserId);
  }

  async rsvpEvent(
    eventId: string,
    userId: string,
    status: "going" | "maybe" | "declined"
  ): Promise<GroupEventRecord> {
    const eRes = await this.getPool().query(`SELECT * FROM public.group_events WHERE id = $1`, [eventId]);
    const ev = eRes.rows[0];
    if (!ev) throw new AppError(404, "NOT_FOUND", "Event not found.");
    await this.requirePerm(String(ev.group_id), userId);
    await this.getPool().query(
      `INSERT INTO public.event_rsvps (event_id, user_id, status, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (event_id, user_id) DO UPDATE SET status = EXCLUDED.status, updated_at = now()`,
      [eventId, userId, status]
    );
    return this.hydrateEvent(ev, userId);
  }

  // ---- Communities & Channels ----
  async listMyCommunities(userId: string): Promise<CommunityRecord[]> {
    const res = await this.getPool().query(
      `SELECT c.*, cm.role AS my_role,
              (SELECT COUNT(*)::int FROM public.community_members m WHERE m.community_id = c.id) AS member_count,
              (SELECT COUNT(*)::int FROM public.channels ch WHERE ch.community_id = c.id) AS channel_count
       FROM public.communities c
       JOIN public.community_members cm ON cm.community_id = c.id AND cm.user_id = $1
       ORDER BY c.updated_at DESC`,
      [userId]
    );
    return res.rows.map(mapCommunity);
  }

  async discoverPublicCommunities(query?: string, category?: GroupCategory): Promise<CommunityRecord[]> {
    const params: unknown[] = [];
    const where: string[] = ["c.visibility = 'public'"];
    if (query?.trim()) {
      params.push(`%${query.trim()}%`);
      where.push(`(c.name ILIKE $${params.length} OR c.description ILIKE $${params.length})`);
    }
    if (category) {
      params.push(category);
      where.push(`c.category = $${params.length}`);
    }
    const res = await this.getPool().query(
      `SELECT c.*, NULL AS my_role,
              (SELECT COUNT(*)::int FROM public.community_members m WHERE m.community_id = c.id) AS member_count,
              (SELECT COUNT(*)::int FROM public.channels ch WHERE ch.community_id = c.id) AS channel_count
       FROM public.communities c
       WHERE ${where.join(" AND ")}
       ORDER BY member_count DESC, c.created_at DESC
       LIMIT 50`,
      params
    );
    return res.rows.map(mapCommunity);
  }

  async createCommunity(
    userId: string,
    input: { name: string; description: string; category: GroupCategory; visibility: CommunityVisibility; rules: string }
  ): Promise<CommunityRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const cRes = await client.query(
        `INSERT INTO public.communities (name, description, category, visibility, rules, owner_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [input.name, input.description, input.category, input.visibility, input.rules, userId]
      );
      const comm = cRes.rows[0]!;
      await client.query(
        `INSERT INTO public.community_members (community_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [comm.id, userId]
      );
      // Automatically provision default General & Announcements channels backed by unified conversations!
      for (const ch of [
        { name: "General", type: "general", minRole: "member" },
        { name: "Announcements", type: "announcement", minRole: "admin" },
      ]) {
        const convRes = await client.query(
          `INSERT INTO public.conversations (type, title, description, created_by, is_e2ee)
           VALUES ('channel', $1, $2, $3, false) RETURNING id`,
          [`${input.name} · ${ch.name}`, input.description, userId]
        );
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [convRes.rows[0]!.id, userId]
        );
        await client.query(
          `INSERT INTO public.channels (community_id, conversation_id, name, channel_type, min_role_to_send)
           VALUES ($1, $2, $3, $4, $5)`,
          [comm.id, convRes.rows[0]!.id, ch.name, ch.type, ch.minRole]
        );
      }
      await client.query("COMMIT");
      return mapCommunity({ ...comm, my_role: "owner", member_count: 1, channel_count: 2 });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getCommunityForUser(communityId: string, userId: string): Promise<CommunityRecord | null> {
    const res = await this.getPool().query(
      `SELECT c.*, cm.role AS my_role,
              (SELECT COUNT(*)::int FROM public.community_members m WHERE m.community_id = c.id) AS member_count,
              (SELECT COUNT(*)::int FROM public.channels ch WHERE ch.community_id = c.id) AS channel_count
       FROM public.communities c
       LEFT JOIN public.community_members cm ON cm.community_id = c.id AND cm.user_id = $2
       WHERE c.id = $1 AND (c.visibility = 'public' OR cm.user_id IS NOT NULL)`,
      [communityId, userId]
    );
    return res.rows[0] ? mapCommunity(res.rows[0]) : null;
  }

  async joinPublicCommunity(communityId: string, userId: string): Promise<CommunityRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const cRes = await client.query(`SELECT visibility FROM public.communities WHERE id = $1`, [communityId]);
      if (!cRes.rows[0]) throw new AppError(404, "NOT_FOUND", "Community not found.");
      if (cRes.rows[0].visibility !== "public") {
        throw new AppError(403, "FORBIDDEN", "Private communities require an invitation or approval.");
      }
      await client.query(
        `INSERT INTO public.community_members (community_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
        [communityId, userId]
      );
      const channels = await client.query(`SELECT conversation_id FROM public.channels WHERE community_id = $1`, [communityId]);
      for (const ch of channels.rows) {
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
          [ch.conversation_id, userId]
        );
      }
      await client.query("COMMIT");
      return (await this.getCommunityForUser(communityId, userId))!;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listChannels(communityId: string, userId: string): Promise<ChannelRecord[]> {
    const comm = await this.getCommunityForUser(communityId, userId);
    if (!comm) throw new AppError(403, "FORBIDDEN", "Community not found or access denied.");
    if (!comm.myRole && comm.visibility !== "public") {
      throw new AppError(403, "FORBIDDEN", "Membership required.");
    }
    const res = await this.getPool().query(
      `SELECT * FROM public.channels WHERE community_id = $1 ORDER BY created_at ASC`,
      [communityId]
    );
    return res.rows.map(mapChannel);
  }

  async createChannel(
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
  ): Promise<ChannelRecord> {
    const mem = await this.getPool().query(
      `SELECT role FROM public.community_members WHERE community_id = $1 AND user_id = $2`,
      [communityId, actorUserId]
    );
    const role = mem.rows[0]?.role as GroupRole | undefined;
    if (!role || !roleHasPermission(role, "manage_settings")) {
      throw new AppError(403, "FORBIDDEN", "Only community admins or owners can create channels.");
    }
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const convRes = await client.query(
        `INSERT INTO public.conversations (type, title, description, created_by, is_e2ee)
         VALUES ('channel', $1, $2, $3, false) RETURNING id`,
        [input.name, input.description, actorUserId]
      );
      const members = await client.query(`SELECT user_id, role FROM public.community_members WHERE community_id = $1`, [communityId]);
      for (const m of members.rows) {
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [convRes.rows[0]!.id, m.user_id, m.role]
        );
      }
      const chRes = await client.query(
        `INSERT INTO public.channels (
           community_id, conversation_id, name, description, channel_type,
           allow_attachments, slow_mode_seconds, history_visible_to_new_members,
           requires_moderation, min_role_to_send
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [
          communityId,
          convRes.rows[0]!.id,
          input.name,
          input.description,
          input.channelType,
          input.allowAttachments,
          input.slowModeSeconds,
          input.historyVisibleToNewMembers,
          input.requiresModeration,
          input.minRoleToSend,
        ]
      );
      await client.query("COMMIT");
      return mapChannel(chRes.rows[0]!);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteChannel(channelId: string, actorUserId: string): Promise<void> {
    const chRes = await this.getPool().query(`SELECT community_id, conversation_id FROM public.channels WHERE id = $1`, [channelId]);
    const ch = chRes.rows[0];
    if (!ch) throw new AppError(404, "NOT_FOUND", "Channel not found.");
    const mem = await this.getPool().query(
      `SELECT role FROM public.community_members WHERE community_id = $1 AND user_id = $2`,
      [ch.community_id, actorUserId]
    );
    const role = mem.rows[0]?.role as GroupRole | undefined;
    if (!role || !roleHasPermission(role, "manage_settings")) {
      throw new AppError(403, "FORBIDDEN", "Only community admins or owners can delete channels.");
    }
    await this.getPool().query(`DELETE FROM public.conversations WHERE id = $1`, [ch.conversation_id]);
  }
}
