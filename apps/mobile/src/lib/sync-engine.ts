import { computeRetryDelayMs, isPermanentSyncError } from "@nodus/protocol";
import type { MessageRecord } from "@nodus/shared-types";
import { mobileApiRequest, MobileApiError } from "./api-client";
import {
  getDueOutboxItems,
  getSyncCheckpoint,
  markOutboxRetry,
  removeOutboxItem,
  setSyncCheckpoint,
  upsertMessage,
} from "./db/sqlite";

const activeFlushes = new Map<string, Promise<number>>();

/**
 * Single-flight mobile outbox synchronization engine.
 * Reuses the exact `/api/v1/messages/sync` idempotent endpoints as Phase 3 Web.
 */
export async function flushMobileOutbox(
  ownerUserId: string,
  accessToken: string,
  deviceId: string
): Promise<number> {
  const existing = activeFlushes.get(ownerUserId);
  if (existing) return existing;

  const task = (async () => {
    const due = await getDueOutboxItems(ownerUserId);
    if (due.length === 0) return 0;

    try {
      const resp = await mobileApiRequest<{
        results: Array<{
          clientMsgId: string;
          ok: boolean;
          message?: MessageRecord;
          error?: { code: string; message: string; status: number };
        }>;
      }>("/api/v1/messages/sync", {
        method: "POST",
        token: accessToken,
        deviceId,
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

      let synced = 0;
      for (const r of resp.results) {
        if (r.ok && r.message) {
          await upsertMessage(ownerUserId, r.message);
          await removeOutboxItem(ownerUserId, r.clientMsgId);
          synced += 1;
        } else if (r.error) {
          const item = due.find((d) => d.clientMsgId === r.clientMsgId);
          const attempts = (item?.attemptCount ?? 0) + 1;
          const permanent = isPermanentSyncError(r.error.status, r.error.code) || attempts >= 6;
          await markOutboxRetry(
            ownerUserId,
            r.clientMsgId,
            attempts,
            Date.now() + computeRetryDelayMs(attempts),
            r.error.message,
            permanent
          );
        }
      }
      return synced;
    } catch (err) {
      const status = err instanceof MobileApiError ? err.status : 0;
      const code = err instanceof MobileApiError ? err.code : undefined;
      const message = err instanceof Error ? err.message : "Network unavailable";
      const permanent = status > 0 && isPermanentSyncError(status, code);
      for (const item of due) {
        const attempts = item.attemptCount + 1;
        await markOutboxRetry(
          ownerUserId,
          item.clientMsgId,
          attempts,
          Date.now() + computeRetryDelayMs(attempts),
          message,
          permanent
        );
      }
      return 0;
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
  const sinceSeq = await getSyncCheckpoint(ownerUserId, "last_server_seq");
  const resp = await mobileApiRequest<{
    messages: MessageRecord[];
    latestSeq: number;
  }>(`/api/v1/messages/sync?sinceSeq=${sinceSeq}&limit=100`, {
    method: "GET",
    token: accessToken,
    deviceId,
  });

  for (const msg of resp.messages) {
    await upsertMessage(ownerUserId, msg);
  }
  if (resp.latestSeq > sinceSeq) {
    await setSyncCheckpoint(ownerUserId, "last_server_seq", resp.latestSeq);
  }
  return resp.messages;
}
