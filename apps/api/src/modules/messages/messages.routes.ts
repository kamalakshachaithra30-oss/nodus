import { Router } from "express";
import { z } from "zod";
import {
  BookmarkMessageSchema,
  DeleteMessageQuerySchema,
  EditMessageSchema,
  ForwardMessageSchema,
  MessageSearchQuerySchema,
  SOCKET_EVENTS,
  SyncDeltaQuerySchema,
  SyncMessagesBatchSchema,
  ToggleReactionSchema,
} from "@nodus/shared-types";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";

const IdParams = z.object({ id: z.string().uuid() });

export function createMessagesRouter(
  messagingStore: MessagingStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null
) {
  const router = Router();

  router.get(
    "/search",
    authenticate,
    validate({ query: MessageSearchQuerySchema }),
    async (req, res, next) => {
      try {
        const messages = await messagingStore.searchMessages(
          req.auth!.userId,
          String(req.query.q),
          req.query.conversationId as string | undefined,
          Number(req.query.limit ?? 25)
        );
        sendSuccess(res, { messages });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/bookmarks", authenticate, async (req, res, next) => {
    try {
      const messages = await messagingStore.listBookmarks(req.auth!.userId);
      sendSuccess(res, { messages });
    } catch (err) {
      next(err);
    }
  });

  // Phase 3: Offline outbox batch upload (idempotent per clientMsgId)
  router.post(
    "/sync",
    authenticate,
    validate({ body: SyncMessagesBatchSchema }),
    async (req, res, next) => {
      try {
        const { results, notifyQueue } = await messagingStore.syncBatchMessages(
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body.messages
        );
        const hub = getRealtime();
        for (const item of notifyQueue) {
          hub?.emitToUsers(item.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
            message: item.message,
          });
          hub?.emitToUsers(item.memberUserIds, SOCKET_EVENTS.CONVERSATION_UPDATED, {
            conversationId: item.message.conversationId,
            lastMessage: item.message,
          });
        }
        sendSuccess(res, {
          results,
          serverTime: new Date().toISOString(),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Phase 3: Incremental delta pull for offline recovery & multi-device sync
  router.get(
    "/sync",
    authenticate,
    validate({ query: SyncDeltaQuerySchema }),
    async (req, res, next) => {
      try {
        const delta = await messagingStore.pullSyncDelta(req.auth!.userId, {
          since: req.query.since as string | undefined,
          sinceSeq: Number(req.query.sinceSeq ?? 0),
          conversationId: req.query.conversationId as string | undefined,
          limit: Number(req.query.limit ?? 100),
        });
        sendSuccess(res, delta, 200, { hasMore: delta.hasMore });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    "/:id",
    authenticate,
    validate({ params: IdParams, body: EditMessageSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.editMessage(
          String(req.params.id),
          req.auth!.userId,
          req.body.body
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_UPDATED, {
          message: result.message,
        });
        sendSuccess(res, { message: result.message });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id",
    authenticate,
    validate({ params: IdParams, query: DeleteMessageQuerySchema }),
    async (req, res, next) => {
      try {
        const scope = (req.query.scope as "me" | "everyone") ?? "me";
        const result = await messagingStore.deleteMessage(
          String(req.params.id),
          req.auth!.userId,
          scope
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_DELETED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          scope: result.scope,
        });
        sendSuccess(res, { deleted: true, scope: result.scope });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/forward",
    authenticate,
    validate({ params: IdParams, body: ForwardMessageSchema }),
    async (req, res, next) => {
      try {
        const results = await messagingStore.forwardMessage(
          String(req.params.id),
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body.targetConversationIds
        );
        const hub = getRealtime();
        for (const r of results) {
          if (!r.duplicate) {
            hub?.emitToUsers(r.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
              message: r.message,
            });
          }
        }
        sendSuccess(res, { messages: results.map((r) => r.message) }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/reactions",
    authenticate,
    validate({ params: IdParams, body: ToggleReactionSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.toggleReaction(
          String(req.params.id),
          req.auth!.userId,
          req.body.emoji
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_REACTION, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          reactions: result.reactions,
        });
        sendSuccess(res, { reactions: result.reactions });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/pin",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.setPinState(
          String(req.params.id),
          req.auth!.userId,
          true
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_PINNED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          isPinned: true,
        });
        sendSuccess(res, { isPinned: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id/pin",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.setPinState(
          String(req.params.id),
          req.auth!.userId,
          false
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_PINNED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          isPinned: false,
        });
        sendSuccess(res, { isPinned: false });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/bookmark",
    authenticate,
    validate({ params: IdParams, body: BookmarkMessageSchema }),
    async (req, res, next) => {
      try {
        const bookmarked = await messagingStore.setBookmark(
          req.auth!.userId,
          String(req.params.id),
          true,
          req.body.note,
          req.body.tags
        );
        sendSuccess(res, { bookmarked });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id/bookmark",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const bookmarked = await messagingStore.setBookmark(
          req.auth!.userId,
          String(req.params.id),
          false
        );
        sendSuccess(res, { bookmarked });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
