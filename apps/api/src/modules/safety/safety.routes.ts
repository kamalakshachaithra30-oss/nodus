import { Router } from "express";
import { z } from "zod";
import { BlockUserSchema, CreateReportSchema } from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
import { CACHE_TTL, CacheKeys, invalidateContactsForUsers, RedisCache } from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";

const BlockedParams = z.object({ blockedId: z.string().uuid() });

export function createBlocksRouter(
  messagingStore: MessagingStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  cache: RedisCache = new RedisCache(null)
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const blocks = await cache.getOrSet(
        CacheKeys.blocks(req.auth!.userId),
        CACHE_TTL.blocks,
        () => messagingStore.listBlocks(req.auth!.userId)
      );
      sendSuccess(res, { blocks });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/",
    authenticate,
    validate({ body: BlockUserSchema }),
    async (req, res, next) => {
      try {
        const block = await messagingStore.blockUser(
          req.auth!.userId,
          req.body.blockedId,
          req.body.reason
        );
        await Promise.all([
          cache.del(CacheKeys.blocks(req.auth!.userId)),
          invalidateContactsForUsers(cache, [req.auth!.userId, req.body.blockedId]),
          cache.delByPrefix(CacheKeys.conversationsListPrefix(req.auth!.userId)),
          cache.delByPrefix(CacheKeys.conversationsListPrefix(req.body.blockedId)),
        ]);
        sendSuccess(res, { block }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:blockedId",
    authenticate,
    validate({ params: BlockedParams }),
    async (req, res, next) => {
      try {
        const blockedId = String(req.params.blockedId);
        const removed = await messagingStore.unblockUser(
          req.auth!.userId,
          blockedId
        );
        if (!removed) throw new AppError(404, "NOT_FOUND", "Block entry not found.");
        await Promise.all([
          cache.del(CacheKeys.blocks(req.auth!.userId)),
          invalidateContactsForUsers(cache, [req.auth!.userId, blockedId]),
          cache.delByPrefix(CacheKeys.conversationsListPrefix(req.auth!.userId)),
          cache.delByPrefix(CacheKeys.conversationsListPrefix(blockedId)),
        ]);
        sendSuccess(res, { unblocked: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export function createReportsRouter(
  messagingStore: MessagingStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();
  const reportLimit = createRateLimiter({
    keyPrefix: "reports",
    max: 10,
    windowMs: 60 * 60 * 1000,
    redis,
    keyBy: "user",
  });

  router.post(
    "/",
    authenticate,
    reportLimit,
    validate({ body: CreateReportSchema }),
    async (req, res, next) => {
      try {
        const report = await messagingStore.createReport(req.auth!.userId, req.body);
        sendSuccess(res, { report }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
