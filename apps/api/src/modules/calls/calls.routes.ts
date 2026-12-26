import { Router } from "express";
import { z } from "zod";
import {
  CALL_SOCKET_EVENTS,
  CallActionSchema,
  CreateGroupCallRoomSchema,
  InitiateCallSchema,
  UpdateCallPrivacySchema,
  type SfuStatusResponse,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
import type { PushNotifier } from "../../lib/push-notifications.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";
import type { CallsStore } from "../../repositories/calls-store.js";

const IdParams = z.object({ id: z.string().uuid() });
const HistoryQuery = z.object({
  conversationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function createCallsRouter(
  callsStore: CallsStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null,
  pushNotifier?: PushNotifier,
  redis: Redis | null = null
) {
  const router = Router();
  const ringTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const missedPushSent = new Set<string>();
  const claimMissedPush = (callId: string): boolean => {
    if (missedPushSent.has(callId)) return false;
    missedPushSent.add(callId);
    if (missedPushSent.size > 500) {
      const first = missedPushSent.values().next().value;
      if (first) missedPushSent.delete(first);
    }
    return true;
  };
  const callInitLimit = createRateLimiter({
    keyPrefix: "call_init",
    max: 12,
    windowMs: 60_000,
    redis,
    keyBy: "user",
  });

  const clearRingTimer = (callId: string) => {
    const t = ringTimers.get(callId);
    if (t) {
      clearTimeout(t);
      ringTimers.delete(callId);
    }
  };

  router.get("/sfu-status", authenticate, (_req, res) => {
    const livekitUrl = process.env.LIVEKIT_URL ?? null;
    const configured = Boolean(
      livekitUrl && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET
    );
    const status: SfuStatusResponse = {
      provider: "livekit",
      configured,
      url: configured ? livekitUrl : null,
      e2eeNote:
        "1:1 WebRTC calls use DTLS-SRTP transport encryption. Group SFU calls require SFrame (RFC 9605) client verification before claiming E2EE.",
      note: configured
        ? "LiveKit SFU configured for scalable group voice/video rooms."
        : "Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET to activate scalable group SFU rooms. 1:1 WebRTC calling works directly over STUN/TURN or local LAN.",
    };
    sendSuccess(res, status);
  });

  router.get("/privacy", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { privacy: await callsStore.getPrivacySettings(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/privacy",
    authenticate,
    validate({ body: UpdateCallPrivacySchema }),
    async (req, res, next) => {
      try {
        const privacy = await callsStore.updatePrivacySettings(req.auth!.userId, req.body);
        sendSuccess(res, { privacy });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/history",
    authenticate,
    validate({ query: HistoryQuery }),
    async (req, res, next) => {
      try {
        const calls = await callsStore.listCallHistory(
          req.auth!.userId,
          req.query.conversationId ? String(req.query.conversationId) : undefined,
          req.query.limit ? Number(req.query.limit) : 50
        );
        sendSuccess(res, { calls });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/history/:id",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        await callsStore.hideCallHistoryEntry(String(req.params.id), req.auth!.userId);
        sendSuccess(res, { removed: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/",
    authenticate,
    callInitLimit,
    validate({ body: InitiateCallSchema }),
    async (req, res, next) => {
      try {
        const call = await callsStore.initiateCall({
          conversationId: req.body.conversationId,
          initiatorUserId: req.auth!.userId,
          peerUserId: req.body.recipientUserId ?? null,
          callType: req.body.callType,
          mediaKind: req.body.mediaKind,
          route: req.body.route,
        });
        if (call.peerUserId) {
          // Resolve peerDisplayName from the RECIPIENT's perspective so callee sees
          // the caller's real name rather than undefined or their own name.
          const recipientCall =
            (await callsStore.getCall(call.id, call.peerUserId).catch(() => null)) ?? call;
          getRealtime()?.emitToUsers([call.peerUserId], CALL_SOCKET_EVENTS.INVITE, {
            call: recipientCall,
            fromUserId: req.auth!.userId,
          });
          if (pushNotifier) {
            const callerName =
              recipientCall.peerDisplayName?.trim() ||
              (recipientCall.peerUsername?.trim() ? `@${recipientCall.peerUsername.trim()}` : "") ||
              "Nodus Contact";
            const kindLabel =
              call.mediaKind === "video" ? "Incoming video call" : "Incoming voice call";
            void pushNotifier.notifyUsers([call.peerUserId], {
              title: callerName,
              body: kindLabel,
              channelId: "nodus_calls",
              tag: `call:${call.id}`,
              threadId: call.conversationId,
              data: {
                type: "call_invite",
                callId: call.id,
                conversationId: call.conversationId,
                mediaKind: call.mediaKind,
                callerName,
              },
            });
          }

          // Server-side 45s ring timeout: auto-transition unanswered calls to MISSED
          const timer = setTimeout(() => {
            ringTimers.delete(call.id);
            void callsStore
              .transitionCallState({
                callId: call.id,
                actorUserId: call.initiatorUserId,
                nextState: "MISSED",
                endReason: "ring_timeout",
              })
              .then(async (missedCall) => {
                const notify = [missedCall.initiatorUserId, missedCall.peerUserId].filter(
                  (x): x is string => Boolean(x)
                );
                for (const uid of notify) {
                  const personalized =
                    (await callsStore.getCall(missedCall.id, uid).catch(() => null)) ?? missedCall;
                  getRealtime()?.emitToUsers([uid], CALL_SOCKET_EVENTS.TIMEOUT, {
                    call: personalized,
                    byUserId: call.initiatorUserId,
                  });
                }
                if (pushNotifier && missedCall.peerUserId && claimMissedPush(missedCall.id)) {
                  const callerName =
                    recipientCall.peerDisplayName?.trim() ||
                    (recipientCall.peerUsername?.trim() ? `@${recipientCall.peerUsername.trim()}` : "") ||
                    "Nodus Contact";
                  void pushNotifier.notifyUsers([missedCall.peerUserId], {
                    title:
                      missedCall.mediaKind === "video"
                        ? "Missed video call"
                        : "Missed voice call",
                    body: `From ${callerName}`,
                    channelId: "nodus_calls",
                    tag: `call_missed:${missedCall.id}`,
                    threadId: missedCall.conversationId,
                    data: {
                      type: "call_missed",
                      callId: missedCall.id,
                      conversationId: missedCall.conversationId,
                      mediaKind: missedCall.mediaKind,
                      callerName,
                    },
                  });
                }
              })
              .catch(() => {
                // Already accepted, declined, or ended before timeout fired
              });
          }, 45_000);
          timer.unref?.();
          ringTimers.set(call.id, timer);
        }
        sendSuccess(res, { call }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const call = await callsStore.getCall(String(req.params.id), req.auth!.userId);
      if (!call) throw new AppError(404, "NOT_FOUND", "Call not found.");
      sendSuccess(res, { call });
    } catch (err) {
      next(err);
    }
  });

  const makeTransitionRoute = (
    path: string,
    nextState: "ACCEPTED" | "DECLINED" | "ENDED" | "CONNECTED" | "MISSED",
    event: string
  ) => {
    router.post(
      path,
      authenticate,
      validate({ params: IdParams, body: CallActionSchema.optional() }),
      async (req, res, next) => {
        try {
          const call = await callsStore.transitionCallState({
            callId: String(req.params.id),
            actorUserId: req.auth!.userId,
            nextState,
            endReason: req.body?.reason,
          });
          clearRingTimer(call.id);
          // Notify BOTH participants (including the actor's other devices) so multi-device
          // sessions stop ringing immediately when answered/declined/ended on another phone.
          const notify = [call.initiatorUserId, call.peerUserId].filter(
            (x): x is string => Boolean(x)
          );
          getRealtime()?.emitToUsers(notify, event, { call, byUserId: req.auth!.userId });
          // Dismiss any ringing call notification on all devices when answered, declined,
          // missed, or ended before connection.
          if (
            pushNotifier &&
            (nextState === "ACCEPTED" ||
              nextState === "DECLINED" ||
              nextState === "ENDED" ||
              nextState === "MISSED")
          ) {
            const isMissedPush =
              nextState === "MISSED" ||
              (nextState === "ENDED" && !call.connectedAt && req.auth!.userId === call.initiatorUserId);
            const otherParticipants = notify.filter((uid) => uid !== req.auth!.userId);
            if (
              isMissedPush &&
              call.peerUserId &&
              call.peerUserId !== req.auth!.userId &&
              claimMissedPush(call.id)
            ) {
              const peerCall =
                (await callsStore.getCall(call.id, call.peerUserId).catch(() => null)) ?? call;
              const callerName =
                peerCall.peerDisplayName?.trim() ||
                (peerCall.peerUsername?.trim() ? `@${peerCall.peerUsername.trim()}` : "") ||
                "Nodus Contact";
              void pushNotifier.notifyUsers([call.peerUserId], {
                title: call.mediaKind === "video" ? "Missed video call" : "Missed voice call",
                body: `From ${callerName}`,
                channelId: "nodus_calls",
                tag: `call_missed:${call.id}`,
                threadId: call.conversationId,
                data: {
                  type: "call_missed",
                  callId: call.id,
                  conversationId: call.conversationId,
                  mediaKind: call.mediaKind,
                  callerName,
                },
              });
            }
            const cancelTargets = nextState === "ACCEPTED" ? notify : otherParticipants;
            if (cancelTargets.length > 0) {
              void pushNotifier.notifyUsers(cancelTargets, {
                title: "Call ended",
                body: "",
                channelId: "nodus_calls",
                tag: `call_cancel:${call.id}`,
                threadId: call.conversationId,
                data: {
                  type: "call_cancelled",
                  callId: call.id,
                  conversationId: call.conversationId,
                  reason: nextState.toLowerCase(),
                },
              });
            }
          }
          sendSuccess(res, { call });
        } catch (err) {
          next(err);
        }
      }
    );
  };

  makeTransitionRoute("/:id/accept", "ACCEPTED", CALL_SOCKET_EVENTS.ACCEPTED);
  makeTransitionRoute("/:id/connected", "CONNECTED", CALL_SOCKET_EVENTS.STATE_UPDATED);
  makeTransitionRoute("/:id/decline", "DECLINED", CALL_SOCKET_EVENTS.REJECTED);
  makeTransitionRoute("/:id/missed", "MISSED", CALL_SOCKET_EVENTS.TIMEOUT);
  makeTransitionRoute("/:id/end", "ENDED", CALL_SOCKET_EVENTS.ENDED);

  router.post(
    "/rooms",
    authenticate,
    validate({ body: CreateGroupCallRoomSchema }),
    async (req, res, next) => {
      try {
        const room = await callsStore.createGroupRoom({
          conversationId: req.body.conversationId,
          hostUserId: req.auth!.userId,
          mediaKind: req.body.mediaKind,
          title: req.body.title ?? "Group Call",
          locked: req.body.locked,
        });
        sendSuccess(res, { room }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/rooms/:id",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const rooms = await callsStore.listActiveRoomsForConversation(
          String(req.params.id),
          req.auth!.userId
        );
        sendSuccess(res, { rooms });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/rooms/:id/end",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        await callsStore.endGroupRoom(String(req.params.id), req.auth!.userId);
        sendSuccess(res, { ended: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
