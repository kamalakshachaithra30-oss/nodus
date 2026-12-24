import { Router } from "express";
import { z } from "zod";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { MeshStore } from "../../repositories/mesh-store.js";

const UpdatePrefsSchema = z
  .object({
    enabled: z.boolean().optional(),
    relayOnlyWhenCharging: z.boolean().optional(),
    relayOnlyOnWifi: z.boolean().optional(),
    allowTextBundles: z.boolean().optional(),
    allowAttachmentBundles: z.boolean().optional(),
    maxStorageMb: z.number().int().min(0).max(500).optional(),
    maxDailyBandwidthMb: z.number().int().min(0).max(1024).optional(),
    maxStoredBundles: z.number().int().min(10).max(5000).optional(),
    maxSimultaneousPeers: z.number().int().min(1).max(16).optional(),
    maxTtlHours: z.number().int().min(1).max(72).optional(),
    maxHops: z.number().int().min(1).max(10).optional(),
    routingStrategy: z
      .enum(["direct_delivery", "epidemic", "spray_and_wait", "adaptive"])
      .optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one preference." });

const SubmitBundleSchema = z.object({
  bundleId: z.string().uuid(),
  originalMessageId: z.string().uuid(),
  conversationId: z.string().uuid(),
  senderTag: z.string().min(4).max(128),
  senderDeviceId: z.string().uuid(),
  recipientTag: z.string().min(4).max(128),
  recipientDeviceId: z.string().uuid().nullable().optional(),
  protocolVersion: z.literal(1),
  priority: z.enum(["critical", "high", "normal", "low"]).default("normal"),
  kind: z.enum(["text", "attachment_manifest", "ack"]).default("text"),
  hopCount: z.number().int().min(0).max(10),
  maxHops: z.number().int().min(1).max(10),
  remainingCopies: z.number().int().min(0).max(8),
  payloadBytes: z.number().int().min(1).max(262144),
  encryptedPayload: z.record(z.unknown()),
  integritySha256: z.string().length(64),
  expiresAt: z.string().datetime(),
});

const SubmitAckSchema = z.object({
  ackId: z.string().uuid(),
  bundleId: z.string().uuid(),
  originalMessageId: z.string().uuid(),
  conversationId: z.string().uuid(),
  ackType: z.enum([
    "BUNDLE_RECEIVED",
    "RELAY_STORED",
    "BUNDLE_FORWARDED",
    "RECIPIENT_PERSISTED",
    "SERVER_SYNCHRONIZED",
    "MESSAGE_READ",
  ]),
  fromDeviceTag: z.string().min(4).max(128),
  recipientTag: z.string().min(4).max(128),
  recordedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

const MsgIdParams = z.object({ messageId: z.string().uuid() });
const InboxQuery = z.object({
  recipientTag: z.string().min(4).max(128),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function createMeshRouter(
  meshStore: MeshStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/preferences", authenticate, async (req, res, next) => {
    try {
      const preferences = await meshStore.getPreferences(req.auth!.userId);
      sendSuccess(res, { preferences });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/preferences",
    authenticate,
    validate({ body: UpdatePrefsSchema }),
    async (req, res, next) => {
      try {
        const preferences = await meshStore.updatePreferences(req.auth!.userId, req.body);
        sendSuccess(res, { preferences });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/bundles",
    authenticate,
    validate({ body: SubmitBundleSchema }),
    async (req, res, next) => {
      try {
        const result = await meshStore.submitBundle(req.auth!.userId, {
          ...req.body,
          recipientDeviceId: req.body.recipientDeviceId ?? null,
        });
        sendSuccess(res, result, result.duplicate ? 200 : 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/bundles/inbox",
    authenticate,
    validate({ query: InboxQuery }),
    async (req, res, next) => {
      try {
        const bundles = await meshStore.listInboxBundles(
          String(req.query.recipientTag),
          req.query.limit ? Number(req.query.limit) : 50
        );
        sendSuccess(res, { bundles });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/acknowledgements",
    authenticate,
    validate({ body: SubmitAckSchema }),
    async (req, res, next) => {
      try {
        const result = await meshStore.recordAck(req.auth!.userId, req.body);
        sendSuccess(res, result, result.duplicate ? 200 : 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/messages/:messageId/route",
    authenticate,
    validate({ params: MsgIdParams }),
    async (req, res, next) => {
      try {
        const route = await meshStore.getRouteHistory(
          req.auth!.userId,
          String(req.params.messageId)
        );
        sendSuccess(res, {
          messageId: String(req.params.messageId),
          ...route,
          note: "Shows only real recorded forwarding events; route history may be incomplete if ACKs have not yet returned.",
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/diagnostics", authenticate, async (req, res, next) => {
    try {
      const diagnostics = await meshStore.getDiagnostics(req.auth!.userId);
      sendSuccess(res, { diagnostics });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
