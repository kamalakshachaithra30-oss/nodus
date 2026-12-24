import { Router } from "express";
import { UpdateSettingsSchema } from "@nodus/shared-types";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { NodusStore } from "../../repositories/store.js";

export function createSettingsRouter(
  store: NodusStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const settings = await store.getSettings(req.auth!.userId);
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
        sendSuccess(res, { settings });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
