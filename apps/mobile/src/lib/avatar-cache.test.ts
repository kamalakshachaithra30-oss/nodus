import { describe, expect, it, vi } from "vitest";

vi.mock("expo-file-system", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: async () => ({ exists: false }),
  makeDirectoryAsync: async () => undefined,
  downloadAsync: async (_url: string, dest: string) => ({ status: 200, uri: dest }),
  deleteAsync: async () => undefined,
  readDirectoryAsync: async () => [],
}));

import { avatarCacheKey, getCachedAvatarUri, invalidateAvatarCache } from "./avatar-cache";

describe("avatar-cache", () => {
  it("generates stable deterministic cache keys", () => {
    const k1 = avatarCacheKey("https://example.com/a.jpg");
    const k2 = avatarCacheKey("https://example.com/a.jpg");
    const k3 = avatarCacheKey("https://example.com/b.jpg");
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it("ignores non-http URLs and supports invalidation", async () => {
    expect(await getCachedAvatarUri(null)).toBeNull();
    expect(await getCachedAvatarUri("file:///local.png")).toBeNull();
    const cached = await getCachedAvatarUri("https://example.com/pic.png");
    expect(cached).toContain("avatars/av_");
    await invalidateAvatarCache("https://example.com/pic.png");
  });
});
