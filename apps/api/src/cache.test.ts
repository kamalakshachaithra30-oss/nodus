import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import {
  CACHE_PREFIX,
  CACHE_TTL,
  CacheKeys,
  invalidateConversationForUsers,
  invalidateProfileCache,
  RedisCache,
} from "./lib/cache.js";

function createFakeRedis(status: string = "ready") {
  const store = new Map<string, string>();
  const ttls = new Map<string, number>();

  const fake = {
    status,
    store,
    ttls,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, _ex?: string, ttl?: number) => {
      store.set(key, value);
      if (typeof ttl === "number") ttls.set(key, ttl);
      return "OK";
    }),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    }),
    scan: vi.fn(async (_cursor: string, _matchKw: string, pattern: string) => {
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      const matches = [...store.keys()].filter((k) => k.startsWith(prefix));
      return ["0", matches] as [string, string[]];
    }),
    keys: vi.fn(() => {
      throw new Error("KEYS must never be called in production!");
    }),
  };

  return fake as unknown as Redis & {
    store: Map<string, string>;
    ttls: Map<string, number>;
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
    scan: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
  };
}

describe("RedisCache", () => {
  it("passes through cleanly when Redis client is null", async () => {
    const cache = new RedisCache(null);
    const loader = vi.fn(async () => ({ ok: true }));

    expect(cache.isReady()).toBe(false);
    const first = await cache.getOrSet("k1", 30, loader);
    const second = await cache.getOrSet("k1", 30, loader);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("caches values with EX TTL and serves hits without invoking loader", async () => {
    const redis = createFakeRedis();
    const cache = new RedisCache(redis);
    const loader = vi.fn(async () => ({ displayName: "Ada" }));

    const key = CacheKeys.profilePublic("ada");
    const first = await cache.getOrSet(key, CACHE_TTL.profilePublic, loader);
    const second = await cache.getOrSet(key, CACHE_TTL.profilePublic, loader);

    expect(first).toEqual({ displayName: "Ada" });
    expect(second).toEqual({ displayName: "Ada" });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(redis.ttls.get(key)).toBe(CACHE_TTL.profilePublic);
  });

  it("does not cache null by default", async () => {
    const redis = createFakeRedis();
    const cache = new RedisCache(redis);
    const loader = vi.fn(async () => null);

    await cache.getOrSet("missing", 30, loader);
    await cache.getOrSet("missing", 30, loader);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it("fails open when Redis get/set/del/scan throw", async () => {
    const redis = createFakeRedis();
    redis.get.mockRejectedValue(new Error("ECONNRESET"));
    redis.set.mockRejectedValue(new Error("READONLY"));
    redis.del.mockRejectedValue(new Error("timeout"));
    redis.scan.mockRejectedValue(new Error("timeout"));

    const cache = new RedisCache(redis);
    const loader = vi.fn(async () => ({ id: "u1" }));

    await expect(cache.getOrSet("k", 10, loader)).resolves.toEqual({ id: "u1" });
    await expect(cache.del("k")).resolves.toBeUndefined();
    await expect(cache.delByPrefix(CACHE_PREFIX)).resolves.toBeUndefined();
  });

  it("invalidates prefixes via non-blocking SCAN and never calls KEYS", async () => {
    const redis = createFakeRedis();
    const cache = new RedisCache(redis);

    await cache.set(CacheKeys.conversationsList("u1", "all"), [{ id: "c1" }], 30);
    await cache.set(CacheKeys.conversationsList("u1", "unread"), [], 30);
    await cache.set(CacheKeys.conversationDetail("u1", "c1"), { id: "c1" }, 30);
    await cache.set(CacheKeys.conversationMessages("u1", "c1", undefined, 40), { messages: [] }, 15);
    await cache.set(CacheKeys.conversationsList("u2", "all"), [{ id: "c2" }], 30);

    await invalidateConversationForUsers(cache, "c1", ["u1"], {
      includeMessages: true,
      includeSearch: true,
    });

    expect(redis.keys).not.toHaveBeenCalled();
    expect(redis.scan).toHaveBeenCalled();
    expect(redis.store.has(CacheKeys.conversationsList("u1", "all"))).toBe(false);
    expect(redis.store.has(CacheKeys.conversationsList("u1", "unread"))).toBe(false);
    expect(redis.store.has(CacheKeys.conversationDetail("u1", "c1"))).toBe(false);
    expect(redis.store.has(CacheKeys.conversationMessages("u1", "c1", undefined, 40))).toBe(false);
    expect(redis.store.has(CacheKeys.conversationsList("u2", "all"))).toBe(true);
  });

  it("invalidates profile me, public id, old/new usernames, and availability checks", async () => {
    const redis = createFakeRedis();
    const cache = new RedisCache(redis);

    await cache.set(CacheKeys.profileMe("u1"), { id: "u1" }, 60);
    await cache.set(CacheKeys.profilePublic("u1"), { id: "u1" }, 120);
    await cache.set(CacheKeys.profilePublic("oldname"), { id: "u1" }, 120);
    await cache.set(CacheKeys.profilePublic("newname"), { id: "u1" }, 120);
    await cache.set(CacheKeys.usernameCheck("newname", "anon"), false, 30);

    await invalidateProfileCache(cache, "u1", ["oldname", "newname"]);

    expect(redis.store.size).toBe(0);
  });
});
