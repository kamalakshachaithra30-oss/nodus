import { Router } from "express";
import { z } from "zod";
import {
  ContactActionSchema,
  ContactRequestSchema,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
import {
  CACHE_TTL,
  CacheKeys,
  invalidateContactsForUsers,
  RedisCache,
} from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";

const DiscoverQuerySchema = z.object({
  q: z.string().trim().min(1).max(60),
  limit: z.coerce.number().int().min(1).max(30).default(20),
});

const ListQuerySchema = z.object({
  status: z.enum(["accepted", "pending"]).optional(),
});

const IdParams = z.object({ id: z.string().uuid() });

export function createContactsRouter(
  messagingStore: MessagingStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null,
  cache: RedisCache = new RedisCache(redis)
) {
  const router = Router();
  const discoverLimit = createRateLimiter({
    keyPrefix: "contacts_discover",
    max: 30,
    windowMs: 60_000,
    redis,
    keyBy: "user",
  });

  router.get(
    "/discover",
    authenticate,
    discoverLimit,
    validate({ query: DiscoverQuerySchema }),
    async (req, res, next) => {
      try {
        const q = String(req.query.q);
        const limit = Number(req.query.limit ?? 20);
        const users = await cache.getOrSet(
          CacheKeys.discoverUsers(req.auth!.userId, q, limit),
          CACHE_TTL.discoverUsers,
          () => messagingStore.discoverUsers(req.auth!.userId, q, limit)
        );
        sendSuccess(res, { users });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/",
    authenticate,
    validate({ query: ListQuerySchema }),
    async (req, res, next) => {
      try {
        const status = req.query.status as "accepted" | "pending" | undefined;
        const contacts = await cache.getOrSet(
          CacheKeys.contacts(req.auth!.userId, status),
          CACHE_TTL.contacts,
          () => messagingStore.listContacts(req.auth!.userId, status)
        );
        const hub = getRealtime();
        const enriched = contacts.map((c) => ({
          ...c,
          peer: {
            ...c.peer,
            isOnline: hub?.presence.isOnline(c.peer.id) ?? false,
          },
        }));
        sendSuccess(res, { contacts: enriched });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/requests",
    authenticate,
    validate({ body: ContactRequestSchema }),
    async (req, res, next) => {
      try {
        const contact = await messagingStore.sendContactRequest(
          req.auth!.userId,
          req.body.targetUserId,
          req.body.nickname
        );
        await Promise.all([
          invalidateContactsForUsers(cache, [req.auth!.userId, req.body.targetUserId]),
          cache.del(CacheKeys.notifications(req.body.targetUserId)),
        ]);
        getRealtime()?.emitToUsers([req.body.targetUserId], "notification:new", {
          type: "contact_request",
          title: "New contact request",
        });
        sendSuccess(res, { contact }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    "/requests/:id",
    authenticate,
    validate({ params: IdParams, body: ContactActionSchema }),
    async (req, res, next) => {
      try {
        const contact = await messagingStore.respondContactRequest(
          req.auth!.userId,
          String(req.params.id),
          req.body.action
        );
        await invalidateContactsForUsers(cache, [req.auth!.userId, contact.peer.id]);
        sendSuccess(res, { contact });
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
        const removed = await messagingStore.removeContact(
          req.auth!.userId,
          String(req.params.id)
        );
        if (!removed) throw new AppError(404, "NOT_FOUND", "Contact not found.");
        await invalidateContactsForUsers(cache, [req.auth!.userId]);
        sendSuccess(res, { removed: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
