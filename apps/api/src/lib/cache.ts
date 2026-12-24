import crypto from "node:crypto";
import type { Redis } from "ioredis";

export const CACHE_PREFIX = "nodus:cache:";

/**
 * Centralized TTLs (seconds) for read-through Redis caching.
 * Short TTLs keep data fresh even on out-of-band updates while dramatically
 * cutting repeated PostgreSQL round-trips (especially on Upstash / Supabase Free).
 */
export const CACHE_TTL = {
  profileMe: 60,
  profilePublic: 120,
  usernameCheck: 30,
  settings: 120,
  devices: 60,
  blocks: 60,
  contacts: 45,
  discoverUsers: 20,
  conversationsList: 30,
  conversationDetail: 30,
  conversationMessages: 15,
  conversationPinned: 45,
  messageSearch: 15,
  bookmarks: 45,
  notifications: 20,
  groupsList: 45,
  groupDetail: 45,
  groupMembers: 45,
  groupPolls: 20,
  groupEvents: 30,
  communitiesList: 60,
  communitiesDiscover: 60,
  communityDetail: 60,
  communityChannels: 60,
} as const;

export function hashCachePart(input: string): string {
  return crypto.createHash("sha256").update(input.trim().toLowerCase()).digest("hex").slice(0, 16);
}

export const CacheKeys = {
  profileMe: (userId: string) => `${CACHE_PREFIX}profile:me:${userId}`,
  profilePublic: (idOrUsername: string) =>
    `${CACHE_PREFIX}profile:pub:${idOrUsername.trim().toLowerCase()}`,
  usernameCheck: (username: string, viewerId?: string) =>
    `${CACHE_PREFIX}username:${username.trim().toLowerCase()}:${viewerId ?? "anon"}`,
  settings: (userId: string) => `${CACHE_PREFIX}settings:${userId}`,
  devices: (userId: string) => `${CACHE_PREFIX}devices:${userId}`,
  blocks: (userId: string) => `${CACHE_PREFIX}blocks:${userId}`,

  contactsPrefix: (userId: string) => `${CACHE_PREFIX}contacts:${userId}:`,
  contacts: (userId: string, status?: string) =>
    `${CACHE_PREFIX}contacts:${userId}:${status ?? "all"}`,
  discoverUsers: (userId: string, query: string, limit: number) =>
    `${CACHE_PREFIX}discover:${userId}:${hashCachePart(query)}:${limit}`,

  conversationsListPrefix: (userId: string) => `${CACHE_PREFIX}conv:list:${userId}:`,
  conversationsList: (userId: string, filter: string) =>
    `${CACHE_PREFIX}conv:list:${userId}:${filter}`,
  conversationDetail: (userId: string, conversationId: string) =>
    `${CACHE_PREFIX}conv:detail:${conversationId}:${userId}`,
  conversationDetailPrefix: (conversationId: string) =>
    `${CACHE_PREFIX}conv:detail:${conversationId}:`,
  conversationMessagesPrefix: (conversationId: string) =>
    `${CACHE_PREFIX}conv:msgs:${conversationId}:`,
  conversationMessages: (
    userId: string,
    conversationId: string,
    before: string | undefined,
    limit: number
  ) => `${CACHE_PREFIX}conv:msgs:${conversationId}:${userId}:${before ?? "latest"}:${limit}`,
  conversationPinnedPrefix: (conversationId: string) =>
    `${CACHE_PREFIX}conv:pinned:${conversationId}:`,
  conversationPinned: (userId: string, conversationId: string) =>
    `${CACHE_PREFIX}conv:pinned:${conversationId}:${userId}`,

  messageSearchPrefix: (userId: string) => `${CACHE_PREFIX}msg:search:${userId}:`,
  messageSearch: (userId: string, conversationId: string | undefined, query: string, limit: number) =>
    `${CACHE_PREFIX}msg:search:${userId}:${conversationId ?? "all"}:${hashCachePart(query)}:${limit}`,
  bookmarks: (userId: string) => `${CACHE_PREFIX}msg:bookmarks:${userId}`,
  notifications: (userId: string) => `${CACHE_PREFIX}notifications:${userId}`,

  groupsList: (userId: string) => `${CACHE_PREFIX}groups:list:${userId}`,
  groupsListAllPrefix: () => `${CACHE_PREFIX}groups:list:`,
  groupDetailPrefix: (groupId: string) => `${CACHE_PREFIX}groups:detail:${groupId}:`,
  groupDetail: (userId: string, groupId: string) =>
    `${CACHE_PREFIX}groups:detail:${groupId}:${userId}`,
  groupMembersPrefix: (groupId: string) => `${CACHE_PREFIX}groups:members:${groupId}:`,
  groupMembers: (userId: string, groupId: string) =>
    `${CACHE_PREFIX}groups:members:${groupId}:${userId}`,
  groupPollsPrefix: (groupId: string) => `${CACHE_PREFIX}groups:polls:${groupId}:`,
  groupPolls: (userId: string, groupId: string) =>
    `${CACHE_PREFIX}groups:polls:${groupId}:${userId}`,
  groupEventsPrefix: (groupId: string) => `${CACHE_PREFIX}groups:events:${groupId}:`,
  groupEvents: (userId: string, groupId: string) =>
    `${CACHE_PREFIX}groups:events:${groupId}:${userId}`,

  communitiesList: (userId: string) => `${CACHE_PREFIX}comm:list:${userId}`,
  communitiesDiscoverPrefix: () => `${CACHE_PREFIX}comm:discover:`,
  communitiesDiscover: (query: string | undefined, category: string | undefined) =>
    `${CACHE_PREFIX}comm:discover:${query ? hashCachePart(query) : "all"}:${category ?? "all"}`,
  communityDetailPrefix: (communityId: string) => `${CACHE_PREFIX}comm:detail:${communityId}:`,
  communityDetail: (userId: string, communityId: string) =>
    `${CACHE_PREFIX}comm:detail:${communityId}:${userId}`,
  communityChannelsPrefix: (communityId: string) => `${CACHE_PREFIX}comm:channels:${communityId}:`,
  communityChannels: (userId: string, communityId: string) =>
    `${CACHE_PREFIX}comm:channels:${communityId}:${userId}`,
} as const;

