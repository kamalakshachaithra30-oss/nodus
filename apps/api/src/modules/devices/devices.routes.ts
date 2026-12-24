import { Router } from "express";
import { z } from "zod";
import { RegisterPushTokenSchema } from "@nodus/shared-types";
import { AppError } from "../../lib/errors.js";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import { truncateIpPrefix } from "../../repositories/pg-store.js";
import type { NodusStore } from "../../repositories/store.js";

const DeviceIdParams = z.object({
  deviceId: z.string().uuid(),
});

export function createDevicesRouter(
  store: NodusStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/", authenticate, async (req, res, next) => {
    try {
      const devices = await store.listDevices(req.auth!.userId);
      sendSuccess(res, { devices });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/push-token",
    authenticate,
    validate({ body: RegisterPushTokenSchema }),
    async (req, res, next) => {
      try {
        const pushToken = await store.upsertPushToken(req.auth!.userId, req.body);
        sendSuccess(res, { pushToken }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/push-token/:deviceId",
    authenticate,
    validate({ params: DeviceIdParams }),
    async (req, res, next) => {
      try {
        const deleted = await store.deletePushToken(
          req.auth!.userId,
          String(req.params.deviceId)
        );
        sendSuccess(res, { deleted, deviceId: req.params.deviceId });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:deviceId",
    authenticate,
    validate({ params: DeviceIdParams }),
    async (req, res, next) => {
      try {
        const revoked = await store.revokeDevice(
          req.auth!.userId,
          String(req.params.deviceId),
          truncateIpPrefix(req.ip)
        );
        if (!revoked) {
          throw new AppError(404, "NOT_FOUND", "Device not found or already revoked.");
        }
        sendSuccess(res, { revoked: true, deviceId: req.params.deviceId });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
