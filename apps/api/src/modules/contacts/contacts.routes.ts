import { Router } from "express";
import { z } from "zod";
import {
  ContactActionSchema,
  ContactRequestSchema,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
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
  getRealtime: () => RealtimeHub | null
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
        const users = await messagingStore.discoverUsers(
          req.auth!.userId,
          String(req.query.q),
          Number(req.query.limit ?? 20)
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
        const contacts = await messagingStore.listContacts(req.auth!.userId, status);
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
        sendSuccess(res, { removed: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
