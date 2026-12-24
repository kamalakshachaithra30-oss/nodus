import { Router } from "express";
import type { Redis } from "ioredis";
import { sendSuccess } from "../../lib/http.js";
import type { NodusStore } from "../../repositories/store.js";

export function createHealthRouter(store: NodusStore, redis: Redis | null) {
  const router = Router();

  router.get("/live", (_req, res) => {
    sendSuccess(res, {
      status: "ok",
      service: "nodus-api",
      timestamp: new Date().toISOString(),
    });
  });

  router.get("/ready", async (_req, res) => {
    const dbConfigured = store.isConfigured();
    const dbOk = dbConfigured ? await store.pingDb() : false;

    const redisConfigured = redis !== null;
    let redisOk = false;
    if (redis && redis.status === "ready") {
      try {
        redisOk = (await redis.ping()) === "PONG";
      } catch {
        redisOk = false;
      }
    }

    const ready = dbOk && (!redisConfigured || redisOk);
    return sendSuccess(
      res,
      {
        status: ready ? "ready" : "degraded",
        checks: {
          database: dbConfigured ? (dbOk ? "ok" : "error") : "not_configured",
          redis: redisConfigured ? (redisOk ? "ok" : "error") : "not_configured",
        },
        timestamp: new Date().toISOString(),
      },
      ready ? 200 : 503
    );
  });

  return router;
}
