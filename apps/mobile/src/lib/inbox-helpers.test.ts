import { describe, expect, it } from "vitest";
import type { ConversationSummary } from "@nodus/shared-types";
import { filterConversations, sortAndDedupeConversations } from "./inbox-helpers";

function mkConv(
  id: string,
  overrides: Partial<ConversationSummary> = {}
): ConversationSummary {
  return {
    id,
    type: "direct",
    title: null,
    description: null,
    avatarUrl: null,
    isE2ee: false,
    workspaceEnabled: true,
    unreadCount: 0,
    isArchived: false,
    isPinned: false,
    isMarkedUnread: false,
    mutedUntil: null,
    draftText: null,
    clearedBeforeAt: null,
    lastMessageAt: "2026-12-25T10:00:00.000Z",
    lastMessage: null,
    peer: {
      id: `u-${id}`,
      username: `user_${id}`,
      displayName: `User ${id}`,
      bio: "",
      statusText: "",
      avatarUrl: null,
      lastSeenAt: null,
      isOnline: false,
      isBlockedByMe: false,
      hasBlockedMe: false,
    },
    ...overrides,
  };
}

describe("inbox-helpers", () => {
  it("deduplicates by id and places pinned conversations above normal ones", () => {
    const sorted = sortAndDedupeConversations([
      mkConv("c1", { lastMessageAt: "2026-12-25T12:00:00.000Z" }),
      mkConv("c2", { isPinned: true, lastMessageAt: "2026-12-24T09:00:00.000Z" }),
      mkConv("c1", { lastMessageAt: "2026-12-25T13:00:00.000Z" }),
    ]);
    expect(sorted).toHaveLength(2);
    expect(sorted[0]?.id).toBe("c2");
    expect(sorted[1]?.id).toBe("c1");
    expect(sorted[1]?.lastMessageAt).toBe("2026-12-25T13:00:00.000Z");
  });

  it("filters All, Unread, Favorites, Groups, and Archived accurately", () => {
    const list = [
      mkConv("d1", { unreadCount: 2 }),
      mkConv("d2", { isMarkedUnread: true }),
      mkConv("g1", { type: "group", title: "College Squad" }),
      mkConv("a1", { isArchived: true }),
    ];
    const favs = new Set(["g1"]);
    const all = filterConversations({ conversations: list, filter: "all", favoriteIds: favs, query: "", drafts: {} });
    expect(all.map((c) => c.id).sort()).toEqual(["d1", "d2", "g1"]);

    const unread = filterConversations({ conversations: list, filter: "unread", favoriteIds: favs, query: "", drafts: {} });
    expect(unread.map((c) => c.id).sort()).toEqual(["d1", "d2"]);

    const favorites = filterConversations({ conversations: list, filter: "favorites", favoriteIds: favs, query: "", drafts: {} });
    expect(favorites.map((c) => c.id)).toEqual(["g1"]);

    const groups = filterConversations({ conversations: list, filter: "groups", favoriteIds: favs, query: "", drafts: {} });
    expect(groups.map((c) => c.id)).toEqual(["g1"]);

    const archived = filterConversations({ conversations: list, filter: "archived", favoriteIds: favs, query: "", drafts: {} });
    expect(archived.map((c) => c.id)).toEqual(["a1"]);
  });

  it("searches offline across draft text and group titles", () => {
    const list = [mkConv("d1"), mkConv("g1", { type: "group", title: "Hackathon" })];
    const byDraft = filterConversations({
      conversations: list,
      filter: "all",
      favoriteIds: new Set(),
      query: "college",
      drafts: { d1: "I will reach college at 9" },
    });
    expect(byDraft.map((c) => c.id)).toEqual(["d1"]);

    const byGroup = filterConversations({
      conversations: list,
      filter: "all",
      favoriteIds: new Set(),
      query: "hack",
      drafts: {},
    });
    expect(byGroup.map((c) => c.id)).toEqual(["g1"]);
  });
});