export interface CacheClient {
  isReady(): boolean;
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSec: number): Promise<void>;
  getOrSet<T>(
    key: string,
    ttlSec: number,
    loader: () => Promise<T>,
    options?: { cacheNull?: boolean }
  ): Promise<T>;
  del(...keys: string[]): Promise<void>;
  delByPrefix(prefix: string): Promise<void>;
}

/**
 * Fail-open Redis cache wrapper using the existing `ioredis` client.
 * - Zero extra dependencies; works directly with Upstash (`rediss://...`).
 * - When Redis is unconfigured or unavailable, transparently executes `loader()`.
 * - Prefix invalidation uses bounded non-blocking `SCAN` (never `KEYS *`).
 */
export class RedisCache implements CacheClient {
  constructor(private readonly redis: Redis | null) {}

  isReady(): boolean {
    return this.redis !== null && this.redis.status === "ready";
  }

  async get<T>(key: string): Promise<T | null> {
    if (!this.isReady()) return null;
    try {
      const raw = await this.redis!.get(key);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSec: number): Promise<void> {
    if (!this.isReady() || ttlSec <= 0) return;
    try {
      await this.redis!.set(key, JSON.stringify(value), "EX", ttlSec);
    } catch {
      // Fail open on transient cache write failure
    }
  }

  async getOrSet<T>(
    key: string,
    ttlSec: number,
    loader: () => Promise<T>,
    options?: { cacheNull?: boolean }
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;

    const fresh = await loader();
    if (fresh !== undefined && (fresh !== null || options?.cacheNull)) {
      await this.set(key, fresh, ttlSec);
    }
    return fresh;
  }

  async del(...keys: string[]): Promise<void> {
    if (!this.isReady() || keys.length === 0) return;
    const unique = [...new Set(keys.filter(Boolean))];
    if (unique.length === 0) return;
    try {
      await this.redis!.del(...unique);
    } catch {
      // Fail open on transient cache invalidation failure
    }
  }

  async delByPrefix(prefix: string): Promise<void> {
    if (!this.isReady() || !prefix) return;
    try {
      let cursor = "0";
      const match = `${prefix}*`;
      const maxIterations = 25;
      for (let i = 0; i < maxIterations; i++) {
        const [nextCursor, keys] = await this.redis!.scan(cursor, "MATCH", match, "COUNT", 100);
        if (keys.length > 0) {
          await this.redis!.del(...keys);
        }
        cursor = nextCursor;
        if (cursor === "0") break;
      }
    } catch {
      // Fail open on transient SCAN/DEL failure
    }
  }
}

export async function invalidateProfileCache(
  cache: RedisCache,
  userId: string,
  usernames: Array<string | null | undefined> = []
): Promise<void> {
  const keys = [CacheKeys.profileMe(userId), CacheKeys.profilePublic(userId)];
  const prefixes: string[] = [];
  for (const name of usernames) {
    if (!name) continue;
    keys.push(CacheKeys.profilePublic(name));
    prefixes.push(`${CACHE_PREFIX}username:${name.trim().toLowerCase()}:`);
  }
  await Promise.all([cache.del(...keys), ...prefixes.map((p) => cache.delByPrefix(p))]);
}

export async function invalidateConversationForUsers(
  cache: RedisCache,
  conversationId: string,
  userIds: string[],
  options?: { includeMessages?: boolean; includePinned?: boolean; includeSearch?: boolean }
): Promise<void> {
  const uniqueUsers = [...new Set(userIds.filter(Boolean))];
  const tasks: Promise<void>[] = [
    cache.delByPrefix(CacheKeys.conversationDetailPrefix(conversationId)),
  ];
  for (const uid of uniqueUsers) {
    tasks.push(cache.delByPrefix(CacheKeys.conversationsListPrefix(uid)));
    if (options?.includeSearch) {
      tasks.push(cache.delByPrefix(CacheKeys.messageSearchPrefix(uid)));
    }
  }
  if (options?.includeMessages) {
    tasks.push(cache.delByPrefix(CacheKeys.conversationMessagesPrefix(conversationId)));
  }
  if (options?.includePinned) {
    tasks.push(cache.delByPrefix(CacheKeys.conversationPinnedPrefix(conversationId)));
  }
  await Promise.all(tasks);
}

export async function invalidateContactsForUsers(
  cache: RedisCache,
  userIds: string[]
): Promise<void> {
  const unique = [...new Set(userIds.filter(Boolean))];
  await Promise.all(unique.map((uid) => cache.delByPrefix(CacheKeys.contactsPrefix(uid))));
}

export async function invalidateGroupCache(
  cache: RedisCache,
  groupId: string,
  options?: {
    memberUserIds?: string[];
    includeMembers?: boolean;
    includePolls?: boolean;
    includeEvents?: boolean;
    invalidateAllGroupLists?: boolean;
  }
): Promise<void> {
  const tasks: Promise<void>[] = [cache.delByPrefix(CacheKeys.groupDetailPrefix(groupId))];
  if (options?.invalidateAllGroupLists) {
    tasks.push(cache.delByPrefix(CacheKeys.groupsListAllPrefix()));
  } else if (options?.memberUserIds) {
    const keys = [...new Set(options.memberUserIds.filter(Boolean))].map((uid) =>
      CacheKeys.groupsList(uid)
    );
    if (keys.length > 0) tasks.push(cache.del(...keys));
  }
  if (options?.includeMembers) {
    tasks.push(cache.delByPrefix(CacheKeys.groupMembersPrefix(groupId)));
  }
  if (options?.includePolls) {
    tasks.push(cache.delByPrefix(CacheKeys.groupPollsPrefix(groupId)));
  }
  if (options?.includeEvents) {
    tasks.push(cache.delByPrefix(CacheKeys.groupEventsPrefix(groupId)));
  }
  await Promise.all(tasks);
}

export async function invalidateCommunityCache(
  cache: RedisCache,
  communityId: string | null,
  options?: { userId?: string; includeDiscover?: boolean; includeChannels?: boolean }
): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (options?.userId) {
    tasks.push(cache.del(CacheKeys.communitiesList(options.userId)));
  }
  if (options?.includeDiscover) {
    tasks.push(cache.delByPrefix(CacheKeys.communitiesDiscoverPrefix()));
  }
  if (communityId) {
    tasks.push(cache.delByPrefix(CacheKeys.communityDetailPrefix(communityId)));
    if (options?.includeChannels) {
      tasks.push(cache.delByPrefix(CacheKeys.communityChannelsPrefix(communityId)));
    }
  }
  await Promise.all(tasks);
}
