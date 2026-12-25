import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Redis } from "ioredis";
import { getAllowedOrigins, type AppEnv } from "./config/env.js";
import type { Logger } from "./config/logger.js";
import { RedisCache } from "./lib/cache.js";
import type { PushNotifier } from "./lib/push-notifications.js";
import {
  createAuthenticateMiddleware,
  createSupabaseTokenVerifier,
  type TokenVerifier,
} from "./middleware/auth.js";
import { createErrorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { requestIdMiddleware } from "./middleware/requestId.js";
import { createAiRouter } from "./modules/ai/ai.routes.js";
import type { AiOrchestrator } from "./modules/ai/ai-providers.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createCallsRouter } from "./modules/calls/calls.routes.js";
import { createContactsRouter } from "./modules/contacts/contacts.routes.js";
import { createConversationsRouter } from "./modules/conversations/conversations.routes.js";
import { createDevicesRouter } from "./modules/devices/devices.routes.js";
import { createCommunitiesRouter, createGroupsRouter } from "./modules/groups/groups.routes.js";
import { createHealthRouter } from "./modules/health/health.routes.js";
import { createMeshRouter } from "./modules/mesh/mesh.routes.js";
import { createMessagesRouter } from "./modules/messages/messages.routes.js";
import { createNearbyRouter } from "./modules/nearby/nearby.routes.js";
import { createNotificationsRouter } from "./modules/notifications/notifications.routes.js";
import { createProfilesRouter } from "./modules/profiles/profiles.routes.js";
import {
  createAdminAppReleasesRouter,
  createPublicAppUpdatesRouter,
} from "./modules/releases/releases.routes.js";
import type { ReleaseStorageAdapter } from "./modules/releases/supabase-storage.js";
import { createBlocksRouter, createReportsRouter } from "./modules/safety/safety.routes.js";
import { createSecurityRouter } from "./modules/security/security.routes.js";
import { createSettingsRouter } from "./modules/settings/settings.routes.js";
import type { RealtimeHub } from "./realtime/socket-server.js";
import type { AiStore } from "./repositories/ai-store.js";
import type { CallsStore } from "./repositories/calls-store.js";
import type { GroupsStore } from "./repositories/groups-store.js";
import type { MessagingStore } from "./repositories/messaging-store.js";
import type { MeshStore } from "./repositories/mesh-store.js";
import type { NearbyStore } from "./repositories/nearby-store.js";
import type { ReleasesStore } from "./repositories/releases-store.js";
import type { NodusStore } from "./repositories/store.js";
import type { SecurityStore } from "./repositories/security-store.js";

export interface AppDependencies {
  env: AppEnv;
  logger: Logger;
  store: NodusStore;
  messagingStore?: MessagingStore;
  nearbyStore?: NearbyStore;
  meshStore?: MeshStore;
  groupsStore?: GroupsStore;
  callsStore?: CallsStore;
  aiStore?: AiStore;
  aiOrchestrator?: AiOrchestrator;
  securityStore?: SecurityStore;
  releasesStore?: ReleasesStore;
  releaseStorage?: ReleaseStorageAdapter;
  redis: Redis | null;
  tokenVerifier?: TokenVerifier;
  pushNotifier?: PushNotifier;
  getRealtime?: () => RealtimeHub | null;
}

export function createApp(deps: AppDependencies) {
  const { env, logger, store, messagingStore, nearbyStore, meshStore, groupsStore, callsStore, aiStore, aiOrchestrator, securityStore, releasesStore, releaseStorage, redis, pushNotifier } = deps;
  const getRealtime = deps.getRealtime ?? (() => null);
  const app = express();
  const allowedOrigins = getAllowedOrigins(env.WEB_ORIGIN);

  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(requestIdMiddleware);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "same-site" },
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Device-Id",
        "X-Request-Id",
        "Idempotency-Key",
      ],
    })
  );
  app.use(express.json({ limit: "256kb" }));

  const globalLimit = createRateLimiter({
    keyPrefix: "global",
    max: 120,
    windowMs: 60_000,
    redis,
    keyBy: "ip",
  });
  app.use("/api/v1", globalLimit);

  const verifier = deps.tokenVerifier ?? createSupabaseTokenVerifier(env);
  const authenticate = createAuthenticateMiddleware(verifier, async (sessionId) => {
    if (!store.isConfigured()) return false;
    return store.isAuthSessionRevoked(sessionId);
  });

  const cache = new RedisCache(redis);

  app.use("/api/v1/health", createHealthRouter(store, redis));
  app.use("/api/v1/auth", createAuthRouter(store, redis, authenticate, cache));
  app.use("/api/v1/profiles", createProfilesRouter(env, store, redis, authenticate, cache));
  app.use("/api/v1/settings", createSettingsRouter(store, authenticate, cache));
  app.use("/api/v1/devices", createDevicesRouter(store, authenticate, cache));

  if (messagingStore) {
    app.use("/api/v1/contacts", createContactsRouter(messagingStore, redis, authenticate, getRealtime, cache));
    app.use("/api/v1/blocks", createBlocksRouter(messagingStore, authenticate, cache));
    app.use("/api/v1/reports", createReportsRouter(messagingStore, redis, authenticate));
    app.use(
      "/api/v1/conversations",
      createConversationsRouter(messagingStore, redis, authenticate, getRealtime, cache, pushNotifier)
    );
    app.use(
      "/api/v1/messages",
      createMessagesRouter(messagingStore, authenticate, getRealtime, cache, pushNotifier)
    );
    app.use("/api/v1/notifications", createNotificationsRouter(messagingStore, authenticate, cache));
  }

  if (nearbyStore) {
    app.use("/api/v1/nearby", createNearbyRouter(env, nearbyStore, redis, authenticate, getRealtime));
  }

  if (meshStore) {
    app.use("/api/v1/mesh", createMeshRouter(meshStore, authenticate));
  }

  if (groupsStore) {
    app.use("/api/v1/groups", createGroupsRouter(groupsStore, authenticate, getRealtime, cache));
    app.use("/api/v1/communities", createCommunitiesRouter(groupsStore, authenticate, cache));
  }

  if (callsStore) {
    app.use("/api/v1/calls", createCallsRouter(callsStore, authenticate, getRealtime, pushNotifier, redis));
  }

  if (aiStore && aiOrchestrator) {
    app.use("/api/v1/ai", createAiRouter(aiStore, aiOrchestrator, messagingStore, authenticate));
  }

  if (securityStore) {
    app.use("/api/v1/security", createSecurityRouter(securityStore, authenticate));
  }

  if (releasesStore && releaseStorage) {
    app.use(
      "/api/v1/admin/app-releases",
      createAdminAppReleasesRouter({
        env,
        store,
        releasesStore,
        storage: releaseStorage,
        authenticate,
        pushNotifier,
      })
    );
    app.use(
      "/api/v1/app-updates",
      createPublicAppUpdatesRouter({
        releasesStore,
        storage: releaseStorage,
        redis,
      })
    );
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
