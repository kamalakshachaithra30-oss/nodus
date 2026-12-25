import type { MessageRecord } from "@nodus/shared-types";

export type ChatTimelineRow =
  | { kind: "date"; key: string; label: string }
  | { kind: "unread_divider"; key: string; count: number }
  | {
      kind: "message";
      key: string;
      message: MessageRecord;
      isGroupedWithPrev: boolean;
      isGroupedWithNext: boolean;
    };

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatDateSeparatorLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (dayDiff === 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  return date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

function isSameMinuteGroup(a: MessageRecord, b: MessageRecord): boolean {
  if (a.senderId !== b.senderId) return false;
  if (a.deletedForAllAt || b.deletedForAllAt) return false;
  const da = new Date(a.clientCreatedAt);
  const db = new Date(b.clientCreatedAt);
  if (startOfDay(da) !== startOfDay(db)) return false;
  return Math.abs(db.getTime() - da.getTime()) <= 5 * 60_000;
}

/**
 * Transforms a chronologically ordered list of messages into virtualized list rows
 * with date separators, an optional one-shot unread divider, and consecutive
 * sender grouping flags.
 */
export function buildTimelineRows(
  messages: MessageRecord[],
  opts?: {
    firstUnreadMessageId?: string | null;
    unreadCount?: number;
    now?: Date;
  }
): ChatTimelineRow[] {
  const rows: ChatTimelineRow[] = [];
  const now = opts?.now ?? new Date();
  let lastDayKey = "";
  let insertedUnread = false;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    const prev = i > 0 ? messages[i - 1] : null;
    const next = i < messages.length - 1 ? messages[i + 1] : null;

    const d = new Date(msg.clientCreatedAt);
    const dayKey = Number.isNaN(d.getTime())
      ? "unknown"
      : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      rows.push({
        kind: "date",
        key: `date:${dayKey}`,
        label: formatDateSeparatorLabel(msg.clientCreatedAt, now),
      });
    }

    if (
      !insertedUnread &&
      opts?.firstUnreadMessageId &&
      (msg.id === opts.firstUnreadMessageId || msg.clientMsgId === opts.firstUnreadMessageId)
    ) {
      insertedUnread = true;
      rows.push({
        kind: "unread_divider",
        key: `unread:${msg.id}`,
        count: opts.unreadCount ?? 1,
      });
    }

    rows.push({
      kind: "message",
      key: msg.clientMsgId,
      message: msg,
      isGroupedWithPrev: Boolean(prev && !insertedUnread ? isSameMinuteGroup(prev, msg) : prev && msg.id !== opts?.firstUnreadMessageId && isSameMinuteGroup(prev, msg)),
      isGroupedWithNext: Boolean(
        next &&
          next.id !== opts?.firstUnreadMessageId &&
          isSameMinuteGroup(msg, next)
      ),
    });
  }

  return rows;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const q = query.trim();
  if (!q || !text) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let idx = lower.indexOf(qLower, cursor);
  while (idx !== -1) {
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), match: false });
    }
    segments.push({ text: text.slice(idx, idx + q.length), match: true });
    cursor = idx + q.length;
    idx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
