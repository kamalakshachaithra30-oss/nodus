import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  CreatePasskeyChallengeSchema,
  RecordKeyVerificationSchema,
  RegisterBackupMetadataSchema,
  RequestAccountDeletionSchema,
} from "@nodus/shared-types";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { SecurityStore } from "../../repositories/security-store.js";
import { generateRecoveryCodes } from "./totp.js";

const IdParams = z.object({ id: z.string().uuid() });
const UserIdParams = z.object({ userId: z.string().uuid() });

export function createSecurityRouter(
  securityStore: SecurityStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/overview", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, await securityStore.getOverview(req.auth!.userId));
    } catch (err) {
      next(err);
    }
  });

  // Passkeys (WebAuthn Level 3 challenge issuance & management)
  router.get("/passkeys", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { passkeys: await securityStore.listPasskeys(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/passkeys/challenge", authenticate, validate({ body: CreatePasskeyChallengeSchema }), async (req, res, next) => {
    try {
      const challenge = randomBytes(32).toString("base64url");
      await securityStore.logEvent(
        req.auth!.userId,
        "passkey.challenge_issued",
        "low",
        "success",
        `Issued WebAuthn ${req.body.purpose} challenge.`
      );
      sendSuccess(res, {
        challenge,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        purpose: req.body.purpose,
        note: "Full server-side WebAuthn attestation/assertion verification requires @simplewebauthn/server configuration and RP ID.",
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/passkeys/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const revoked = await securityStore.revokePasskey(req.auth!.userId, String(req.params.id));
      await securityStore.logEvent(
        req.auth!.userId,
        "passkey.revoked",
        "medium",
        revoked ? "success" : "failed",
        `Revoke passkey ${String(req.params.id)}`
      );
      sendSuccess(res, { revoked });
    } catch (err) {
      next(err);
    }
  });

  // MFA & single-use SHA-256 hashed recovery codes
  router.get("/mfa", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { methods: await securityStore.listMfaMethods(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/recovery-codes/regenerate", authenticate, async (req, res, next) => {
    try {
      const generated = generateRecoveryCodes(10);
      await securityStore.replaceRecoveryCodes(
        req.auth!.userId,
        generated.map((c) => c.hash)
      );
      await securityStore.logEvent(
        req.auth!.userId,
        "recovery_codes.regenerated",
        "medium",
        "success",
        "Generated 10 new single-use hashed recovery codes."
      );
      // Plaintext codes returned EXACTLY ONCE!
      sendSuccess(res, {
        codes: generated.map((c) => c.plaintext),
        warning: "Save these codes securely now. They will never be shown again and are stored only as SHA-256 hashes.",
      }, 201);
    } catch (err) {
      next(err);
    }
  });

  // Contact Key Verification & Append-Only Key Transparency Log
  router.get("/key-verifications", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { verifications: await securityStore.listKeyVerifications(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/key-verifications", authenticate, validate({ body: RecordKeyVerificationSchema }), async (req, res, next) => {
    try {
      const verification = await securityStore.recordKeyVerification(req.auth!.userId, req.body);
      sendSuccess(res, { verification }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.get("/key-transparency/:userId", authenticate, validate({ params: UserIdParams }), async (req, res, next) => {
    try {
      const records = await securityStore.listKeyTransparency(String(req.params.userId));
      sendSuccess(res, {
        records,
        note: "Append-only device key registry log. Cryptographic Merkle inclusion proofs remain a future assurance milestone.",
      });
    } catch (err) {
      next(err);
    }
  });

  // Client-Side Encrypted Backup Metadata (server never receives backup key!)
  router.post("/backups/metadata", authenticate, validate({ body: RegisterBackupMetadataSchema }), async (req, res, next) => {
    try {
      const backup = await securityStore.recordBackupMetadata(req.auth!.userId, req.body);
      await securityStore.logEvent(
        req.auth!.userId,
        "backup.metadata_recorded",
        "low",
        "success",
        "Recorded client-side encrypted backup metadata (zero key stored server-side)."
      );
      sendSuccess(res, { backup }, 201);
    } catch (err) {
      next(err);
    }
  });

  // Security Events & Alerts
  router.get("/events", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { events: await securityStore.listSecurityEvents(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/alerts", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { alerts: await securityStore.listSecurityAlerts(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/alerts/:id/ack", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      sendSuccess(res, { acknowledged: await securityStore.acknowledgeAlert(req.auth!.userId, String(req.params.id)) });
    } catch (err) {
      next(err);
    }
  });

  // Privacy Centre: Data Export & Account Deletion
  router.get("/privacy/export", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { jobs: await securityStore.listDataExports(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/privacy/export", authenticate, async (req, res, next) => {
    try {
      const job = await securityStore.requestDataExport(req.auth!.userId);
      await securityStore.logEvent(req.auth!.userId, "privacy.export_requested", "medium", "success", "Requested account data export.");
      sendSuccess(res, { job }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.post("/privacy/delete-account", authenticate, validate({ body: RequestAccountDeletionSchema }), async (req, res, next) => {
    try {
      const deletion = await securityStore.scheduleAccountDeletion(req.auth!.userId, req.body.reason);
      await securityStore.logEvent(req.auth!.userId, "account.deletion_scheduled", "high", "success", "Scheduled 7-day grace-period account deletion.");
      sendSuccess(res, {
        deletion,
        disclosure: "Deleting your account revokes active devices and removes server-side profile data after the grace period. Copies of messages already delivered to other participants cannot be erased from their devices.",
      }, 201);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
