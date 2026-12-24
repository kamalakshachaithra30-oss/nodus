import type { NextFunction, Request, Response } from "express";
import type { Redis } from "ioredis";
import { AppError } from "../lib/errors.js";

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  keyPrefix: string;
  max: number;
  windowMs: number;
  redis: Redis | null;
  keyBy?: "ip" | "user";
}

export function createRateLimiter(options: RateLimitOptions) {
  const localBuckets = new Map<string, Bucket>();

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subject =
        options.keyBy === "user" && req.auth?.userId
          ? `u:${req.auth.userId}`
          : `ip:${req.ip ?? "unknown"}`;
      const key = `rl:${options.keyPrefix}:${subject}`;

      let count: number;
      let ttlSec: number;

      if (options.redis && options.redis.status === "ready") {
        const current = await options.redis.incr(key);
        if (current === 1) {
          await options.redis.pexpire(key, options.windowMs);
        }
        const pttl = await options.redis.pttl(key);
        count = current;
        ttlSec = Math.max(1, Math.ceil((pttl > 0 ? pttl : options.windowMs) / 1000));
      } else {
        const now = Date.now();
        const existing = localBuckets.get(key);
        if (!existing || existing.resetAt <= now) {
          localBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
          count = 1;
          ttlSec = Math.ceil(options.windowMs / 1000);
        } else {
          existing.count += 1;
          count = existing.count;
          ttlSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        }

        // Prevent unbounded memory growth in dev fallback
        if (localBuckets.size > 5_000) {
          for (const [k, v] of localBuckets) {
            if (v.resetAt <= now) localBuckets.delete(k);
          }
        }
      }

      res.setHeader("X-RateLimit-Limit", String(options.max));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.max - count)));

      if (count > options.max) {
        res.setHeader("Retry-After", String(ttlSec));
        next(
          new AppError(
            429,
            "RATE_LIMITED",
            "Too many requests. Please try again shortly."
          )
        );
        return;
      }

      next();
    } catch {
      // Fail open on transient Redis limiter outage so legitimate traffic isn't dropped
      next();
    }
  };
}
