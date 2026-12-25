import { createServer } from "node:http";
import { createApp } from "./app.js";
import { createDatabasePool, createRedisClient } from "./config/clients.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createPushNotifier } from "./lib/push-notifications.js";
import { createSupabaseTokenVerifier } from "./middleware/auth.js";
import { AiOrchestrator } from "./modules/ai/ai-providers.js";
import { SupabaseReleaseStorage } from "./modules/releases/supabase-storage.js";
import { attachSocketServer, type RealtimeHub } from "./realtime/socket-server.js";
import { PostgresAiStore } from "./repositories/pg-ai-store.js";
import { PostgresCallsStore } from "./repositories/pg-calls-store.js";
import { PostgresGroupsStore } from "./repositories/pg-groups-store.js";
import { PostgresMeshStore } from "./repositories/pg-mesh-store.js";
import { PostgresMessagingStore } from "./repositories/pg-messaging-store.js";
import { PostgresNearbyStore } from "./repositories/pg-nearby-store.js";
import { PostgresReleasesStore } from "./repositories/pg-releases-store.js";
import { PostgresSecurityStore } from "./repositories/pg-security-store.js";
import { PostgresStore } from "./repositories/pg-store.js";

async function main() {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const pool = createDatabasePool(env, logger);
  const redis = createRedisClient(env, logger);

  if (redis) {
    try {
      await redis.connect();
      logger.info("Connected to Redis");
    } catch (err) {
      logger.warn({ err }, "Could not connect to Redis at startup; continuing degraded");
    }
  }

  const store = new PostgresStore(pool);
  const messagingStore = new PostgresMessagingStore(pool);
  const nearbyStore = new PostgresNearbyStore(pool);
  const meshStore = new PostgresMeshStore(pool);
  const groupsStore = new PostgresGroupsStore(pool);
  const callsStore = new PostgresCallsStore(pool);
  const aiStore = new PostgresAiStore(pool);
  const aiOrchestrator = new AiOrchestrator(env);
  const securityStore = new PostgresSecurityStore(pool);
  const releasesStore = new PostgresReleasesStore(pool);
  const releaseStorage = new SupabaseReleaseStorage(env);
  const pushNotifier = createPushNotifier(pool, logger, env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const tokenVerifier = createSupabaseTokenVerifier(env);

  let realtime: RealtimeHub | null = null;
  const app = createApp({
    env,
    logger,
    store,
    messagingStore,
    nearbyStore,
    meshStore,
    groupsStore,
    callsStore,
    aiStore,
    aiOrchestrator,
    securityStore,
    releasesStore,
    releaseStorage,
    redis,
    tokenVerifier,
    pushNotifier,
    getRealtime: () => realtime,
  });
  const server = createServer(app);
  realtime = attachSocketServer({
    httpServer: server,
    env,
    logger,
    store,
    messagingStore,
    nearbyStore,
    callsStore,
    redis,
    tokenVerifier,
    pushNotifier,
  });

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, "Nodus API & Socket.IO server listening");
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down Nodus API gracefully");
    const forceExit = setTimeout(() => process.exit(0), 5000);
    forceExit.unref?.();
    await realtime?.close().catch(() => {});
    server.close(async () => {
      await pool?.end().catch(() => {});
      if (redis) {
        await redis.quit().catch(() => {
          redis.disconnect();
        });
      }
      clearTimeout(forceExit);
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start Nodus API:", err);
  process.exit(1);
});
