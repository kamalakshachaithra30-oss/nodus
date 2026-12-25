import * as FileSystem from "expo-file-system";
import type { GroupMemberRecord, GroupRecord, GroupRole, MessageRecord } from "@nodus/shared-types";

export interface PendingPollVote {
  id: string;
  pollId: string;
  groupId: string;
  optionIds: string[];
  queuedAt: string;
}

export interface PendingEventRsvp {
  id: string;
  eventId: string;
  groupId: string;
  status: "going" | "maybe" | "declined";
  queuedAt: string;
}

const ROLE_ORDER: Record<GroupRole, number> = {
  owner: 0,
  admin: 1,
  moderator: 2,
  member: 3,
  restricted: 4,
};

export function sortMembersByRole(members: GroupMemberRecord[]): GroupMemberRecord[] {
  return [...members].sort((a, b) => {
    const ra = ROLE_ORDER[a.role] ?? 9;
    const rb = ROLE_ORDER[b.role] ?? 9;
    if (ra !== rb) return ra - rb;
    return a.displayName.localeCompare(b.displayName);
  });
}

/**
 * Mirrors backend RBAC rules to determine whether `actorRole` may manage `targetRole`.
 * NOTE: The backend always enforces these rules authoritatively.
 */
export function canActOnMember(
  actorRole: GroupRole | null,
  targetRole: GroupRole,
  isSelf: boolean
): boolean {
  if (!actorRole || isSelf || targetRole === "owner") return false;
  if (actorRole === "owner") return true;
  if (actorRole === "admin") return targetRole !== "admin";
  if (actorRole === "moderator") return targetRole === "member" || targetRole === "restricted";
  return false;
}

export function extractInviteToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match = trimmed.match(/[?&]token=([^&\s]+)/i);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return trimmed;
}

export interface SharedLinkItem {
  id: string;
  url: string;
  messageId: string;
  senderId: string;
  createdAt: string;
}

const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;

export function extractSharedLinks(messages: MessageRecord[]): SharedLinkItem[] {
  const seen = new Set<string>();
  const out: SharedLinkItem[] = [];
  for (const m of messages) {
    if (m.deletedForAllAt || !m.body) continue;
    const matches = m.body.match(URL_REGEX);
    if (!matches) continue;
    for (const raw of matches) {
      const cleaned = raw.replace(/[.,;!?]+$/, "");
      const key = `${m.id}:${cleaned}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: key,
        url: cleaned,
        messageId: m.id,
        senderId: m.senderId,
        createdAt: m.clientCreatedAt,
      });
    }
  }
  return out;
}

const CACHE_DIR = `${FileSystem.cacheDirectory ?? ""}groups/`;

function safeFile(name: string): string {
  return `${CACHE_DIR}${name.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
}

async function ensureDir(): Promise<boolean> {
  if (!FileSystem.cacheDirectory) return false;
  try {
    const info = await FileSystem.getInfoAsync(CACHE_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
    }
    return true;
  } catch {
    return false;
  }
}

export async function saveCachedGroups(userId: string, groups: GroupRecord[]): Promise<void> {
  if (!(await ensureDir())) return;
  try {
    await FileSystem.writeAsStringAsync(safeFile(`list_${userId}`), JSON.stringify(groups));
  } catch {
    // Non-fatal
  }
}

export async function loadCachedGroups(userId: string): Promise<GroupRecord[]> {
  if (!(await ensureDir())) return [];
  try {
    const path = safeFile(`list_${userId}`);
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as GroupRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function readJsonArray<T>(key: string): Promise<T[]> {
  if (!(await ensureDir())) return [];
  try {
    const path = safeFile(key);
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeJsonArray<T>(key: string, items: T[]): Promise<void> {
  if (!(await ensureDir())) return;
  try {
    await FileSystem.writeAsStringAsync(safeFile(key), JSON.stringify(items));
  } catch {
    // Non-fatal
  }
}

export async function enqueuePendingPollVote(
  userId: string,
  entry: Omit<PendingPollVote, "id" | "queuedAt">
): Promise<void> {
  const key = `votes_${userId}`;
  const list = await readJsonArray<PendingPollVote>(key);
  const filtered = list.filter((v) => v.pollId !== entry.pollId);
  filtered.push({
    ...entry,
    id: `${entry.pollId}:${Date.now()}`,
    queuedAt: new Date().toISOString(),
  });
  await writeJsonArray(key, filtered);
}

export async function loadPendingPollVotes(userId: string): Promise<PendingPollVote[]> {
  return readJsonArray<PendingPollVote>(`votes_${userId}`);
}

export async function removePendingPollVote(userId: string, pollId: string): Promise<void> {
  const key = `votes_${userId}`;
  const list = await readJsonArray<PendingPollVote>(key);
  await writeJsonArray(key, list.filter((v) => v.pollId !== pollId));
}

export async function enqueuePendingEventRsvp(
  userId: string,
  entry: Omit<PendingEventRsvp, "id" | "queuedAt">
): Promise<void> {
  const key = `rsvps_${userId}`;
  const list = await readJsonArray<PendingEventRsvp>(key);
  const filtered = list.filter((r) => r.eventId !== entry.eventId);
  filtered.push({
    ...entry,
    id: `${entry.eventId}:${Date.now()}`,
    queuedAt: new Date().toISOString(),
  });
  await writeJsonArray(key, filtered);
}

export async function loadPendingEventRsvps(userId: string): Promise<PendingEventRsvp[]> {
  return readJsonArray<PendingEventRsvp>(`rsvps_${userId}`);
}

export async function removePendingEventRsvp(userId: string, eventId: string): Promise<void> {
  const key = `rsvps_${userId}`;
  const list = await readJsonArray<PendingEventRsvp>(key);
  await writeJsonArray(key, list.filter((r) => r.eventId !== eventId));
}
