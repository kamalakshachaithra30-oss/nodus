import { Router } from "express";
import { z } from "zod";
import {
  CreatePairingRequestSchema,
  DirectReceiptSyncSchema,
  LogPeerSessionSchema,
  NEARBY_SOCKET_EVENTS,
  RespondPairingRequestSchema,
  UpdatePairedDeviceSchema,
} from "@nodus/shared-types";
import type { Redis } from "ioredis";
import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { sendSuccess } from "../../lib/http.js";
import { createRateLimiter } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import type { NearbyStore } from "../../repositories/nearby-store.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";
import { resolveIceConfiguration } from "./ice-config.js";

const IdParams = z.object({ id: z.string().uuid() });

export function createNearbyRouter(
  env: AppEnv,
  nearbyStore: NearbyStore,
  redis: Redis | null,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null
) {
  const router = Router();
  const pairingLimit = createRateLimiter({
    keyPrefix: "nearby_pairing",
    max: 15,
    windowMs: 60_000,
    redis,
    keyBy: "user",
  });

  router.get("/ice-servers", authenticate, async (req, res, next) => {
    try {
      const config = await resolveIceConfiguration(env, req.auth!.userId);
      sendSuccess(res, config);
    } catch (err) {
      next(err);
    }
  });

  router.get("/paired-devices", authenticate, async (req, res, next) => {
    try {
      const devices = await nearbyStore.listPairedDevices(req.auth!.userId);
      sendSuccess(res, { devices });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/paired-devices/:id",
    authenticate,
    validate({ params: IdParams, body: UpdatePairedDeviceSchema }),
    async (req, res, next) => {
      try {
        const device = await nearbyStore.updatePairedDevice(
          req.auth!.userId,
          String(req.params.id),
          req.body
        );
        sendSuccess(res, { device });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/paired-devices/:id",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const revoked = await nearbyStore.revokePairedDevice(
          req.auth!.userId,
          String(req.params.id)
        );
        if (!revoked) {
          throw new AppError(404, "NOT_FOUND", "Paired device not found.");
        }
        getRealtime()?.emitToUsers([revoked.peerUserId], NEARBY_SOCKET_EVENTS.DEVICE_REVOKED, {
          byUserId: req.auth!.userId,
          deviceId: revoked.peerDeviceId,
        });
        sendSuccess(res, { revoked: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/pairing-requests", authenticate, async (req, res, next) => {
    try {
      const requests = await nearbyStore.listPairingRequests(req.auth!.userId);
      sendSuccess(res, { requests });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/pairing-requests",
    authenticate,
    pairingLimit,
    validate({ body: CreatePairingRequestSchema }),
    async (req, res, next) => {
      try {
        const request = await nearbyStore.createPairingRequest({
          inviterUserId: req.auth!.userId,
          inviterDeviceId: req.body.deviceId,
          inviterDeviceName: req.body.deviceName,
          inviterPublicKeySpki: req.body.publicKeySpki,
          inviterFingerprint: req.body.safetyFingerprint,
          ttlSeconds: req.body.ttlSeconds,
        });
        sendSuccess(res, { request }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/pairing-requests/:id/respond",
    authenticate,
    pairingLimit,
    validate({ params: IdParams, body: RespondPairingRequestSchema }),
    async (req, res, next) => {
      try {
        const result = await nearbyStore.respondPairingRequest({
          requestId: String(req.params.id),
          inviteeUserId: req.auth!.userId,
          inviteeDeviceId: req.body.deviceId,
          inviteeDeviceName: req.body.deviceName,
          inviteePlatform: req.body.platform,
          inviteePublicKeySpki: req.body.publicKeySpki,
          inviteeFingerprint: req.body.safetyFingerprint,
          nonce: req.body.nonce,
          action: req.body.action,
        });
        getRealtime()?.emitToUsers(
          [result.request.inviterUserId],
          NEARBY_SOCKET_EVENTS.PAIRING_UPDATED,
          {
            request: result.request,
            pairedDevice: result.pairedForInviter,
          }
        );
        sendSuccess(res, {
          request: result.request,
          pairedDevice: result.pairedForInvitee ?? null,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/sessions", authenticate, async (req, res, next) => {
    try {
      const sessions = await nearbyStore.listSessions(req.auth!.userId);
      sendSuccess(res, { sessions });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/sessions",
    authenticate,
    validate({ body: LogPeerSessionSchema }),
    async (req, res, next) => {
      try {
        const session = await nearbyStore.logSession(req.auth!.userId, req.body);
        sendSuccess(res, { session }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/receipts",
    authenticate,
    validate({ body: DirectReceiptSyncSchema }),
    async (req, res, next) => {
      try {
        await nearbyStore.recordDirectReceipt({
          messageId: req.body.messageId,
          conversationId: req.body.conversationId,
          senderUserId: req.auth!.userId,
          peerDeviceId: req.body.peerDeviceId,
          state: req.body.state,
          recordedAt: req.body.recordedAt,
        });
        sendSuccess(res, { synced: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
