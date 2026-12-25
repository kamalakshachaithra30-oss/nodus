import { computeRetryDelayMs, isPermanentSyncError } from "@nodus/protocol";
import type {
  MessageRecord,
  SyncMessageResultItem,
} from "@nodus/shared-types";
import { mobileApiRequest, MobileApiError } from "./api-client";
import {
  getDueOutboxItems,
  getSyncCheckpoint,
  markOutboxRetry,
  pruneDisposableCache,
  removeOutboxItem,
  setLastSyncedAt,
  setSyncCheckpoint,
  updateMessageStatus,
  upsertMessage,
} from "./db/sqlite";

const activeFlushes = new Map<string, Promise<MobileFlushSummary>>();
const MAX_AUTO_ATTEMPTS = 6;

export interface MobileFlushSummary {
  attempted: number;
  stored: number;
  duplicates: number;
  failedPermanent: number;
  retriedLater: number;
  updatedMessages: MessageRecord[];
}

/**
 * Single-flight mobile outbox synchronization engine.
 * Matches the exact `/api/v1/messages/sync` contract:
 *   POST -> { results: SyncMessageResultItem[], serverTime }
 *     where each item has `status: "stored" | "duplicate" | "rejected"`
 *   GET  -> { messages, serverTime, nextSeq, hasMore }
 */
export async function flushMobileOutbox(
  ownerUserId: string,
  accessToken: string,
  deviceId: string
): Promise<MobileFlushSummary> {
  const existing = activeFlushes.get(ownerUserId);
  if (existing) return existing;

  const task = (async (): Promise<MobileFlushSummary> => {
    const due = await getDueOutboxItems(ownerUserId);
    const summary: MobileFlushSummary = {
      attempted: due.length,
      stored: 0,
      duplicates: 0,
      failedPermanent: 0,
      retriedLater: 0,
      updatedMessages: [],
    };
    if (due.length === 0) return summary;

    for (const item of due) {
      const updated = await updateMessageStatus(ownerUserId, item.clientMsgId, "syncing", null);
      if (updated) summary.updatedMessages.push(updated);
    }

    try {
      const resp = await mobileApiRequest<{
        results: SyncMessageResultItem[];
        serverTime: string;
      }>("/api/v1/messages/sync", {
        method: "POST",
        token: accessToken,
        deviceId,
        timeoutMs: 25_000,
        body: {
          messages: due.map((item) => ({
            conversationId: item.conversationId,
            clientMsgId: item.clientMsgId,
            messageType: "text",
            body: item.body,
            originTransport: item.originTransport,
            replyToId: item.replyToId ?? undefined,
            clientCreatedAt: item.clientCreatedAt,
          })),
        },
      });

      const resultMap = new Map(resp.results.map((r) => [r.clientMsgId, r]));

      for (const item of due) {
        const r = resultMap.get(item.clientMsgId);
        if (!r) {
          const attempts = item.attemptCount + 1;
          await markOutboxRetry(
            ownerUserId,
            item.clientMsgId,
            attempts,
            Date.now() + computeRetryDelayMs(attempts - 1),
            "Server omitted acknowledgement.",
            false
          );
          const u = await updateMessageStatus(
            ownerUserId,
            item.clientMsgId,
            "waiting_connection",
            "Server omitted acknowledgement."
          );
          if (u) summary.updatedMessages.push(u);
          summary.retriedLater += 1;
          continue;
        }

        if ((r.status === "stored" || r.status === "duplicate") && r.message) {
          await upsertMessage(ownerUserId, r.message);
          await removeOutboxItem(ownerUserId, item.clientMsgId);
          summary.updatedMessages.push(r.message);
          if (r.status === "stored") summary.stored += 1;
          else summary.duplicates += 1;
        } else {
          const errCode = r.error?.code ?? "REJECTED";
          const errMessage = r.error?.message ?? "Server rejected message.";
          const attempts = item.attemptCount + 1;
          const permanent =
            Boolean(r.error?.permanent) ||
            isPermanentSyncError(400, errCode) ||
            attempts >= MAX_AUTO_ATTEMPTS;

          await markOutboxRetry(
            ownerUserId,
            item.clientMsgId,
            attempts,
            Date.now() + computeRetryDelayMs(attempts - 1),
            errMessage,
            permanent
          );
          const u = await updateMessageStatus(
            ownerUserId,
            item.clientMsgId,
            permanent ? "failed" : "waiting_connection",
            errMessage
          );
          if (u) summary.updatedMessages.push(u);
          if (permanent) summary.failedPermanent += 1;
          else summary.retriedLater += 1;
        }
      }

      if (resp.serverTime) {
        await setLastSyncedAt(ownerUserId, resp.serverTime);
      }
      return summary;
    } catch (err) {
      const status = err instanceof MobileApiError ? err.status : 0;
      const code = err instanceof MobileApiError ? err.code : undefined;
      const message = err instanceof Error ? err.message : "Network unavailable";
      const permanent = status > 0 && isPermanentSyncError(status, code);
      for (const item of due) {
        const attempts = item.attemptCount + 1;
        const isPerm = permanent || attempts >= MAX_AUTO_ATTEMPTS;
        await markOutboxRetry(
          ownerUserId,
          item.clientMsgId,
          attempts,
          Date.now() + computeRetryDelayMs(attempts - 1),
          message,
          isPerm
        );
        const u = await updateMessageStatus(
          ownerUserId,
          item.clientMsgId,
          isPerm ? "failed" : "waiting_connection",
          message
        );
        if (u) summary.updatedMessages.push(u);
        if (isPerm) summary.failedPermanent += 1;
        else summary.retriedLater += 1;
      }
      return summary;
    }
  })();

  activeFlushes.set(ownerUserId, task);
  try {
    return await task;
  } finally {
    activeFlushes.delete(ownerUserId);
  }
}

export async function pullDeltaMessages(
  ownerUserId: string,
  accessToken: string,
  deviceId: string
): Promise<MessageRecord[]> {
  let sinceSeq = await getSyncCheckpoint(ownerUserId, "last_server_seq");
  const merged: MessageRecord[] = [];
  let hasMore = true;
  let pages = 0;

  while (hasMore && pages < 10) {
    pages += 1;
    const resp = await mobileApiRequest<{
      messages: MessageRecord[];
      serverTime: string;
      nextSeq: number;
      hasMore: boolean;
    }>(`/api/v1/messages/sync?sinceSeq=${sinceSeq}&limit=100`, {
      method: "GET",
      token: accessToken,
      deviceId,
      timeoutMs: 25_000,
    });

    for (const msg of resp.messages) {
      await upsertMessage(ownerUserId, msg);
      merged.push(msg);
    }

    const nextSeq = typeof resp.nextSeq === "number" ? resp.nextSeq : sinceSeq;
    if (nextSeq > sinceSeq) {
      sinceSeq = nextSeq;
      await setSyncCheckpoint(ownerUserId, "last_server_seq", sinceSeq);
    }
    if (resp.serverTime) {
      await setLastSyncedAt(ownerUserId, resp.serverTime);
    }
    hasMore = Boolean(resp.hasMore) && resp.messages.length > 0;
  }

  await pruneDisposableCache(ownerUserId).catch(() => {});
  return merged;
}
