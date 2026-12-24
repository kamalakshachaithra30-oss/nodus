import { Router } from "express";
import { z } from "zod";
import { BootstrapAuthSchema } from "@nodus/shared-types";
import type { Redis } from "ioredis";
import { AppError } from "../../lib/errors.js";
import { CacheKeys, invalidateProfileCache, RedisCache } from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import { truncateIpPrefix } from "../../repositories/pg-store.js";
import type { NodusStore } from "../../repositories/store.js";

const SessionIdParams = z.object({
  sessionId: z.string().uuid(),
});

export function createAuthRouter(
  store: NodusStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  cache: RedisCache = new RedisCache(redis)
) {
  const router = Router();
  const bootstrapLimit = createRateLimiter({
    keyPrefix: "auth_bootstrap",
    max: 20,
    windowMs: 60_000,
    redis,
    keyBy: "ip",
  });

  router.post(
    "/bootstrap",
    bootstrapLimit,
    authenticate,
    validate({ body: BootstrapAuthSchema }),
    async (req, res, next) => {
      try {
        const result = await store.bootstrapAccount({
          userId: req.auth!.userId,
          email: req.auth!.email,
          authSessionId: req.auth!.sessionId,
          ipPrefix: truncateIpPrefix(req.ip),
          userAgent: req.header("user-agent") ?? null,
          input: req.body,
        });
        await Promise.all([
          invalidateProfileCache(cache, req.auth!.userId, [
            result.profile?.username,
            req.body.username,
          ]),
          cache.del(CacheKeys.devices(req.auth!.userId)),
        ]);
        sendSuccess(res, result, 200);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/sessions", authenticate, async (req, res, next) => {
    try {
      const sessions = await store.listSessions(
        req.auth!.userId,
        req.auth!.sessionId
      );
      sendSuccess(res, { sessions });
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    "/sessions/:sessionId",
    authenticate,
    validate({ params: SessionIdParams }),
    async (req, res, next) => {
      try {
        const revoked = await store.revokeSession(
          req.auth!.userId,
          String(req.params.sessionId),
          truncateIpPrefix(req.ip)
        );
        if (!revoked) {
          throw new AppError(404, "NOT_FOUND", "Session not found or already revoked.");
        }
        await cache.del(CacheKeys.devices(req.auth!.userId));
        sendSuccess(res, { revoked: true, sessionId: req.params.sessionId });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/logout", authenticate, async (req, res, next) => {
    try {
      await store.revokeCurrentSession(
        req.auth!.userId,
        req.auth!.sessionId,
        req.auth!.deviceId
      );
      await cache.del(CacheKeys.devices(req.auth!.userId));
      sendSuccess(res, { signedOut: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
