import type { ConversationSummary } from "@nodus/shared-types";

export type InboxFilter = "all" | "unread" | "favorites" | "groups" | "archived";

/**
 * Deduplicates by `id` and enforces deterministic WhatsApp-style ordering:
 *   1. Pinned conversations first (newest activity first)
 *   2. Remaining conversations ordered by latest activity descending
 */
export function sortAndDedupeConversations(
  items: ConversationSummary[]
): ConversationSummary[] {
  const map = new Map<string, ConversationSummary>();
  for (const c of items) {
    const prev = map.get(c.id);
    if (!prev || new Date(c.lastMessageAt).getTime() >= new Date(prev.lastMessageAt).getTime()) {
      map.set(c.id, c);
    }
  }
  return [...map.values()].sort((a, b) => {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
      return a.isPinned ? -1 : 1;
    }
    const ta = new Date(a.lastMessage?.createdAt ?? a.lastMessageAt).getTime() || 0;
    const tb = new Date(b.lastMessage?.createdAt ?? b.lastMessageAt).getTime() || 0;
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
}

export function filterConversations(params: {
  conversations: ConversationSummary[];
  filter: InboxFilter;
  favoriteIds: Set<string>;
  query: string;
  drafts: Record<string, string>;
}): ConversationSummary[] {
  const q = params.query.trim().toLowerCase();
  const ordered = sortAndDedupeConversations(params.conversations);
  return ordered.filter((c) => {
    if (params.filter === "archived") {
      if (!c.isArchived) return false;
    } else if (c.isArchived && !q) {
      return false;
    }

    if (params.filter === "unread" && c.unreadCount <= 0 && !c.isMarkedUnread) {
      return false;
    }
    if (params.filter === "favorites" && !params.favoriteIds.has(c.id)) {
      return false;
    }
    if (params.filter === "groups" && c.type !== "group" && c.type !== "channel") {
      return false;
    }

    if (!q) return true;
    const title = (c.title ?? "").toLowerCase();
    const peerName = (c.peer?.displayName ?? "").toLowerCase();
    const username = (c.peer?.username ?? "").toLowerCase();
    const preview = (c.lastMessage?.body ?? "").toLowerCase();
    const draft = (params.drafts[c.id] ?? "").toLowerCase();
    return (
      title.includes(q) ||
      peerName.includes(q) ||
      username.includes(q) ||
      preview.includes(q) ||
      draft.includes(q)
    );
  });
}
