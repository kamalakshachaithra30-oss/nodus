import type pg from "pg";
import { buildDirectPairKey, generateUuidV7 } from "@nodus/protocol";
import type {
  BlockedUserRecord,
  ContactRecord,
  ConversationSummary,
  MessageReactionSummary,
  MessageRecord,
  NotificationRecord,
  OriginTransport,
  ReportRecord,
  SendMessageInput,
  SyncBatchItem,
  SyncMessageResultItem,
} from "@nodus/shared-types";
import { compareMessagesChronologically, isPermanentSyncError } from "@nodus/protocol";
import { AppError, isPgUniqueViolation } from "../lib/errors.js";
import type {
  DiscoverUserResult,
  ListMessagesResult,
  MessagingStore,
  ReceiptUpdateResult,
  SendMessageResult,
} from "./messaging-store.js";

function encodeCursor(clientCreatedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: clientCreatedAt, id }), "utf8").toString(
    "base64url"
  );
}

function decodeCursor(cursor: string): { t: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      t?: string;
      id?: string;
    };
    if (typeof parsed.t === "string" && typeof parsed.id === "string") {
      return { t: parsed.t, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export class PostgresMessagingStore implements MessagingStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(
        503,
        "SERVICE_UNAVAILABLE",
        "Database connection is not configured yet."
      );
    }
    return this.pool;
  }

  private async hydrateMessages(
    client: pg.Pool | pg.PoolClient,
    rows: Array<Record<string, unknown>>,
    viewerUserId: string
  ): Promise<MessageRecord[]> {
    if (rows.length === 0) return [];
    const messageIds = rows.map((r) => String(r.id));
    const replyIds = [
      ...new Set(rows.map((r) => (r.reply_to_id ? String(r.reply_to_id) : null)).filter(Boolean)),
    ] as string[];

    const [reactionsRes, bookmarksRes, receiptsRes, repliesRes] = await Promise.all([
      client.query(
        `SELECT message_id, emoji, user_id FROM public.message_reactions WHERE message_id = ANY($1::uuid[])`,
        [messageIds]
      ),
      client.query(
        `SELECT message_id FROM public.message_bookmarks WHERE user_id = $1 AND message_id = ANY($2::uuid[])`,
        [viewerUserId, messageIds]
      ),
      client.query(
        `SELECT message_id, user_id, state FROM public.message_receipts WHERE message_id = ANY($1::uuid[])`,
        [messageIds]
      ),
      replyIds.length > 0
        ? client.query(
            `SELECT m.id, m.sender_id, m.body, m.deleted_for_all_at, p.display_name
             FROM public.messages m
             JOIN public.profiles p ON p.id = m.sender_id
             WHERE m.id = ANY($1::uuid[])`,
            [replyIds]
          )
        : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
    ]);

    const reactionsByMsg = new Map<string, Map<string, string[]>>();
    for (const r of reactionsRes.rows) {
      const mId = String(r.message_id);
      const emoji = String(r.emoji);
      const uId = String(r.user_id);
      if (!reactionsByMsg.has(mId)) reactionsByMsg.set(mId, new Map());
      const emojiMap = reactionsByMsg.get(mId)!;
      if (!emojiMap.has(emoji)) emojiMap.set(emoji, []);
      emojiMap.get(emoji)!.push(uId);
    }

    const bookmarkedSet = new Set(bookmarksRes.rows.map((r) => String(r.message_id)));

    const receiptsByMsg = new Map<string, Set<string>>();
    for (const r of receiptsRes.rows) {
      const mId = String(r.message_id);
      const uId = String(r.user_id);
      const state = String(r.state);
      // Track recipient-side receipts separately from sender's own server_stored
      if (state === "delivered" || state === "read") {
        if (!receiptsByMsg.has(mId)) receiptsByMsg.set(mId, new Set());
        receiptsByMsg.get(mId)!.add(`${uId}:${state}`);
      }
    }

    const repliesById = new Map<
      string,
      { id: string; senderId: string; senderName: string; body: string | null; isDeleted: boolean }
    >();
    for (const r of repliesRes.rows) {
      const deleted = Boolean(r.deleted_for_all_at);
      repliesById.set(String(r.id), {
        id: String(r.id),
        senderId: String(r.sender_id),
        senderName: String(r.display_name),
        body: deleted ? null : r.body ? String(r.body) : null,
        isDeleted: deleted,
      });
    }

    return rows.map((row) => {
      const id = String(row.id);
      const senderId = String(row.sender_id);
      const deletedForAllAt = row.deleted_for_all_at
        ? new Date(String(row.deleted_for_all_at)).toISOString()
        : null;

      const emojiMap = reactionsByMsg.get(id);
      const reactions: MessageReactionSummary[] = emojiMap
        ? [...emojiMap.entries()].map(([emoji, userIds]) => ({
            emoji,
            count: userIds.length,
            userIds,
            reactedByMe: userIds.includes(viewerUserId),
          }))
        : [];

      let deliveryStatus: MessageRecord["deliveryStatus"] = "server_stored";
      const recSet = receiptsByMsg.get(id);
      if (recSet) {
        const hasOtherRead = [...recSet].some(
          (entry) => entry.endsWith(":read") && !entry.startsWith(`${senderId}:`)
        );
        const hasOtherDelivered = [...recSet].some(
          (entry) => entry.endsWith(":delivered") && !entry.startsWith(`${senderId}:`)
        );
        if (hasOtherRead) deliveryStatus = "read";
        else if (hasOtherDelivered) deliveryStatus = "delivered";
      }

      const replyToId = row.reply_to_id ? String(row.reply_to_id) : null;
      return {
        id,
        clientMsgId: String(row.client_msg_id),
        conversationId: String(row.conversation_id),
        senderId,
        senderDeviceId: row.sender_device_id ? String(row.sender_device_id) : null,
        messageType: row.message_type as MessageRecord["messageType"],
        body: deletedForAllAt ? null : row.body ? String(row.body) : null,
        isEncrypted: Boolean(row.is_encrypted),
        originTransport: row.origin_transport as OriginTransport,
        replyToId,
        replyPreview: replyToId ? (repliesById.get(replyToId) ?? null) : null,
        forwardedFromId: row.forwarded_from_id ? String(row.forwarded_from_id) : null,
        isPinned: Boolean(row.is_pinned),
        isBookmarked: bookmarkedSet.has(id),
        editedAt: row.edited_at ? new Date(String(row.edited_at)).toISOString() : null,
        deletedForAllAt,
        clientCreatedAt: new Date(String(row.client_created_at)).toISOString(),
        createdAt: new Date(String(row.created_at)).toISOString(),
        updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : undefined,
        serverSeq: row.server_seq !== undefined ? Number(row.server_seq) : undefined,
        rev: row.rev !== undefined ? Number(row.rev) : undefined,
        reactions,
        deliveryStatus,
      };
    });
  }

  async discoverUsers(
    currentUserId: string,
    query: string,
    limit: number
  ): Promise<DiscoverUserResult[]> {
    const q = query.trim().replace(/^@/, "");
    if (!q) return [];
    const like = `%${q}%`;
    const res = await this.getPool().query(
      `
      SELECT p.id, p.username, p.display_name, p.bio, p.status_text, p.avatar_url, p.last_seen_at,
             c.id AS contact_record_id, c.status AS contact_status, c.requested_by,
             EXISTS (
               SELECT 1 FROM public.user_blocks b
               WHERE b.blocker_id = $1 AND b.blocked_id = p.id
             ) AS is_blocked_by_me
      FROM public.profiles p
      LEFT JOIN public.contacts c
        ON (c.owner_id = $1 AND c.contact_id = p.id)
        OR (c.owner_id = p.id AND c.contact_id = $1)
      WHERE p.id <> $1
        AND p.is_discoverable = true
        AND p.is_suspended = false
        AND p.account_status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM public.user_blocks b2
          WHERE b2.blocker_id = p.id AND b2.blocked_id = $1
        )
        AND (p.username::text ILIKE $2 OR p.display_name ILIKE $2)
      ORDER BY p.username ASC
      LIMIT $3
      `,
      [currentUserId, like, Math.min(limit, 30)]
    );

    return res.rows.map((r) => {
      let contactStatus: DiscoverUserResult["contactStatus"] = "none";
      if (r.contact_status === "accepted") {
        contactStatus = "accepted";
      } else if (r.contact_status === "pending") {
        contactStatus =
          String(r.requested_by) === currentUserId
            ? "pending_outgoing"
            : "pending_incoming";
      }
      return {
        id: String(r.id),
        username: String(r.username),
        displayName: String(r.display_name),
        bio: String(r.bio ?? ""),
        statusText: String(r.status_text ?? ""),
        avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
        lastSeenAt: r.last_seen_at ? new Date(String(r.last_seen_at)).toISOString() : null,
        contactStatus,
        contactRecordId: r.contact_record_id ? String(r.contact_record_id) : null,
        isBlockedByMe: Boolean(r.is_blocked_by_me),
      };
    });
  }

  async listContacts(
    userId: string,
    status?: "accepted" | "pending"
  ): Promise<ContactRecord[]> {
    const params: unknown[] = [userId];
    let statusClause = "";
    if (status) {
      statusClause = "AND c.status = $2";
      params.push(status);
    }

    const res = await this.getPool().query(
      `
      SELECT c.*,
             p.id AS peer_id, p.username, p.display_name, p.bio, p.status_text, p.avatar_url, p.last_seen_at,
             s.last_seen_visibility
      FROM public.contacts c
      JOIN public.profiles p ON p.id = CASE WHEN c.owner_id = $1 THEN c.contact_id ELSE c.owner_id END
      LEFT JOIN public.user_settings s ON s.user_id = p.id
      WHERE (c.owner_id = $1 OR c.contact_id = $1)
        ${statusClause}
      ORDER BY c.updated_at DESC
      `,
      params
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      contactId: String(r.contact_id),
      nickname: r.nickname ? String(r.nickname) : null,
      status: r.status as ContactRecord["status"],
      requestedBy: String(r.requested_by),
      isOutgoing: String(r.requested_by) === userId,
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
      peer: {
        id: String(r.peer_id),
        username: String(r.username),
        displayName: String(r.display_name),
        bio: String(r.bio ?? ""),
        statusText: String(r.status_text ?? ""),
        avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
        lastSeenAt:
          r.last_seen_visibility === "nobody"
            ? null
            : r.last_seen_at
              ? new Date(String(r.last_seen_at)).toISOString()
              : null,
      },
    }));
  }

  async sendContactRequest(
    ownerId: string,
    targetUserId: string,
    nickname?: string
  ): Promise<ContactRecord> {
    if (ownerId === targetUserId) {
      throw new AppError(400, "VALIDATION_ERROR", "You cannot add yourself as a contact.");
    }
    const blocks = await this.isBlockedBetween(ownerId, targetUserId);
    if (blocks.aBlockedB || blocks.bBlockedA) {
      throw new AppError(403, "FORBIDDEN", "Cannot send contact request due to block settings.");
    }
    const targetRes = await this.getPool().query(
      "SELECT id, username, display_name, bio, status_text, avatar_url, last_seen_at FROM public.profiles WHERE id = $1 AND is_suspended = false",
      [targetUserId]
    );
    const peer = targetRes.rows[0];
    if (!peer) throw new AppError(404, "NOT_FOUND", "User not found.");

    const existing = await this.getPool().query(
      `SELECT id, status FROM public.contacts
       WHERE (owner_id = $1 AND contact_id = $2) OR (owner_id = $2 AND contact_id = $1)
       LIMIT 1`,
      [ownerId, targetUserId]
    );
    if (existing.rows[0] && existing.rows[0].status === "accepted") {
      throw new AppError(409, "CONFLICT", "This user is already in your contacts.");
    }
    if (existing.rows[0] && existing.rows[0].status === "pending") {
      throw new AppError(409, "CONFLICT", "A pending contact request already exists.");
    }

    const res = await this.getPool().query(
      `
      INSERT INTO public.contacts (owner_id, contact_id, nickname, status, requested_by)
      VALUES ($1, $2, $3, 'pending', $1)
      ON CONFLICT (owner_id, contact_id) DO UPDATE
        SET status = 'pending', requested_by = $1, nickname = COALESCE($3, public.contacts.nickname), updated_at = now()
      RETURNING *
      `,
      [ownerId, targetUserId, nickname ?? null]
    );

    const row = res.rows[0]!;
    await this.getPool().query(
      `INSERT INTO public.notifications (user_id, type, title, body, actor_id, resource_type, resource_id)
       VALUES ($1, 'contact_request', 'New contact request', 'Someone sent you a contact request on Nodus.', $2, 'contact', $3)`,
      [targetUserId, ownerId, row.id]
    );

    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      contactId: String(row.contact_id),
      nickname: row.nickname ? String(row.nickname) : null,
      status: row.status as ContactRecord["status"],
      requestedBy: String(row.requested_by),
      isOutgoing: true,
      createdAt: new Date(String(row.created_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
      peer: {
        id: String(peer.id),
        username: String(peer.username),
        displayName: String(peer.display_name),
        bio: String(peer.bio ?? ""),
        statusText: String(peer.status_text ?? ""),
        avatarUrl: peer.avatar_url ? String(peer.avatar_url) : null,
        lastSeenAt: peer.last_seen_at ? new Date(String(peer.last_seen_at)).toISOString() : null,
      },
    };
  }

  async respondContactRequest(
    userId: string,
    requestId: string,
    action: "accept" | "decline"
  ): Promise<ContactRecord> {
    const newStatus = action === "accept" ? "accepted" : "declined";
    const res = await this.getPool().query(
      `
      UPDATE public.contacts
      SET status = $3, updated_at = now()
      WHERE id = $1 AND contact_id = $2 AND status = 'pending' AND requested_by <> $2
      RETURNING *
      `,
      [requestId, userId, newStatus]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, "NOT_FOUND", "Pending contact request not found.");
    }
    const peerId = String(row.owner_id) === userId ? String(row.contact_id) : String(row.owner_id);
    const peerRes = await this.getPool().query(
      "SELECT id, username, display_name, bio, status_text, avatar_url, last_seen_at FROM public.profiles WHERE id = $1",
      [peerId]
    );
    const peer = peerRes.rows[0]!;
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      contactId: String(row.contact_id),
      nickname: row.nickname ? String(row.nickname) : null,
      status: row.status as ContactRecord["status"],
      requestedBy: String(row.requested_by),
      isOutgoing: false,
      createdAt: new Date(String(row.created_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
      peer: {
        id: String(peer.id),
        username: String(peer.username),
        displayName: String(peer.display_name),
        bio: String(peer.bio ?? ""),
        statusText: String(peer.status_text ?? ""),
        avatarUrl: peer.avatar_url ? String(peer.avatar_url) : null,
        lastSeenAt: peer.last_seen_at ? new Date(String(peer.last_seen_at)).toISOString() : null,
      },
    };
  }

  async removeContact(userId: string, contactRecordId: string): Promise<boolean> {
    const res = await this.getPool().query(
      "DELETE FROM public.contacts WHERE id = $1 AND (owner_id = $2 OR contact_id = $2)",
      [contactRecordId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listAcceptedPeerIds(userId: string): Promise<string[]> {
    const res = await this.getPool().query(
      `
      SELECT DISTINCT peer_id FROM (
        SELECT CASE WHEN owner_id = $1 THEN contact_id ELSE owner_id END AS peer_id
        FROM public.contacts
        WHERE (owner_id = $1 OR contact_id = $1) AND status = 'accepted'
        UNION
        SELECT cm2.user_id AS peer_id
        FROM public.conversation_members cm1
        JOIN public.conversation_members cm2 ON cm2.conversation_id = cm1.conversation_id
        WHERE cm1.user_id = $1 AND cm2.user_id <> $1 AND cm1.left_at IS NULL AND cm2.left_at IS NULL
      ) peers
      `,
      [userId]
    );
    return res.rows.map((r) => String(r.peer_id));
  }

  async listBlocks(userId: string): Promise<BlockedUserRecord[]> {
    const res = await this.getPool().query(
      `
      SELECT b.*, p.username, p.display_name, p.avatar_url
      FROM public.user_blocks b
      JOIN public.profiles p ON p.id = b.blocked_id
      WHERE b.blocker_id = $1
      ORDER BY b.created_at DESC
      `,
      [userId]
    );
    return res.rows.map((r) => ({
      blockerId: String(r.blocker_id),
      blockedId: String(r.blocked_id),
      reason: r.reason ? String(r.reason) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      user: {
        id: String(r.blocked_id),
        username: String(r.username),
        displayName: String(r.display_name),
        avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
      },
    }));
  }

  async blockUser(
    blockerId: string,
    blockedId: string,
    reason?: string
  ): Promise<BlockedUserRecord> {
    if (blockerId === blockedId) {
      throw new AppError(400, "VALIDATION_ERROR", "You cannot block yourself.");
    }
    const targetRes = await this.getPool().query(
      "SELECT id, username, display_name, avatar_url FROM public.profiles WHERE id = $1",
      [blockedId]
    );
    const target = targetRes.rows[0];
    if (!target) throw new AppError(404, "NOT_FOUND", "User not found.");

    const res = await this.getPool().query(
      `
      INSERT INTO public.user_blocks (blocker_id, blocked_id, reason)
      VALUES ($1, $2, $3)
      ON CONFLICT (blocker_id, blocked_id) DO UPDATE SET reason = COALESCE($3, public.user_blocks.reason)
      RETURNING *
      `,
      [blockerId, blockedId, reason ?? null]
    );
    const row = res.rows[0]!;
    await this.getPool().query(
      `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id) VALUES ($1, 'user.blocked', 'user', $2)`,
      [blockerId, blockedId]
    );
    return {
      blockerId,
      blockedId,
      reason: row.reason ? String(row.reason) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
      user: {
        id: String(target.id),
        username: String(target.username),
        displayName: String(target.display_name),
        avatarUrl: target.avatar_url ? String(target.avatar_url) : null,
      },
    };
  }

  async unblockUser(blockerId: string, blockedId: string): Promise<boolean> {
    const res = await this.getPool().query(
      "DELETE FROM public.user_blocks WHERE blocker_id = $1 AND blocked_id = $2",
      [blockerId, blockedId]
    );
    if ((res.rowCount ?? 0) > 0) {
      await this.getPool().query(
        `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id) VALUES ($1, 'user.unblocked', 'user', $2)`,
        [blockerId, blockedId]
      );
      return true;
    }
    return false;
  }

  async isBlockedBetween(
    userA: string,
    userB: string
  ): Promise<{ aBlockedB: boolean; bBlockedA: boolean }> {
    const res = await this.getPool().query(
      `
      SELECT blocker_id, blocked_id
      FROM public.user_blocks
      WHERE (blocker_id = $1 AND blocked_id = $2)
         OR (blocker_id = $2 AND blocked_id = $1)
      `,
      [userA, userB]
    );
    return {
      aBlockedB: res.rows.some(
        (r) => String(r.blocker_id) === userA && String(r.blocked_id) === userB
      ),
      bBlockedA: res.rows.some(
        (r) => String(r.blocker_id) === userB && String(r.blocked_id) === userA
      ),
    };
  }

  async createReport(
    reporterId: string,
    input: {
      targetType: ReportRecord["targetType"];
      targetId: string;
      reason: string;
      details?: string;
    }
  ): Promise<ReportRecord> {
    const res = await this.getPool().query(
      `
      INSERT INTO public.user_reports (reporter_id, target_type, target_id, reason, details)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [reporterId, input.targetType, input.targetId, input.reason, input.details ?? null]
    );
    const row = res.rows[0]!;
    await this.getPool().query(
      `INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'report.created', $2, $3, $4::jsonb)`,
      [reporterId, input.targetType, input.targetId, JSON.stringify({ reason: input.reason })]
    );
    return {
      id: String(row.id),
      reporterId: String(row.reporter_id),
      targetType: row.target_type as ReportRecord["targetType"],
      targetId: String(row.target_id),
      reason: String(row.reason),
      details: row.details ? String(row.details) : null,
      status: row.status as ReportRecord["status"],
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async getOrCreateDirectConversation(
    userA: string,
    userB: string
  ): Promise<ConversationSummary> {
    if (userA === userB) {
      throw new AppError(400, "VALIDATION_ERROR", "Cannot create a direct chat with yourself.");
    }
    const peerRes = await this.getPool().query(
      "SELECT id FROM public.profiles WHERE id = $1 AND is_suspended = false",
      [userB]
    );
    if (!peerRes.rows[0]) {
      throw new AppError(404, "NOT_FOUND", "Recipient user not found.");
    }
    const blocks = await this.isBlockedBetween(userA, userB);
    if (blocks.aBlockedB || blocks.bBlockedA) {
      throw new AppError(403, "FORBIDDEN", "Cannot start a conversation with a blocked user.");
    }

    const pairKey = buildDirectPairKey(userA, userB);
    const client = await this.getPool().connect();
    let conversationId: string;
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        "SELECT id FROM public.conversations WHERE direct_pair_key = $1 LIMIT 1",
        [pairKey]
      );
      if (existing.rows[0]) {
        conversationId = String(existing.rows[0].id);
        // Unhide if previously deleted from inbox
        await client.query(
          "UPDATE public.conversation_members SET hidden_at = NULL WHERE conversation_id = $1 AND user_id = $2",
          [conversationId, userA]
        );
      } else {
        const created = await client.query(
          `INSERT INTO public.conversations (type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2)
           ON CONFLICT (direct_pair_key) DO UPDATE SET updated_at = now()
           RETURNING id`,
          [pairKey, userA]
        );
        conversationId = String(created.rows[0]!.id);
        await client.query(
          `INSERT INTO public.conversation_members (conversation_id, user_id, role)
           VALUES ($1, $2, 'member'), ($1, $3, 'member')
           ON CONFLICT (conversation_id, user_id) DO NOTHING`,
          [conversationId, userA, userB]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      if (isPgUniqueViolation(err)) {
        const retry = await this.getPool().query(
          "SELECT id FROM public.conversations WHERE direct_pair_key = $1 LIMIT 1",
          [pairKey]
        );
        conversationId = String(retry.rows[0]!.id);
      } else {
        throw err;
      }
    } finally {
      client.release();
    }

    const summary = await this.getConversationForUser(conversationId, userA);
    if (!summary) throw new AppError(500, "INTERNAL_ERROR", "Failed to load conversation.");
    return summary;
  }

  private async queryConversations(
    userId: string,
    conversationId?: string,
    filter: "all" | "unread" | "archived" = "all"
  ): Promise<ConversationSummary[]> {
    const params: unknown[] = [userId];
    const where: string[] = ["cm.user_id = $1", "cm.left_at IS NULL"];

    if (conversationId) {
      params.push(conversationId);
      where.push(`c.id = $${params.length}`);
    } else {
      where.push("cm.hidden_at IS NULL");
      if (filter === "archived") {
        where.push("cm.is_archived = true");
      } else if (filter === "unread") {
        where.push("cm.is_archived = false");
        where.push("(cm.unread_count > 0 OR cm.is_marked_unread = true)");
      } else {
        where.push("cm.is_archived = false");
      }
    }

    const res = await this.getPool().query(
      `
      SELECT c.*,
             cm.unread_count, cm.is_archived, cm.is_pinned, cm.is_marked_unread,
             cm.muted_until, cm.draft_text, cm.cleared_before_at,
             peer.id AS peer_id, peer.username AS peer_username,
             peer.display_name AS peer_display_name, peer.bio AS peer_bio,
             peer.status_text AS peer_status_text, peer.avatar_url AS peer_avatar_url,
             peer.last_seen_at AS peer_last_seen_at,
             ps.last_seen_visibility AS peer_last_seen_vis,
             EXISTS (
               SELECT 1 FROM public.user_blocks b
               WHERE b.blocker_id = $1 AND b.blocked_id = peer.id
             ) AS is_blocked_by_me,
             EXISTS (
               SELECT 1 FROM public.user_blocks b2
               WHERE b2.blocker_id = peer.id AND b2.blocked_id = $1
             ) AS has_blocked_me,
             lm.id AS lm_id, lm.sender_id AS lm_sender_id, lm.body AS lm_body,
             lm.message_type AS lm_type, lm.deleted_for_all_at AS lm_deleted_at,
             lm.created_at AS lm_created_at
      FROM public.conversation_members cm
      JOIN public.conversations c ON c.id = cm.conversation_id
      LEFT JOIN public.conversation_members pcm
        ON pcm.conversation_id = c.id AND pcm.user_id <> $1 AND c.type = 'direct'
      LEFT JOIN public.profiles peer ON peer.id = pcm.user_id
      LEFT JOIN public.user_settings ps ON ps.user_id = peer.id
      LEFT JOIN public.messages lm
        ON lm.id = c.last_message_id
        AND (cm.cleared_before_at IS NULL OR lm.client_created_at > cm.cleared_before_at)
        AND NOT ($1 = ANY(lm.deleted_for_users))
      WHERE ${where.join(" AND ")}
      ORDER BY cm.is_pinned DESC, c.last_message_at DESC, c.id DESC
      `,
      params
    );

    const lastMsgIds = res.rows
      .map((r) => (r.lm_id ? String(r.lm_id) : null))
      .filter(Boolean) as string[];
    const receiptStates = new Map<string, "server_stored" | "delivered" | "read">();
    if (lastMsgIds.length > 0) {
      const rr = await this.getPool().query(
        `SELECT message_id, user_id, state FROM public.message_receipts
         WHERE message_id = ANY($1::uuid[]) AND state IN ('delivered', 'read')`,
        [lastMsgIds]
      );
      for (const row of rr.rows) {
        const mId = String(row.message_id);
        const state = String(row.state);
        if (String(row.user_id) === userId) continue;
        if (state === "read") receiptStates.set(mId, "read");
        else if (state === "delivered" && receiptStates.get(mId) !== "read") {
          receiptStates.set(mId, "delivered");
        }
      }
    }

    return res.rows.map((r) => ({
      id: String(r.id),
      type: r.type as ConversationSummary["type"],
      title: r.title ? String(r.title) : null,
      description: r.description ? String(r.description) : null,
      avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
      isE2ee: Boolean(r.is_e2ee),
      workspaceEnabled: Boolean(r.workspace_enabled),
      unreadCount: Number(r.unread_count ?? 0),
      isArchived: Boolean(r.is_archived),
      isPinned: Boolean(r.is_pinned),
      isMarkedUnread: Boolean(r.is_marked_unread),
      mutedUntil: r.muted_until ? new Date(String(r.muted_until)).toISOString() : null,
      draftText: r.draft_text ? String(r.draft_text) : null,
      clearedBeforeAt: r.cleared_before_at
        ? new Date(String(r.cleared_before_at)).toISOString()
        : null,
      lastMessageAt: new Date(String(r.last_message_at)).toISOString(),
      lastMessage: r.lm_id
        ? {
            id: String(r.lm_id),
            senderId: String(r.lm_sender_id),
            body: r.lm_deleted_at ? null : r.lm_body ? String(r.lm_body) : null,
            messageType: r.lm_type as MessageRecord["messageType"],
            deletedForAllAt: r.lm_deleted_at
              ? new Date(String(r.lm_deleted_at)).toISOString()
              : null,
            createdAt: new Date(String(r.lm_created_at)).toISOString(),
            deliveryStatus: receiptStates.get(String(r.lm_id)) ?? "server_stored",
          }
        : null,
      peer: r.peer_id
        ? {
            id: String(r.peer_id),
            username: String(r.peer_username),
            displayName: String(r.peer_display_name),
            bio: String(r.peer_bio ?? ""),
            statusText: String(r.peer_status_text ?? ""),
            avatarUrl: r.peer_avatar_url ? String(r.peer_avatar_url) : null,
            lastSeenAt:
              r.peer_last_seen_vis === "nobody"
                ? null
                : r.peer_last_seen_at
                  ? new Date(String(r.peer_last_seen_at)).toISOString()
                  : null,
            isOnline: false, // Enriched live by presence service!
            isBlockedByMe: Boolean(r.is_blocked_by_me),
            hasBlockedMe: Boolean(r.has_blocked_me),
          }
        : null,
    }));
  }

  async listConversations(
    userId: string,
    filter: "all" | "unread" | "archived"
  ): Promise<ConversationSummary[]> {
    return this.queryConversations(userId, undefined, filter);
  }

  async getConversationForUser(
    conversationId: string,
    userId: string
  ): Promise<ConversationSummary | null> {
    const rows = await this.queryConversations(userId, conversationId);
    return rows[0] ?? null;
  }

  async isConversationMember(conversationId: string, userId: string): Promise<boolean> {
    const res = await this.getPool().query(
      "SELECT 1 FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL LIMIT 1",
      [conversationId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listConversationMemberIds(conversationId: string): Promise<string[]> {
    const res = await this.getPool().query(
      "SELECT user_id FROM public.conversation_members WHERE conversation_id = $1 AND left_at IS NULL",
      [conversationId]
    );
    return res.rows.map((r) => String(r.user_id));
  }

  async updateConversationPrefs(
    conversationId: string,
    userId: string,
    patch: {
      isArchived?: boolean;
      isPinned?: boolean;
      mutedUntil?: string | null;
      draftText?: string | null;
      isMarkedUnread?: boolean;
    }
  ): Promise<ConversationSummary> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;
    if (patch.isArchived !== undefined) {
      sets.push(`is_archived = $${idx++}`);
      values.push(patch.isArchived);
    }
    if (patch.isPinned !== undefined) {
      sets.push(`is_pinned = $${idx++}`);
      values.push(patch.isPinned);
    }
    if (patch.mutedUntil !== undefined) {
      sets.push(`muted_until = $${idx++}`);
      values.push(patch.mutedUntil);
    }
    if (patch.draftText !== undefined) {
      sets.push(`draft_text = $${idx++}`);
      values.push(patch.draftText);
    }
    if (patch.isMarkedUnread !== undefined) {
      sets.push(`is_marked_unread = $${idx++}`);
      values.push(patch.isMarkedUnread);
    }
    values.push(conversationId, userId);

    const res = await this.getPool().query(
      `UPDATE public.conversation_members SET ${sets.join(", ")}
       WHERE conversation_id = $${idx} AND user_id = $${idx + 1} AND left_at IS NULL
       RETURNING conversation_id`,
      values
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
    }
    return (await this.getConversationForUser(conversationId, userId))!;
  }

  async clearConversationHistory(conversationId: string, userId: string): Promise<void> {
    const res = await this.getPool().query(
      `UPDATE public.conversation_members
       SET cleared_before_at = now(), unread_count = 0, is_marked_unread = false
       WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, userId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
    }
  }

  async hideConversationForUser(conversationId: string, userId: string): Promise<void> {
    const res = await this.getPool().query(
      `UPDATE public.conversation_members
       SET hidden_at = now(), cleared_before_at = now(), unread_count = 0, is_marked_unread = false
       WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, userId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
    }
  }

  async listMessages(
    conversationId: string,
    userId: string,
    beforeCursor?: string,
    limit: number = 40
  ): Promise<ListMessagesResult> {
    const memberRes = await this.getPool().query(
      "SELECT cleared_before_at FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL",
      [conversationId, userId]
    );
    if (!memberRes.rows[0]) {
      throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
    }
    const clearedBeforeAt = memberRes.rows[0].cleared_before_at
      ? new Date(String(memberRes.rows[0].cleared_before_at)).toISOString()
      : null;

    const safeLimit = Math.min(Math.max(1, limit), 100);
    const params: unknown[] = [conversationId, userId];
    const where: string[] = [
      "m.conversation_id = $1",
      "NOT ($2 = ANY(m.deleted_for_users))",
    ];
    if (clearedBeforeAt) {
      params.push(clearedBeforeAt);
      where.push(`m.client_created_at > $${params.length}`);
    }
    if (beforeCursor) {
      const decoded = decodeCursor(beforeCursor);
      if (decoded) {
        params.push(decoded.t, decoded.id);
        where.push(`(m.client_created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
      }
    }
    params.push(safeLimit + 1);

    const res = await this.getPool().query(
      `
      SELECT m.*
      FROM public.messages m
      WHERE ${where.join(" AND ")}
      ORDER BY m.client_created_at DESC, m.id DESC
      LIMIT $${params.length}
      `,
      params
    );

    const hasMore = res.rows.length > safeLimit;
    const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const hydrated = await this.hydrateMessages(this.getPool(), slice, userId);
    // Reverse to chronological ascending for timeline display
    const ordered = hydrated.reverse();
    const oldest = ordered[0];
    return {
      messages: ordered,
      hasMore,
      nextCursor: hasMore && oldest ? encodeCursor(oldest.clientCreatedAt, oldest.id) : null,
    };
  }

  async listPinnedMessages(conversationId: string, userId: string): Promise<MessageRecord[]> {
    const ok = await this.isConversationMember(conversationId, userId);
    if (!ok) throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");

    const res = await this.getPool().query(
      `SELECT * FROM public.messages
       WHERE conversation_id = $1 AND is_pinned = true AND deleted_for_all_at IS NULL
         AND NOT ($2 = ANY(deleted_for_users))
       ORDER BY created_at DESC LIMIT 20`,
      [conversationId, userId]
    );
    return this.hydrateMessages(this.getPool(), res.rows, userId);
  }

  async sendMessage(
    conversationId: string,
    senderId: string,
    senderDeviceId: string | null,
    input: SendMessageInput
  ): Promise<SendMessageResult> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");

      const membersRes = await client.query(
        "SELECT user_id FROM public.conversation_members WHERE conversation_id = $1 AND left_at IS NULL",
        [conversationId]
      );
      const memberUserIds = membersRes.rows.map((r) => String(r.user_id));
      if (!memberUserIds.includes(senderId)) {
        throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
      }

      // Enforce block rules for 1:1 conversations
      const convRes = await client.query(
        "SELECT type FROM public.conversations WHERE id = $1",
        [conversationId]
      );
      if (convRes.rows[0]?.type === "direct") {
        const peerId = memberUserIds.find((id) => id !== senderId);
        if (peerId) {
          const blk = await client.query(
            `SELECT 1 FROM public.user_blocks
             WHERE (blocker_id = $1 AND blocked_id = $2)
                OR (blocker_id = $2 AND blocked_id = $1)
             LIMIT 1`,
            [senderId, peerId]
          );
          if ((blk.rowCount ?? 0) > 0) {
            throw new AppError(403, "FORBIDDEN", "Messaging is blocked between these users.");
          }
        }
      }

      // Idempotency check
      const dupRes = await client.query(
        `SELECT * FROM public.messages
         WHERE conversation_id = $1 AND sender_id = $2 AND client_msg_id = $3
         LIMIT 1`,
        [conversationId, senderId, input.clientMsgId]
      );
      if (dupRes.rows[0]) {
        await client.query("COMMIT");
        const [hydrated] = await this.hydrateMessages(this.getPool(), [dupRes.rows[0]], senderId);
        return { message: hydrated!, duplicate: true, memberUserIds };
      }

      const id = generateUuidV7();
      const clientCreatedAt = input.clientCreatedAt
        ? new Date(input.clientCreatedAt).toISOString()
        : new Date().toISOString();

      // Verify senderDeviceId exists in public.devices for this user so an unregistered
      // client UUID never aborts message persistence with FK violation (23503).
      let validDeviceId: string | null = null;
      if (senderDeviceId) {
        const devCheck = await client.query(
          "SELECT 1 FROM public.devices WHERE id = $1 AND user_id = $2 LIMIT 1",
          [senderDeviceId, senderId]
        );
        if ((devCheck.rowCount ?? 0) > 0) {
          validDeviceId = senderDeviceId;
        }
      }

      // Verify replyToId exists in this conversation so replying to an unsynced
      // local-only message never aborts INSERT with FK violation (23503).
      let validReplyToId: string | null = null;
      if (input.replyToId) {
        const replyCheck = await client.query(
          `SELECT id FROM public.messages
           WHERE conversation_id = $1 AND (id = $2 OR client_msg_id = $2)
           LIMIT 1`,
          [conversationId, input.replyToId]
        );
        if (replyCheck.rows[0]) {
          validReplyToId = String(replyCheck.rows[0].id);
        }
      }

      const inserted = await client.query(
        `
        INSERT INTO public.messages (
          id, client_msg_id, conversation_id, sender_id, sender_device_id,
          message_type, body, origin_transport, reply_to_id, client_created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
        `,
        [
          id,
          input.clientMsgId,
          conversationId,
          senderId,
          validDeviceId,
          input.messageType,
          input.body,
          input.originTransport,
          validReplyToId,
          clientCreatedAt,
        ]
      );

      // Record ONLY server_stored — NEVER fake recipient delivered!
      await client.query(
        `INSERT INTO public.message_receipts (message_id, user_id, device_id, state, transport)
         VALUES ($1, $2, $3, 'server_stored', $4)
         ON CONFLICT DO NOTHING`,
        [id, senderId, validDeviceId, input.originTransport]
      );

      await client.query(
        `UPDATE public.conversations SET last_message_id = $2, last_message_at = GREATEST(last_message_at, $3::timestamptz) WHERE id = $1`,
        [conversationId, id, clientCreatedAt]
      );

      // Increment unread count & unhide conversation for recipients
      await client.query(
        `UPDATE public.conversation_members
         SET unread_count = unread_count + 1, hidden_at = NULL
         WHERE conversation_id = $1 AND user_id <> $2 AND left_at IS NULL`,
        [conversationId, senderId]
      );
      await client.query(
        `UPDATE public.conversation_members
         SET draft_text = NULL, hidden_at = NULL
         WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, senderId]
      );

      await client.query("COMMIT");
      const [hydrated] = await this.hydrateMessages(this.getPool(), [inserted.rows[0]!], senderId);
      return { message: hydrated!, duplicate: false, memberUserIds };
    } catch (err) {
      await client.query("ROLLBACK");
      // Handle concurrent duplicate retries (Socket.IO + REST outbox race) gracefully
      if (isPgUniqueViolation(err)) {
        const dupRes = await this.getPool().query(
          `SELECT * FROM public.messages
           WHERE conversation_id = $1 AND sender_id = $2 AND client_msg_id = $3
           LIMIT 1`,
          [conversationId, senderId, input.clientMsgId]
        );
        if (dupRes.rows[0]) {
          const memberUserIds = await this.listConversationMemberIds(conversationId);
          const [hydrated] = await this.hydrateMessages(
            this.getPool(),
            [dupRes.rows[0]],
            senderId
          );
          return { message: hydrated!, duplicate: true, memberUserIds };
        }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async editMessage(
    messageId: string,
    userId: string,
    body: string
  ): Promise<{ message: MessageRecord; memberUserIds: string[] }> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        "SELECT * FROM public.messages WHERE id = $1 OR client_msg_id = $1 LIMIT 1",
        [messageId]
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Message not found.");
      const realId = String(row.id);
      if (String(row.sender_id) !== userId) {
        throw new AppError(403, "FORBIDDEN", "You can only edit your own messages.");
      }
      if (row.deleted_for_all_at) {
        throw new AppError(400, "VALIDATION_ERROR", "Cannot edit a deleted message.");
      }

      await client.query(
        "INSERT INTO public.message_edits (message_id, previous_body) VALUES ($1, $2)",
        [realId, row.body]
      );
      const updated = await client.query(
        "UPDATE public.messages SET body = $2, edited_at = now() WHERE id = $1 RETURNING *",
        [realId, body]
      );
      await client.query("COMMIT");

      const memberUserIds = await this.listConversationMemberIds(String(row.conversation_id));
      const [hydrated] = await this.hydrateMessages(this.getPool(), [updated.rows[0]!], userId);
      return { message: hydrated!, memberUserIds };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteMessage(
    messageId: string,
    userId: string,
    scope: "me" | "everyone"
  ): Promise<{ conversationId: string; messageId: string; scope: "me" | "everyone"; memberUserIds: string[] }> {
    const existing = await this.getPool().query(
      "SELECT * FROM public.messages WHERE id = $1 OR client_msg_id = $1 LIMIT 1",
      [messageId]
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND", "Message not found.");
    const realId = String(row.id);
    const conversationId = String(row.conversation_id);
    const ok = await this.isConversationMember(conversationId, userId);
    if (!ok) throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");

    if (scope === "everyone") {
      if (String(row.sender_id) !== userId) {
        throw new AppError(403, "FORBIDDEN", "You can only delete your own messages for everyone.");
      }
      await this.getPool().query(
        `UPDATE public.messages SET body = NULL, ciphertext = NULL, deleted_for_all_at = now(), is_pinned = false WHERE id = $1`,
        [realId]
      );
      const memberUserIds = await this.listConversationMemberIds(conversationId);
      return { conversationId, messageId: realId, scope, memberUserIds };
    }

    await this.getPool().query(
      `UPDATE public.messages
       SET deleted_for_users = CASE
         WHEN $2 = ANY(deleted_for_users) THEN deleted_for_users
         ELSE array_append(deleted_for_users, $2)
       END
       WHERE id = $1`,
      [realId, userId]
    );
    return { conversationId, messageId: realId, scope, memberUserIds: [userId] };
  }

  async forwardMessage(
    sourceMessageId: string,
    senderId: string,
    senderDeviceId: string | null,
    targetConversationIds: string[]
  ): Promise<SendMessageResult[]> {
    const srcRes = await this.getPool().query("SELECT * FROM public.messages WHERE id = $1", [
      sourceMessageId,
    ]);
    const src = srcRes.rows[0];
    if (!src || src.deleted_for_all_at) {
      throw new AppError(404, "NOT_FOUND", "Original message not found.");
    }
    const canReadSrc = await this.isConversationMember(String(src.conversation_id), senderId);
    if (!canReadSrc) {
      throw new AppError(403, "FORBIDDEN", "Cannot forward a message you cannot access.");
    }

    const results: SendMessageResult[] = [];
    for (const targetId of targetConversationIds) {
      const sent = await this.sendMessage(targetId, senderId, senderDeviceId, {
        clientMsgId: generateUuidV7(),
        messageType: src.message_type as SendMessageInput["messageType"],
        body: String(src.body ?? ""),
        originTransport: "cloud",
      });
      await this.getPool().query(
        "UPDATE public.messages SET forwarded_from_id = $2 WHERE id = $1",
        [sent.message.id, sourceMessageId]
      );
      sent.message.forwardedFromId = sourceMessageId;
      results.push(sent);
    }
    return results;
  }

  async toggleReaction(
    messageId: string,
    userId: string,
    emoji: string
  ): Promise<{ conversationId: string; messageId: string; reactions: MessageReactionSummary[]; memberUserIds: string[] }> {
    const msgRes = await this.getPool().query(
      "SELECT conversation_id, deleted_for_all_at FROM public.messages WHERE id = $1",
      [messageId]
    );
    const msg = msgRes.rows[0];
    if (!msg || msg.deleted_for_all_at) throw new AppError(404, "NOT_FOUND", "Message not found.");
    const conversationId = String(msg.conversation_id);
    if (!(await this.isConversationMember(conversationId, userId))) {
      throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");
    }

    const del = await this.getPool().query(
      "DELETE FROM public.message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3",
      [messageId, userId, emoji]
    );
    if ((del.rowCount ?? 0) === 0) {
      await this.getPool().query(
        "INSERT INTO public.message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)",
        [messageId, userId, emoji]
      );
    }

    const allRes = await this.getPool().query(
      "SELECT emoji, user_id FROM public.message_reactions WHERE message_id = $1",
      [messageId]
    );
    const grouped = new Map<string, string[]>();
    for (const r of allRes.rows) {
      const e = String(r.emoji);
      if (!grouped.has(e)) grouped.set(e, []);
      grouped.get(e)!.push(String(r.user_id));
    }
    const reactions: MessageReactionSummary[] = [...grouped.entries()].map(
      ([em, userIds]) => ({
        emoji: em,
        count: userIds.length,
        userIds,
        reactedByMe: userIds.includes(userId),
      })
    );
    const memberUserIds = await this.listConversationMemberIds(conversationId);
    return { conversationId, messageId, reactions, memberUserIds };
  }

  async setPinState(
    messageId: string,
    userId: string,
    pinned: boolean
  ): Promise<{ conversationId: string; messageId: string; isPinned: boolean; memberUserIds: string[] }> {
    const msgRes = await this.getPool().query(
      "SELECT conversation_id, deleted_for_all_at FROM public.messages WHERE id = $1",
      [messageId]
    );
    const msg = msgRes.rows[0];
    if (!msg || msg.deleted_for_all_at) throw new AppError(404, "NOT_FOUND", "Message not found.");
    const conversationId = String(msg.conversation_id);
    if (!(await this.isConversationMember(conversationId, userId))) {
      throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");
    }
    await this.getPool().query("UPDATE public.messages SET is_pinned = $2 WHERE id = $1", [
      messageId,
      pinned,
    ]);
    const memberUserIds = await this.listConversationMemberIds(conversationId);
    return { conversationId, messageId, isPinned: pinned, memberUserIds };
  }

  async setBookmark(
    userId: string,
    messageId: string,
    bookmarked: boolean,
    note?: string,
    tags?: string[]
  ): Promise<boolean> {
    const msgRes = await this.getPool().query(
      "SELECT conversation_id FROM public.messages WHERE id = $1",
      [messageId]
    );
    if (!msgRes.rows[0]) throw new AppError(404, "NOT_FOUND", "Message not found.");
    if (!(await this.isConversationMember(String(msgRes.rows[0].conversation_id), userId))) {
      throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");
    }
    if (bookmarked) {
      await this.getPool().query(
        `INSERT INTO public.message_bookmarks (user_id, message_id, note, tags)
         VALUES ($1, $2, $3, $4::text[])
         ON CONFLICT (user_id, message_id) DO UPDATE SET note = COALESCE($3, public.message_bookmarks.note)`,
        [userId, messageId, note ?? null, tags ?? []]
      );
      return true;
    }
    await this.getPool().query(
      "DELETE FROM public.message_bookmarks WHERE user_id = $1 AND message_id = $2",
      [userId, messageId]
    );
    return false;
  }

  async listBookmarks(userId: string): Promise<MessageRecord[]> {
    const res = await this.getPool().query(
      `
      SELECT m.*
      FROM public.message_bookmarks b
      JOIN public.messages m ON m.id = b.message_id
      WHERE b.user_id = $1 AND m.deleted_for_all_at IS NULL
        AND public.is_conversation_member(m.conversation_id, $1)
      ORDER BY b.created_at DESC
      LIMIT 100
      `,
      [userId]
    );
    return this.hydrateMessages(this.getPool(), res.rows, userId);
  }

  async searchMessages(
    userId: string,
    query: string,
    conversationId?: string,
    limit: number = 25
  ): Promise<MessageRecord[]> {
    const params: unknown[] = [userId, query.trim()];
    const where: string[] = [
      "cm.user_id = $1",
      "cm.left_at IS NULL",
      "m.is_encrypted = false",
      "m.deleted_for_all_at IS NULL",
      "NOT ($1 = ANY(m.deleted_for_users))",
      "(cm.cleared_before_at IS NULL OR m.client_created_at > cm.cleared_before_at)",
      "(m.search_vector @@ plainto_tsquery('english', $2) OR m.body ILIKE '%' || $2 || '%')",
    ];
    if (conversationId) {
      params.push(conversationId);
      where.push(`m.conversation_id = $${params.length}`);
    }
    params.push(Math.min(limit, 50));

    const res = await this.getPool().query(
      `
      SELECT m.*
      FROM public.messages m
      JOIN public.conversation_members cm ON cm.conversation_id = m.conversation_id
      WHERE ${where.join(" AND ")}
      ORDER BY m.client_created_at DESC
      LIMIT $${params.length}
      `,
      params
    );
    return this.hydrateMessages(this.getPool(), res.rows, userId);
  }

  async recordDelivered(
    messageId: string,
    recipientUserId: string,
    deviceId: string | null,
    transport: OriginTransport
  ): Promise<ReceiptUpdateResult | null> {
    const msgRes = await this.getPool().query(
      "SELECT conversation_id, sender_id FROM public.messages WHERE id = $1",
      [messageId]
    );
    const msg = msgRes.rows[0];
    if (!msg) return null;
    const conversationId = String(msg.conversation_id);
    const senderId = String(msg.sender_id);
    // Only a RECIPIENT (not sender) confirms delivered!
    if (senderId === recipientUserId) return null;
    if (!(await this.isConversationMember(conversationId, recipientUserId))) return null;

    let validDeviceId: string | null = null;
    if (deviceId) {
      const devCheck = await this.getPool().query(
        "SELECT 1 FROM public.devices WHERE id = $1 AND user_id = $2 LIMIT 1",
        [deviceId, recipientUserId]
      );
      if ((devCheck.rowCount ?? 0) > 0) validDeviceId = deviceId;
    }

    const insertRes = await this.getPool().query(
      `INSERT INTO public.message_receipts (message_id, user_id, device_id, state, transport)
       VALUES ($1, $2, $3, 'delivered', $4)
       ON CONFLICT (message_id, user_id, state) DO NOTHING
       RETURNING message_id`,
      [messageId, recipientUserId, validDeviceId, transport]
    );

    // Strictly idempotent: skip redundant socket broadcasts & cache churn on duplicate ACKs
    if ((insertRes.rowCount ?? 0) === 0) {
      return null;
    }

    const memberUserIds = await this.listConversationMemberIds(conversationId);
    return {
      conversationId,
      messageId,
      userId: recipientUserId,
      state: "delivered",
      transport,
      notifyUserIds: memberUserIds,
    };
  }

  async markConversationRead(
    conversationId: string,
    readerUserId: string,
    deviceId: string | null,
    lastReadMessageId?: string
  ): Promise<{ updatedMessageIds: string[]; notifyUserIds: string[]; suppressedByPrivacy: boolean }> {
    if (!(await this.isConversationMember(conversationId, readerUserId))) {
      throw new AppError(403, "FORBIDDEN", "Not a member of this conversation.");
    }

    const privacyRes = await this.getPool().query(
      "SELECT read_receipts_enabled FROM public.user_settings WHERE user_id = $1",
      [readerUserId]
    );
    const readReceiptsEnabled = privacyRes.rows[0]?.read_receipts_enabled ?? true;

    await this.getPool().query(
      `UPDATE public.conversation_members
       SET unread_count = 0, is_marked_unread = false,
           last_read_at = now(),
           last_read_message_id = COALESCE($3, last_read_message_id)
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, readerUserId, lastReadMessageId ?? null]
    );

    if (!readReceiptsEnabled) {
      return { updatedMessageIds: [], notifyUserIds: [], suppressedByPrivacy: true };
    }

    const unreadRes = await this.getPool().query(
      `SELECT m.id FROM public.messages m
       WHERE m.conversation_id = $1 AND m.sender_id <> $2
         AND NOT EXISTS (
           SELECT 1 FROM public.message_receipts r
           WHERE r.message_id = m.id AND r.user_id = $2 AND r.state = 'read'
         )
       ORDER BY m.client_created_at DESC LIMIT 100`,
      [conversationId, readerUserId]
    );
    let validDeviceId: string | null = null;
    if (deviceId) {
      const devCheck = await this.getPool().query(
        "SELECT 1 FROM public.devices WHERE id = $1 AND user_id = $2 LIMIT 1",
        [deviceId, readerUserId]
      );
      if ((devCheck.rowCount ?? 0) > 0) validDeviceId = deviceId;
    }

    const ids = unreadRes.rows.map((r) => String(r.id));
    for (const id of ids) {
      await this.getPool().query(
        `INSERT INTO public.message_receipts (message_id, user_id, device_id, state, transport)
         VALUES ($1, $2, $3, 'delivered', 'cloud'), ($1, $2, $3, 'read', 'cloud')
         ON CONFLICT (message_id, user_id, state) DO NOTHING`,
        [id, readerUserId, validDeviceId]
      );
    }

    const memberUserIds = await this.listConversationMemberIds(conversationId);
    return { updatedMessageIds: ids, notifyUserIds: memberUserIds, suppressedByPrivacy: false };
  }

  async listNotifications(userId: string, limit: number = 50): Promise<NotificationRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [userId, Math.min(limit, 100)]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      type: String(r.type),
      title: String(r.title),
      body: String(r.body ?? ""),
      actorId: r.actor_id ? String(r.actor_id) : null,
      resourceType: r.resource_type ? String(r.resource_type) : null,
      resourceId: r.resource_id ? String(r.resource_id) : null,
      isRead: Boolean(r.is_read),
      readAt: r.read_at ? new Date(String(r.read_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<boolean> {
    const res = await this.getPool().query(
      `UPDATE public.notifications SET is_read = true, read_at = now() WHERE id = $1 AND user_id = $2`,
      [notificationId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    await this.getPool().query(
      `UPDATE public.notifications SET is_read = true, read_at = now() WHERE user_id = $1 AND is_read = false`,
      [userId]
    );
  }

  async syncBatchMessages(
    senderId: string,
    senderDeviceId: string | null,
    items: SyncBatchItem[]
  ): Promise<{
    results: SyncMessageResultItem[];
    notifyQueue: Array<{ memberUserIds: string[]; message: MessageRecord }>;
  }> {
    // Preserve caller composition order chronologically within conversations
    const ordered = [...items].sort((a, b) =>
      compareMessagesChronologically(
        { clientMsgId: a.clientMsgId, clientCreatedAt: a.clientCreatedAt ?? new Date(0).toISOString() },
        { clientMsgId: b.clientMsgId, clientCreatedAt: b.clientCreatedAt ?? new Date(0).toISOString() }
      )
    );

    const results: SyncMessageResultItem[] = [];
    const notifyQueue: Array<{ memberUserIds: string[]; message: MessageRecord }> = [];

    for (const item of ordered) {
      const { conversationId, ...msgInput } = item;
      try {
        const res = await this.sendMessage(conversationId, senderId, senderDeviceId, msgInput);
        results.push({
          clientMsgId: item.clientMsgId,
          conversationId,
          status: res.duplicate ? "duplicate" : "stored",
          message: res.message,
        });
        if (!res.duplicate) {
          notifyQueue.push({ memberUserIds: res.memberUserIds, message: res.message });
        }
      } catch (err) {
        const appErr = err as { status?: number; code?: string; message?: string };
        const status = appErr.status ?? 500;
        const code = appErr.code ?? "INTERNAL_ERROR";
        results.push({
          clientMsgId: item.clientMsgId,
          conversationId,
          status: "rejected",
          error: {
            code,
            message: appErr.message ?? "Could not synchronize message.",
            permanent: isPermanentSyncError(status, code),
          },
        });
      }
    }

    return { results, notifyQueue };
  }

  async pullSyncDelta(
    userId: string,
    options: { since?: string; sinceSeq?: number; conversationId?: string; limit?: number }
  ): Promise<{
    messages: MessageRecord[];
    serverTime: string;
    nextSeq: number;
    hasMore: boolean;
  }> {
    const safeLimit = Math.min(Math.max(1, options.limit ?? 100), 200);
    const params: unknown[] = [userId, options.sinceSeq ?? 0];
    const where: string[] = [
      "cm.user_id = $1",
      "cm.left_at IS NULL",
      "NOT ($1 = ANY(m.deleted_for_users))",
      "(cm.cleared_before_at IS NULL OR m.client_created_at > cm.cleared_before_at)",
    ];

    if (options.since) {
      params.push(options.since);
      where.push(`(m.server_seq > $2 OR m.updated_at > $${params.length}::timestamptz)`);
    } else {
      where.push("m.server_seq > $2");
    }

    if (options.conversationId) {
      params.push(options.conversationId);
      where.push(`m.conversation_id = $${params.length}`);
    }

    params.push(safeLimit + 1);
    const res = await this.getPool().query(
      `
      SELECT m.*
      FROM public.messages m
      JOIN public.conversation_members cm ON cm.conversation_id = m.conversation_id
      WHERE ${where.join(" AND ")}
      ORDER BY m.server_seq ASC
      LIMIT $${params.length}
      `,
      params
    );

    const hasMore = res.rows.length > safeLimit;
    const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const hydrated = await this.hydrateMessages(this.getPool(), slice, userId);
    const nextSeq = hydrated.reduce(
      (max, m) => Math.max(max, m.serverSeq ?? 0),
      options.sinceSeq ?? 0
    );

    return {
      messages: hydrated,
      serverTime: new Date().toISOString(),
      nextSeq,
      hasMore,
    };
  }
}
