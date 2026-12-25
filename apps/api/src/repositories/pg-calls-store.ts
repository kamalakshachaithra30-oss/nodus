import type pg from "pg";
import {
  TERMINAL_CALL_STATES,
  canTransitionCallState,
  type CallMediaKind,
  type CallPrivacyOption,
  type CallPrivacySettingsRecord,
  type CallSessionRecord,
  type CallState,
  type CallType,
  type GroupCallRoomRecord,
} from "@nodus/shared-types";
import { AppError } from "../lib/errors.js";
import type { CallsStore } from "./calls-store.js";

function mapPrivacy(userId: string, r?: Record<string, unknown>): CallPrivacySettingsRecord {
  return {
    userId,
    allowCallsFrom: (r?.allow_calls_from as CallPrivacyOption) ?? "everyone",
    allowGroupCalls: r?.allow_group_calls !== undefined ? Boolean(r.allow_group_calls) : true,
    allowCommunityCalls: r?.allow_community_calls !== undefined ? Boolean(r.allow_community_calls) : true,
    silenceUnknownCallers: Boolean(r?.silence_unknown_callers ?? false),
    doNotDisturb: Boolean(r?.do_not_disturb ?? false),
    updatedAt: r?.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
  };
}

function mapCall(r: Record<string, unknown>): CallSessionRecord {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    callType: r.call_type as CallType,
    mediaKind: r.media_kind as CallMediaKind,
    route: r.route as CallSessionRecord["route"],
    initiatorUserId: String(r.initiator_user_id),
    peerUserId: r.peer_user_id ? String(r.peer_user_id) : null,
    state: r.state as CallState,
    startedAt: new Date(String(r.started_at)).toISOString(),
    connectedAt: r.connected_at ? new Date(String(r.connected_at)).toISOString() : null,
    endedAt: r.ended_at ? new Date(String(r.ended_at)).toISOString() : null,
    durationSec: r.duration_sec !== null && r.duration_sec !== undefined ? Number(r.duration_sec) : null,
    endReason: r.end_reason ? String(r.end_reason) : null,
    peerDisplayName: r.peer_display_name ? String(r.peer_display_name) : undefined,
    peerUsername: r.peer_username ? String(r.peer_username) : undefined,
  };
}

