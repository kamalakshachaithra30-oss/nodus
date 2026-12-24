import fs from "node:fs";
import pg from "pg";
import { Redis } from "ioredis";
import type { AppEnv } from "./env.js";
import type { Logger } from "./logger.js";

const { Pool } = pg;

export function createDatabasePool(env: AppEnv, logger: Logger): pg.Pool | null {
  if (!env.DATABASE_URL) {
    logger.warn("DATABASE_URL is not configured; database-backed endpoints will return 503.");
    return null;
  }

  let sslConfig: false | { rejectUnauthorized: boolean; ca?: string } | undefined;
  if (env.DATABASE_SSL) {
    if (env.DATABASE_SSL_CA_PATH) {
      sslConfig = {
        rejectUnauthorized: true,
        ca: fs.readFileSync(env.DATABASE_SSL_CA_PATH, "utf8"),
      };
    } else {
      if (!env.DATABASE_SSL_REJECT_UNAUTHORIZED) {
        logger.warn(
          "DATABASE_SSL_REJECT_UNAUTHORIZED=false is enabled. For production, supply DATABASE_SSL_CA_PATH (e.g., Supabase root CA cert)."
        );
      }
      sslConfig = { rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED };
    }
  }

  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    ssl: sslConfig,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });

  pool.on("error", (err) => {
    logger.error({ err }, "Unexpected PostgreSQL pool error");
  });

  return pool;
}

export function createRedisClient(env: AppEnv, logger: Logger): Redis | null {
  if (!env.REDIS_URL) {
    logger.warn("REDIS_URL is not configured; falling back to in-process rate limiting (dev only).");
    return null;
  }

  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 2,
    lazyConnect: true,
    enableReadyCheck: true,
  });

  client.on("error", (err) => {
    logger.error({ err }, "Redis client error");
  });

  return client;
}
