import { Router } from "express";
import { UpdateSettingsSchema } from "@nodus/shared-types";
import { CACHE_TTL, CacheKeys, RedisCache } from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { NodusStore } from "../../repositories/store.js";

export function createSettingsRouter(
  store: NodusStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  cache: RedisCache = new RedisCache(null)
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const settings = await cache.getOrSet(
        CacheKeys.settings(req.auth!.userId),
        CACHE_TTL.settings,
        () => store.getSettings(req.auth!.userId)
      );
      sendSuccess(res, { settings });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/",
    authenticate,
    validate({ body: UpdateSettingsSchema }),
    async (req, res, next) => {
      try {
        const settings = await store.updateSettings(req.auth!.userId, req.body);
        await cache.del(
          CacheKeys.settings(req.auth!.userId),
          CacheKeys.profileMe(req.auth!.userId)
        );
        sendSuccess(res, { settings });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
