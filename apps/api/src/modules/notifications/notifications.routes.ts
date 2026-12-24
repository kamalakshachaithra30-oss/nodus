import { Router } from "express";
import { z } from "zod";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";

const IdParams = z.object({ id: z.string().uuid() });

export function createNotificationsRouter(
  messagingStore: MessagingStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const notifications = await messagingStore.listNotifications(req.auth!.userId);
      sendSuccess(res, { notifications });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/:id/read",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const ok = await messagingStore.markNotificationRead(
          req.auth!.userId,
          String(req.params.id)
        );
        sendSuccess(res, { read: ok });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/read-all", authenticate, async (req, res, next) => {
    try {
      await messagingStore.markAllNotificationsRead(req.auth!.userId);
      sendSuccess(res, { readAll: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
