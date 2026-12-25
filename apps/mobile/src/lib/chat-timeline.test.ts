import { describe, expect, it } from "vitest";
import type { MessageRecord } from "@nodus/shared-types";
import {
  buildTimelineRows,
  formatDateSeparatorLabel,
  splitHighlightSegments,
} from "./chat-timeline";

function mkMsg(id: string, senderId: string, clientCreatedAt: string, body: string): MessageRecord {
  return {
    id,
    clientMsgId: `c-${id}`,
    conversationId: "conv-1",
    senderId,
    senderDeviceId: "d1",
    messageType: "text",
    body,
    isEncrypted: false,
    originTransport: "cloud",
    replyToId: null,
    replyPreview: null,
    forwardedFromId: null,
    isPinned: false,
    isBookmarked: false,
    editedAt: null,
    deletedForAllAt: null,
    clientCreatedAt,
    createdAt: clientCreatedAt,
    reactions: [],
    deliveryStatus: "delivered",
  };
}

describe("chat-timeline helpers", () => {
  it("formats Today, Yesterday, and older date separators accurately", () => {
    const now = new Date(2026, 11, 25, 15, 0, 0);
    const todayIso = new Date(2026, 11, 25, 9, 0, 0).toISOString();
    const yesterdayIso = new Date(2026, 11, 24, 12, 0, 0).toISOString();
    const olderIso = new Date(2026, 11, 10, 10, 0, 0).toISOString();
    expect(formatDateSeparatorLabel(todayIso, now)).toBe("Today");
    expect(formatDateSeparatorLabel(yesterdayIso, now)).toBe("Yesterday");
    expect(formatDateSeparatorLabel(olderIso, now)).toContain("Dec");
  });

  it("groups consecutive sender messages and inserts one unread divider", () => {
    const now = new Date("2026-12-25T15:00:00.000Z");
    const rows = buildTimelineRows(
      [
        mkMsg("m1", "a", "2026-12-24T10:00:00.000Z", "hi"),
        mkMsg("m2", "a", "2026-12-24T10:02:00.000Z", "how are you"),
        mkMsg("m3", "b", "2026-12-25T11:00:00.000Z", "good!"),
        mkMsg("m4", "b", "2026-12-25T11:01:00.000Z", "you?"),
      ],
      { firstUnreadMessageId: "m3", unreadCount: 2, now }
    );

    expect(rows.filter((r) => r.kind === "date")).toHaveLength(2);
    expect(rows.filter((r) => r.kind === "unread_divider")).toHaveLength(1);
    const msgs = rows.filter((r) => r.kind === "message");
    expect(msgs[0]?.kind === "message" && msgs[0].isGroupedWithNext).toBe(true);
    expect(msgs[1]?.kind === "message" && msgs[1].isGroupedWithPrev).toBe(true);
    expect(msgs[2]?.kind === "message" && msgs[2].isGroupedWithPrev).toBe(false);
    expect(msgs[3]?.kind === "message" && msgs[3].isGroupedWithPrev).toBe(true);
  });

  it("splits search highlight segments case-insensitively", () => {
    const segs = splitHighlightSegments("Hello Nodus nodus world", "nodus");
    expect(segs.filter((s) => s.match)).toHaveLength(2);
    expect(segs.map((s) => s.text).join("")).toBe("Hello Nodus nodus world");
  });
});
