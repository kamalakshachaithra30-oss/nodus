import { Router } from "express";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  RequestAvatarUploadSchema,
  UpdateProfileSchema,
  UsernameSchema,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { CACHE_TTL, CacheKeys, invalidateProfileCache, RedisCache } from "../../lib/cache.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { NodusStore } from "../../repositories/store.js";

const CheckUsernameQuery = z.object({
  username: z.string().trim().min(1).max(40),
});

export function createProfilesRouter(
  env: AppEnv,
  store: NodusStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  cache: RedisCache = new RedisCache(redis)
) {
  const router = Router();
  const checkUsernameLimit = createRateLimiter({
    keyPrefix: "check_username",
    max: 30,
    windowMs: 60_000,
    redis,
    keyBy: "ip",
  });

  router.get(
    "/check-username",
    checkUsernameLimit,
    validate({ query: CheckUsernameQuery }),
    async (req, res, next) => {
      try {
        const raw = String(req.query.username ?? "");
        const parsed = UsernameSchema.safeParse(raw);
        if (!parsed.success) {
          sendSuccess(res, {
            username: raw.toLowerCase(),
            valid: false,
            available: false,
            reason: parsed.error.issues[0]?.message ?? "Invalid username.",
          });
          return;
        }
        const available = await cache.getOrSet(
          CacheKeys.usernameCheck(parsed.data, req.auth?.userId),
          CACHE_TTL.usernameCheck,
          () => store.isUsernameAvailable(parsed.data, req.auth?.userId)
        );
        sendSuccess(res, {
          username: parsed.data,
          valid: true,
          available,
          reason: available ? null : "That username is already taken.",
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/me", authenticate, async (req, res, next) => {
    try {
      const payload = await cache.getOrSet(
        CacheKeys.profileMe(req.auth!.userId),
        CACHE_TTL.profileMe,
        async () => {
          const profile = await store.getProfileById(req.auth!.userId);
          if (!profile) return null;
          const settings = await store.getSettings(req.auth!.userId);
          return { profile, settings };
        }
      );
      if (!payload) {
        throw new AppError(404, "NOT_FOUND", "Profile not found. Call /auth/bootstrap first.");
      }
      sendSuccess(res, {
        profile: { ...payload.profile, email: req.auth!.email },
        settings: payload.settings,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/me",
    authenticate,
    validate({ body: UpdateProfileSchema }),
    async (req, res, next) => {
      try {
        const previous = await store.getProfileById(req.auth!.userId);
        if (req.body.username) {
          const available = await store.isUsernameAvailable(
            req.body.username,
            req.auth!.userId
          );
          if (!available) {
            throw new AppError(409, "CONFLICT", "That username is already taken.");
          }
        }
        const profile = await store.updateProfile(req.auth!.userId, req.body);
        await invalidateProfileCache(cache, req.auth!.userId, [
          previous?.username,
          profile.username,
          req.body.username,
        ]);
        sendSuccess(res, { profile: { ...profile, email: req.auth!.email } });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/me/avatar/upload-url",
    authenticate,
    validate({ body: RequestAvatarUploadSchema }),
    async (req, res, next) => {
      try {
        if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
          throw new AppError(
            503,
            "SERVICE_UNAVAILABLE",
            "Avatar storage is not configured on this server yet."
          );
        }

        const ext =
          req.body.mimeType === "image/png"
            ? "png"
            : req.body.mimeType === "image/webp"
              ? "webp"
              : "jpg";
        const path = `${req.auth!.userId}/avatar-${Date.now()}.${ext}`;
        const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
          auth: { persistSession: false },
        });
        const { data, error } = await admin.storage
          .from(env.STORAGE_AVATAR_BUCKET)
          .createSignedUploadUrl(path, { upsert: false });

        if (error || !data) {
          throw new AppError(500, "INTERNAL_ERROR", "Failed to create upload URL.");
        }

        const { data: pub } = admin.storage
          .from(env.STORAGE_AVATAR_BUCKET)
          .getPublicUrl(data.path);

        sendSuccess(res, {
          bucket: env.STORAGE_AVATAR_BUCKET,
          path: data.path,
          signedUrl: data.signedUrl,
          token: data.token,
          publicUrl: pub?.publicUrl ?? null,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete("/me/avatar", authenticate, async (req, res, next) => {
    try {
      const previous = await store.getProfileById(req.auth!.userId);
      const profile = await store.updateProfile(req.auth!.userId, { avatarUrl: null });
      await invalidateProfileCache(cache, req.auth!.userId, [
        previous?.username,
        profile.username,
      ]);

      // Best-effort cleanup of old avatar object scoped strictly to the caller's userId prefix
      if (
        previous?.avatarUrl &&
        env.SUPABASE_URL &&
        env.SUPABASE_SERVICE_ROLE_KEY &&
        previous.avatarUrl.includes(`/${req.auth!.userId}/`)
      ) {
        const marker = `/${env.STORAGE_AVATAR_BUCKET}/`;
        const idx = previous.avatarUrl.indexOf(marker);
        if (idx >= 0) {
          const objectPath = decodeURIComponent(
            previous.avatarUrl.slice(idx + marker.length).split("?")[0] ?? ""
          );
          if (objectPath.startsWith(`${req.auth!.userId}/`)) {
            const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
              auth: { persistSession: false },
            });
            await admin.storage
              .from(env.STORAGE_AVATAR_BUCKET)
              .remove([objectPath])
              .catch(() => {});
          }
        }
      }

      sendSuccess(res, { profile: { ...profile, email: req.auth!.email } });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:idOrUsername", authenticate, async (req, res, next) => {
    try {
      const target = String(req.params.idOrUsername);
      const profile = await cache.getOrSet(
        CacheKeys.profilePublic(target),
        CACHE_TTL.profilePublic,
        () => store.getPublicProfile(target)
      );
      if (!profile) {
        throw new AppError(404, "NOT_FOUND", "User not found.");
      }
      sendSuccess(res, { profile });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
