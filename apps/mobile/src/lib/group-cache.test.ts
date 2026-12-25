import { describe, expect, it, vi } from "vitest";
import type { GroupMemberRecord, MessageRecord } from "@nodus/shared-types";

vi.mock("expo-file-system", () => ({
  cacheDirectory: null,
  getInfoAsync: async () => ({ exists: false }),
  makeDirectoryAsync: async () => undefined,
  writeAsStringAsync: async () => undefined,
  readAsStringAsync: async () => "[]",
}));

import {
  canActOnMember,
  extractInviteToken,
  extractSharedLinks,
  sortMembersByRole,
} from "./group-cache";

describe("group-cache helpers", () => {
  it("enforces role hierarchy accurately", () => {
    expect(canActOnMember("owner", "admin", false)).toBe(true);
    expect(canActOnMember("owner", "owner", true)).toBe(false);
    expect(canActOnMember("admin", "admin", false)).toBe(false);
    expect(canActOnMember("admin", "moderator", false)).toBe(true);
    expect(canActOnMember("moderator", "admin", false)).toBe(false);
    expect(canActOnMember("moderator", "member", false)).toBe(true);
    expect(canActOnMember("member", "member", false)).toBe(false);
  });

  it("sorts members owner -> admin -> moderator -> member -> restricted", () => {
    const mk = (id: string, role: GroupMemberRecord["role"]): GroupMemberRecord => ({
      userId: id,
      username: id,
      displayName: id,
      avatarUrl: null,
      role,
      restrictionReason: null,
      joinedAt: "2026-12-25T10:00:00.000Z",
    });
    const sorted = sortMembersByRole([
      mk("r1", "restricted"),
      mk("m1", "member"),
      mk("mod1", "moderator"),
      mk("o1", "owner"),
      mk("a1", "admin"),
    ]);
    expect(sorted.map((m) => m.userId)).toEqual(["o1", "a1", "mod1", "m1", "r1"]);
  });

  it("extracts raw invite tokens from deep links and shared links from messages", () => {
    expect(extractInviteToken("nodus://group/join?token=abc_123%2Bxyz")).toBe("abc_123+xyz");
    expect(extractInviteToken("  inv_plain_token  ")).toBe("inv_plain_token");

    const msgs = [
      {
        id: "m1",
        conversationId: "c1",
        senderId: "u1",
        body: "Check https://nodus-sandy.vercel.app/home. Also https://example.com/docs",
        deletedForAllAt: null,
        clientCreatedAt: "2026-12-25T10:00:00.000Z",
      },
      {
        id: "m2",
        conversationId: "c1",
        senderId: "u2",
        body: "https://deleted.example.com",
        deletedForAllAt: "2026-12-25T10:05:00.000Z",
        clientCreatedAt: "2026-12-25T10:01:00.000Z",
      },
    ] as unknown as MessageRecord[];

    const links = extractSharedLinks(msgs);
    expect(links.map((l) => l.url)).toEqual([
      "https://nodus-sandy.vercel.app/home",
      "https://example.com/docs",
    ]);
  });
});