export class PostgresCallsStore implements CallsStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async getPrivacySettings(userId: string): Promise<CallPrivacySettingsRecord> {
    const res = await this.getPool().query(`SELECT * FROM public.call_privacy_settings WHERE user_id = $1`, [userId]);
    return mapPrivacy(userId, res.rows[0]);
  }

  async updatePrivacySettings(
    userId: string,
    patch: Partial<Omit<CallPrivacySettingsRecord, "userId" | "updatedAt">>
  ): Promise<CallPrivacySettingsRecord> {
    const cur = await this.getPrivacySettings(userId);
    const m = { ...cur, ...patch };
    const res = await this.getPool().query(
      `INSERT INTO public.call_privacy_settings (
         user_id, allow_calls_from, allow_group_calls, allow_community_calls,
         silence_unknown_callers, do_not_disturb, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (user_id) DO UPDATE SET
         allow_calls_from = EXCLUDED.allow_calls_from,
         allow_group_calls = EXCLUDED.allow_group_calls,
         allow_community_calls = EXCLUDED.allow_community_calls,
         silence_unknown_callers = EXCLUDED.silence_unknown_callers,
         do_not_disturb = EXCLUDED.do_not_disturb,
         updated_at = now()
       RETURNING *`,
      [userId, m.allowCallsFrom, m.allowGroupCalls, m.allowCommunityCalls, m.silenceUnknownCallers, m.doNotDisturb]
    );
    return mapPrivacy(userId, res.rows[0]);
  }

  async listCallHistory(userId: string, conversationId?: string, limit = 50): Promise<CallSessionRecord[]> {
    const params: unknown[] = [userId];
    const where: string[] = ["cp.user_id = $1", "cp.hidden_by_user = false"];
    if (conversationId) {
      params.push(conversationId);
      where.push(`cs.conversation_id = $${params.length}`);
    }
    params.push(Math.min(Math.max(1, limit), 100));
    const res = await this.getPool().query(
      `SELECT cs.*, p.display_name AS peer_display_name, p.username AS peer_username
       FROM public.call_sessions cs
       JOIN public.call_participants cp ON cp.call_id = cs.id
       LEFT JOIN public.profiles p ON p.id = CASE WHEN cs.initiator_user_id = $1 THEN cs.peer_user_id ELSE cs.initiator_user_id END
       WHERE ${where.join(" AND ")}
       ORDER BY cs.started_at DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(mapCall);
  }

  async getCall(callId: string, userId: string): Promise<CallSessionRecord | null> {
    const res = await this.getPool().query(
      `SELECT cs.*, p.display_name AS peer_display_name, p.username AS peer_username
       FROM public.call_sessions cs
       JOIN public.call_participants cp ON cp.call_id = cs.id AND cp.user_id = $2
       LEFT JOIN public.profiles p ON p.id = CASE WHEN cs.initiator_user_id = $2 THEN cs.peer_user_id ELSE cs.initiator_user_id END
       WHERE cs.id = $1`,
      [callId, userId]
    );
    return res.rows[0] ? mapCall(res.rows[0]) : null;
  }

  async isCallParticipant(callId: string, userId: string): Promise<boolean> {
    const res = await this.getPool().query(
      `SELECT 1 FROM public.call_participants WHERE call_id = $1 AND user_id = $2 LIMIT 1`,
      [callId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async initiateCall(params: {
    conversationId: string;
    initiatorUserId: string;
    peerUserId: string | null;
    callType: CallType;
    mediaKind: CallMediaKind;
    route: "internet_webrtc" | "nearby_local" | "sfu_livekit";
  }): Promise<CallSessionRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const mem = await client.query(
        `SELECT 1 FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
        [params.conversationId, params.initiatorUserId]
      );
      if ((mem.rowCount ?? 0) === 0) {
        throw new AppError(403, "FORBIDDEN", "You are not a member of this conversation.");
      }

      if (params.callType === "direct" && params.peerUserId) {
        const blk = await client.query(
          `SELECT 1 FROM public.user_blocks
           WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1`,
          [params.initiatorUserId, params.peerUserId]
        );
        if ((blk.rowCount ?? 0) > 0) {
          throw new AppError(403, "FORBIDDEN", "Calling is blocked between these users.");
        }
        const privRes = await client.query(
          `SELECT allow_calls_from, do_not_disturb FROM public.call_privacy_settings WHERE user_id = $1`,
          [params.peerUserId]
        );
        const allow = privRes.rows[0]?.allow_calls_from ?? "everyone";
        if (allow === "nobody" || privRes.rows[0]?.do_not_disturb) {
          throw new AppError(403, "FORBIDDEN", "Recipient is not accepting calls right now.");
        }

        // Clean up stale unanswered/abandoned calls before checking busy status
        await client.query(
          `UPDATE public.call_sessions
           SET state = 'MISSED', ended_at = now(), end_reason = 'stale_ring_timeout'
           WHERE state = 'RINGING' AND started_at < now() - interval '2 minutes'
             AND (initiator_user_id IN ($1, $2) OR peer_user_id IN ($1, $2))`,
          [params.initiatorUserId, params.peerUserId]
        );
        await client.query(
          `UPDATE public.call_sessions
           SET state = 'ENDED', ended_at = now(), end_reason = 'stale_call_timeout'
           WHERE state IN ('ACCEPTED', 'CONNECTED', 'RECONNECTING')
             AND started_at < now() - interval '6 hours'
             AND (initiator_user_id IN ($1, $2) OR peer_user_id IN ($1, $2))`,
          [params.initiatorUserId, params.peerUserId]
        );

        const busyRes = await client.query(
          `SELECT id, peer_user_id, initiator_user_id FROM public.call_sessions
           WHERE call_type = 'direct'
             AND state IN ('RINGING', 'ACCEPTED', 'CONNECTED', 'RECONNECTING')
             AND (initiator_user_id IN ($1, $2) OR peer_user_id IN ($1, $2))
           LIMIT 1`,
          [params.initiatorUserId, params.peerUserId]
        );
        if (busyRes.rows[0]) {
          const busyRow = busyRes.rows[0];
          const recipientBusy =
            String(busyRow.initiator_user_id) === params.peerUserId ||
            String(busyRow.peer_user_id) === params.peerUserId;
          throw new AppError(
            409,
            "CONFLICT",
            recipientBusy
              ? "Recipient is currently busy on another call."
              : "You already have an active call in progress."
          );
        }
      }

      const csRes = await client.query(
        `INSERT INTO public.call_sessions (
           conversation_id, call_type, media_kind, route, initiator_user_id, peer_user_id, state
         ) VALUES ($1,$2,$3,$4,$5,$6,'RINGING') RETURNING *`,
        [params.conversationId, params.callType, params.mediaKind, params.route, params.initiatorUserId, params.peerUserId]
      );
      const call = csRes.rows[0]!;
      await client.query(
        `INSERT INTO public.call_participants (call_id, user_id, role) VALUES ($1, $2, 'host')`,
        [call.id, params.initiatorUserId]
      );
      if (params.peerUserId && params.peerUserId !== params.initiatorUserId) {
        await client.query(
          `INSERT INTO public.call_participants (call_id, user_id, role) VALUES ($1, $2, 'participant') ON CONFLICT DO NOTHING`,
          [call.id, params.peerUserId]
        );
      }
      await client.query(
        `INSERT INTO public.call_events (call_id, actor_id, event_type) VALUES ($1, $2, 'CALL_INVITE')`,
        [call.id, params.initiatorUserId]
      );
      await client.query("COMMIT");
      return mapCall(call);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async transitionCallState(params: {
    callId: string;
    actorUserId: string;
    nextState: CallState;
    endReason?: string;
  }): Promise<CallSessionRecord> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const curRes = await client.query(
        `SELECT cs.*
         FROM public.call_sessions cs
         JOIN public.call_participants cp ON cp.call_id = cs.id AND cp.user_id = $2
         WHERE cs.id = $1 FOR UPDATE`,
        [params.callId, params.actorUserId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, "NOT_FOUND", "Call not found.");
      const fromState = cur.state as CallState;
      if (!canTransitionCallState(fromState, params.nextState)) {
        throw new AppError(409, "CONFLICT", `Invalid call transition: ${fromState} → ${params.nextState}`);
      }
      // Idempotent same-state transition (e.g. both peers reporting CONNECTED)
      if (fromState === params.nextState && !params.endReason) {
        await client.query("COMMIT");
        return mapCall(cur);
      }

      const isTerminal = TERMINAL_CALL_STATES.has(params.nextState);
      const connectedAt = params.nextState === "CONNECTED" && !cur.connected_at ? new Date().toISOString() : cur.connected_at;
      const endedAt = isTerminal ? new Date().toISOString() : cur.ended_at;
      const durationSec =
        isTerminal && connectedAt
          ? Math.max(0, Math.round((new Date(endedAt!).getTime() - new Date(String(connectedAt)).getTime()) / 1000))
          : cur.duration_sec;

      const updRes = await client.query(
        `UPDATE public.call_sessions
         SET state = $2, connected_at = $3, ended_at = $4, duration_sec = $5, end_reason = COALESCE($6, end_reason)
         WHERE id = $1 RETURNING *`,
        [params.callId, params.nextState, connectedAt, endedAt, durationSec, params.endReason ?? null]
      );
      await client.query(
        `INSERT INTO public.call_events (call_id, actor_id, event_type, metadata) VALUES ($1, $2, $3, $4::jsonb)`,
        [params.callId, params.actorUserId, params.nextState, JSON.stringify({ fromState, endReason: params.endReason ?? null })]
      );
      await client.query("COMMIT");
      return mapCall(updRes.rows[0]!);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async hideCallHistoryEntry(callId: string, userId: string): Promise<void> {
    await this.getPool().query(
      `UPDATE public.call_participants SET hidden_by_user = true WHERE call_id = $1 AND user_id = $2`,
      [callId, userId]
    );
  }

  async createGroupRoom(params: {
    conversationId: string;
    hostUserId: string;
    mediaKind: CallMediaKind;
    title: string;
    locked: boolean;
  }): Promise<GroupCallRoomRecord> {
    const call = await this.initiateCall({
      conversationId: params.conversationId,
      initiatorUserId: params.hostUserId,
      peerUserId: null,
      callType: "group",
      mediaKind: params.mediaKind,
      route: "sfu_livekit",
    });
    const res = await this.getPool().query(
      `INSERT INTO public.group_call_rooms (conversation_id, call_session_id, title, media_kind, host_user_id, locked, status, sfu_provider)
       VALUES ($1,$2,$3,$4,$5,$6,'active','livekit') RETURNING *`,
      [params.conversationId, call.id, params.title, params.mediaKind, params.hostUserId, params.locked]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      conversationId: String(r.conversation_id),
      callSessionId: String(r.call_session_id),
      title: String(r.title),
      mediaKind: r.media_kind as CallMediaKind,
      hostUserId: String(r.host_user_id),
      locked: Boolean(r.locked),
      participantCount: 1,
      status: "active",
      sfuProvider: "livekit",
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listActiveRoomsForConversation(conversationId: string, userId: string): Promise<GroupCallRoomRecord[]> {
    const mem = await this.getPool().query(
      `SELECT 1 FROM public.conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, userId]
    );
    if ((mem.rowCount ?? 0) === 0) throw new AppError(403, "FORBIDDEN", "Not a conversation member.");
    const res = await this.getPool().query(
      `SELECT r.*, (SELECT COUNT(*)::int FROM public.call_participants cp WHERE cp.call_id = r.call_session_id AND cp.left_at IS NULL) AS participant_count
       FROM public.group_call_rooms r
       WHERE r.conversation_id = $1 AND r.status = 'active'`,
      [conversationId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      callSessionId: String(r.call_session_id),
      title: String(r.title),
      mediaKind: r.media_kind as CallMediaKind,
      hostUserId: String(r.host_user_id),
      locked: Boolean(r.locked),
      participantCount: Number(r.participant_count ?? 1),
      status: "active",
      sfuProvider: "livekit",
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async endGroupRoom(roomId: string, actorUserId: string): Promise<void> {
    const res = await this.getPool().query(`SELECT host_user_id, call_session_id FROM public.group_call_rooms WHERE id = $1`, [roomId]);
    const room = res.rows[0];
    if (!room) throw new AppError(404, "NOT_FOUND", "Room not found.");
    if (String(room.host_user_id) !== actorUserId) {
      throw new AppError(403, "FORBIDDEN", "Only the room host can end the call for everyone.");
    }
    await this.getPool().query(`UPDATE public.group_call_rooms SET status = 'ended', ended_at = now() WHERE id = $1`, [roomId]);
    await this.transitionCallState({ callId: String(room.call_session_id), actorUserId, nextState: "ENDED", endReason: "host_ended" });
  }
}
