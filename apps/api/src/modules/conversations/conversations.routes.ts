import { Router } from "express";
import { z } from "zod";
import {
  CreateDirectConversationSchema,
  ListMessagesQuerySchema,
  MarkReadSchema,
  SendMessageSchema,
  SOCKET_EVENTS,
  UpdateConversationPrefsSchema,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
import {
  CACHE_TTL,
  CacheKeys,
  invalidateConversationForUsers,
  RedisCache,
} from "../../lib/cache.js";
import type { PushNotifier } from "../../lib/push-notifications.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";

const IdParams = z.object({ id: z.string().uuid() });
const ListFilterQuery = z.object({
  filter: z.enum(["all", "unread", "archived"]).default("all"),
});

export function createConversationsRouter(
  messagingStore: MessagingStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null,
  cache: RedisCache = new RedisCache(redis),
  pushNotifier?: PushNotifier
) {
  const router = Router();
  const sendLimit = createRateLimiter({
    keyPrefix: "msg_send_rest",
    max: 60,
    windowMs: 60_000,
    redis,
    keyBy: "user",
  });

  router.get(
    "/",
    authenticate,
    validate({ query: ListFilterQuery }),
    async (req, res, next) => {
      try {
        const filter = (req.query.filter as "all" | "unread" | "archived") ?? "all";
        const conversations = await cache.getOrSet(
          CacheKeys.conversationsList(req.auth!.userId, filter),
          CACHE_TTL.conversationsList,
          () => messagingStore.listConversations(req.auth!.userId, filter)
        );
        const hub = getRealtime();
        const enriched = conversations.map((c) =>
          c.peer
            ? {
                ...c,
                peer: {
                  ...c.peer,
                  isOnline:
                    !c.peer.isBlockedByMe &&
                    !c.peer.hasBlockedMe &&
                    (hub?.presence.isOnline(c.peer.id) ?? false),
                },
              }
            : c
        );
        sendSuccess(res, { conversations: enriched });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/direct",
    authenticate,
    validate({ body: CreateDirectConversationSchema }),
    async (req, res, next) => {
      try {
        const conversation = await messagingStore.getOrCreateDirectConversation(
          req.auth!.userId,
          req.body.peerUserId
        );
        await invalidateConversationForUsers(cache, conversation.id, [
          req.auth!.userId,
          req.body.peerUserId,
        ]);
        const hub = getRealtime();
        if (conversation.peer) {
          conversation.peer.isOnline = hub?.presence.isOnline(conversation.peer.id) ?? false;
        }
        sendSuccess(res, { conversation }, 200);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const conversationId = String(req.params.id);
        const conversation = await cache.getOrSet(
          CacheKeys.conversationDetail(req.auth!.userId, conversationId),
          CACHE_TTL.conversationDetail,
          () => messagingStore.getConversationForUser(conversationId, req.auth!.userId)
        );
        if (!conversation) {
          throw new AppError(404, "NOT_FOUND", "Conversation not found.");
        }
        const hub = getRealtime();
        const enriched = conversation.peer
          ? {
              ...conversation,
              peer: {
                ...conversation.peer,
                isOnline:
                  !conversation.peer.isBlockedByMe &&
                  !conversation.peer.hasBlockedMe &&
                  (hub?.presence.isOnline(conversation.peer.id) ?? false),
              },
            }
          : conversation;
        sendSuccess(res, { conversation: enriched });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    "/:id/preferences",
    authenticate,
    validate({ params: IdParams, body: UpdateConversationPrefsSchema }),
    async (req, res, next) => {
      try {
        const conversation = await messagingStore.updateConversationPrefs(
          String(req.params.id),
          req.auth!.userId,
          req.body
        );
        await invalidateConversationForUsers(cache, String(req.params.id), [req.auth!.userId]);
        getRealtime()?.emitToUsers([req.auth!.userId], SOCKET_EVENTS.CONVERSATION_UPDATED, {
          conversationId: String(req.params.id),
        });
        sendSuccess(res, { conversation });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/read",
    authenticate,
    validate({ params: IdParams, body: MarkReadSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.markConversationRead(
          String(req.params.id),
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body.lastReadMessageId
        );
        await invalidateConversationForUsers(
          cache,
          String(req.params.id),
          [req.auth!.userId, ...result.notifyUserIds],
          { includeMessages: result.updatedMessageIds.length > 0 }
        );
        // Always sync cleared unread state to reader's own devices even if read receipts are disabled
        getRealtime()?.emitToUsers([req.auth!.userId], SOCKET_EVENTS.CONVERSATION_UPDATED, {
          conversationId: String(req.params.id),
        });
        if (!result.suppressedByPrivacy && result.updatedMessageIds.length > 0) {
          getRealtime()?.emitToUsers(result.notifyUserIds, SOCKET_EVENTS.RECEIPT_UPDATE, {
            conversationId: String(req.params.id),
            messageIds: result.updatedMessageIds,
            userId: req.auth!.userId,
            state: "read",
            transport: "cloud",
          });
        }
        sendSuccess(res, {
          updatedCount: result.updatedMessageIds.length,
          suppressedByPrivacy: result.suppressedByPrivacy,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/unread",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const conversation = await messagingStore.updateConversationPrefs(
          String(req.params.id),
          req.auth!.userId,
          { isMarkedUnread: true }
        );
        await invalidateConversationForUsers(cache, String(req.params.id), [req.auth!.userId]);
        getRealtime()?.emitToUsers([req.auth!.userId], SOCKET_EVENTS.CONVERSATION_UPDATED, {
          conversationId: String(req.params.id),
        });
        sendSuccess(res, { conversation });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/clear",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        await messagingStore.clearConversationHistory(String(req.params.id), req.auth!.userId);
        await invalidateConversationForUsers(cache, String(req.params.id), [req.auth!.userId], {
          includeMessages: true,
          includePinned: true,
          includeSearch: true,
        });
        sendSuccess(res, { cleared: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        await messagingStore.hideConversationForUser(String(req.params.id), req.auth!.userId);
        await invalidateConversationForUsers(cache, String(req.params.id), [req.auth!.userId]);
        sendSuccess(res, { deleted: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id/messages",
    authenticate,
    validate({ params: IdParams, query: ListMessagesQuerySchema }),
    async (req, res, next) => {
      try {
        const conversationId = String(req.params.id);
        const before = req.query.before as string | undefined;
        const limit = Number(req.query.limit ?? 40);
        const result = await cache.getOrSet(
          CacheKeys.conversationMessages(req.auth!.userId, conversationId, before, limit),
          CACHE_TTL.conversationMessages,
          () => messagingStore.listMessages(conversationId, req.auth!.userId, before, limit)
        );
        sendSuccess(res, { messages: result.messages }, 200, {
          cursor: result.nextCursor,
          hasMore: result.hasMore,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/:id/pinned",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const conversationId = String(req.params.id);
        const messages = await cache.getOrSet(
          CacheKeys.conversationPinned(req.auth!.userId, conversationId),
          CACHE_TTL.conversationPinned,
          () => messagingStore.listPinnedMessages(conversationId, req.auth!.userId)
        );
        sendSuccess(res, { messages });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/messages",
    authenticate,
    sendLimit,
    validate({ params: IdParams, body: SendMessageSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.sendMessage(
          String(req.params.id),
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body
        );
        if (!result.duplicate) {
          await invalidateConversationForUsers(
            cache,
            String(req.params.id),
            result.memberUserIds,
            { includeMessages: true, includeSearch: true }
          );
          getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
            message: result.message,
          });
          getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.CONVERSATION_UPDATED, {
            conversationId: String(req.params.id),
            lastMessage: result.message,
          });
          const pushRecipients = result.memberUserIds.filter((uid) => uid !== req.auth!.userId);
          if (pushNotifier && pushRecipients.length > 0) {
            const convId = String(req.params.id);
            void Promise.all([
              pushNotifier.getSenderDisplayName(req.auth!.userId),
              pushNotifier.getConversationPushMeta(convId),
            ]).then(([senderName, meta]) => {
              const title = meta.isGroup ? (meta.title || "Group message") : senderName;
              const rawBody = result.message.body?.trim() || "New message";
              const body = meta.isGroup ? `${senderName}: ${rawBody}` : rawBody;
              return pushNotifier.notifyUsers(pushRecipients, {
                title,
                body,
                channelId: meta.isGroup ? "nodus_groups" : "nodus_messages",
                conversationId: convId,
                isGroup: meta.isGroup,
                tag: `msg:${result.message.id}`,
                threadId: convId,
                data: {
                  type: "message",
                  messageId: result.message.id,
                  clientMsgId: result.message.clientMsgId,
                  conversationId: convId,
                  isGroup: meta.isGroup ? "1" : "0",
                  senderName,
                  title,
                },
              });
            });
          }
        }
        sendSuccess(
          res,
          { message: result.message, duplicate: result.duplicate },
          result.duplicate ? 200 : 201
        );
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
