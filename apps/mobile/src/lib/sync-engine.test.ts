import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageRecord } from "@nodus/shared-types";

const mockApi = vi.fn();
const mockGetDue = vi.fn();
const mockUpsert = vi.fn();
const mockRemove = vi.fn();
const mockMarkRetry = vi.fn();
const mockUpdateStatus = vi.fn();
const mockGetCheckpoint = vi.fn();
const mockSetCheckpoint = vi.fn();
const mockSetLastSynced = vi.fn();
const mockPrune = vi.fn();
const mockEnqueueAck = vi.fn();
const mockGetDueAcks = vi.fn();
const mockRemoveAcks = vi.fn();
const mockRetryAcks = vi.fn();

vi.mock("./api-client", () => ({
  mobileApiRequest: (...args: unknown[]) => mockApi(...args),
  MobileApiError: class MobileApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string
    ) {
      super(message);
    }
  },
}));

vi.mock("./db/sqlite", () => ({
  getDueOutboxItems: (...args: unknown[]) => mockGetDue(...args),
  upsertMessage: (...args: unknown[]) => mockUpsert(...args),
  removeOutboxItem: (...args: unknown[]) => mockRemove(...args),
  markOutboxRetry: (...args: unknown[]) => mockMarkRetry(...args),
  updateMessageStatus: (...args: unknown[]) => mockUpdateStatus(...args),
  getSyncCheckpoint: (...args: unknown[]) => mockGetCheckpoint(...args),
  setSyncCheckpoint: (...args: unknown[]) => mockSetCheckpoint(...args),
  setLastSyncedAt: (...args: unknown[]) => mockSetLastSynced(...args),
  pruneDisposableCache: (...args: unknown[]) => mockPrune(...args),
  enqueuePendingDeliveryAck: (...args: unknown[]) => mockEnqueueAck(...args),
  getDuePendingDeliveryAcks: (...args: unknown[]) => mockGetDueAcks(...args),
  removePendingDeliveryAcks: (...args: unknown[]) => mockRemoveAcks(...args),
  markPendingDeliveryAckRetry: (...args: unknown[]) => mockRetryAcks(...args),
}));

import { flushMobileOutbox, pullDeltaMessages } from "./sync-engine";

function sampleMsg(id: string, clientMsgId: string, body: string): MessageRecord {
  return {
    id,
    clientMsgId,
    conversationId: "conv-1",
    senderId: "user-1",
    senderDeviceId: "dev-1",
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
    clientCreatedAt: "2026-12-25T10:00:00.000Z",
    createdAt: "2026-12-25T10:00:00.000Z",
    reactions: [],
    deliveryStatus: "server_stored",
  };
}

describe("mobile sync-engine backend contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateStatus.mockResolvedValue(null);
    mockPrune.mockResolvedValue(undefined);
    mockEnqueueAck.mockResolvedValue(undefined);
    mockGetDueAcks.mockResolvedValue([]);
    mockRemoveAcks.mockResolvedValue(undefined);
    mockRetryAcks.mockResolvedValue(undefined);
  });

  it("handles status: stored, duplicate, and rejected accurately", async () => {
    mockGetDue.mockResolvedValue([
      {
        ownerUserId: "user-1",
        clientMsgId: "c1",
        conversationId: "conv-1",
        body: "hi",
        replyToId: null,
        originTransport: "cloud",
        clientCreatedAt: "2026-12-25T10:00:00.000Z",
        attemptCount: 0,
        nextRetryAtMs: 0,
        status: "queued",
        lastError: null,
      },
      {
        ownerUserId: "user-1",
        clientMsgId: "c2",
        conversationId: "conv-1",
        body: "dup",
        replyToId: null,
        originTransport: "cloud",
        clientCreatedAt: "2026-12-25T10:00:01.000Z",
        attemptCount: 0,
        nextRetryAtMs: 0,
        status: "queued",
        lastError: null,
      },
      {
        ownerUserId: "user-1",
        clientMsgId: "c3",
        conversationId: "conv-1",
        body: "blocked",
        replyToId: null,
        originTransport: "cloud",
        clientCreatedAt: "2026-12-25T10:00:02.000Z",
        attemptCount: 0,
        nextRetryAtMs: 0,
        status: "queued",
        lastError: null,
      },
    ]);

    mockApi.mockResolvedValue({
      serverTime: "2026-12-25T10:00:05.000Z",
      results: [
        { clientMsgId: "c1", conversationId: "conv-1", status: "stored", message: sampleMsg("s1", "c1", "hi") },
        { clientMsgId: "c2", conversationId: "conv-1", status: "duplicate", message: sampleMsg("s2", "c2", "dup") },
        {
          clientMsgId: "c3",
          conversationId: "conv-1",
          status: "rejected",
          error: { code: "FORBIDDEN", message: "Blocked", permanent: true },
        },
      ],
    });

    const summary = await flushMobileOutbox("user-1", "tok", "dev-1");
    expect(summary.stored).toBe(1);
    expect(summary.duplicates).toBe(1);
    expect(summary.failedPermanent).toBe(1);
    expect(mockRemove).toHaveBeenCalledWith("user-1", "c1");
    expect(mockRemove).toHaveBeenCalledWith("user-1", "c2");
    expect(mockMarkRetry).toHaveBeenCalledWith(
      "user-1",
      "c3",
      1,
      expect.any(Number),
      "Blocked",
      true
    );
    expect(mockSetLastSynced).toHaveBeenCalledWith("user-1", "2026-12-25T10:00:05.000Z");
  });

  it("paginates delta pulls using nextSeq and hasMore", async () => {
    mockGetCheckpoint.mockResolvedValue(5);
    mockApi
      .mockResolvedValueOnce({
        messages: [sampleMsg("s6", "c6", "six")],
        serverTime: "2026-12-25T10:01:00.000Z",
        nextSeq: 6,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        messages: [sampleMsg("s7", "c7", "seven")],
        serverTime: "2026-12-25T10:02:00.000Z",
        nextSeq: 7,
        hasMore: false,
      });

    const merged = await pullDeltaMessages("user-1", "tok", "dev-1");
    expect(merged).toHaveLength(2);
    expect(mockSetCheckpoint).toHaveBeenNthCalledWith(1, "user-1", "last_server_seq", 6);
    expect(mockSetCheckpoint).toHaveBeenNthCalledWith(2, "user-1", "last_server_seq", 7);
    expect(mockPrune).toHaveBeenCalledWith("user-1");
    // Own outgoing messages must NEVER generate recipient delivery ACKs
    expect(mockEnqueueAck).not.toHaveBeenCalled();
  });

  it("enqueues and flushes delivery ACKs only for incoming messages after delta sync", async () => {
    const incoming: MessageRecord = { ...sampleMsg("s8", "c8", "from bob"), senderId: "user-2" };
    mockGetCheckpoint.mockResolvedValue(7);
    mockApi
      .mockResolvedValueOnce({
        messages: [incoming, sampleMsg("s9", "c9", "own msg")],
        serverTime: "2026-12-25T10:03:00.000Z",
        nextSeq: 9,
        hasMore: false,
      })
      .mockResolvedValueOnce({ acknowledgedIds: ["s8"], count: 1 });
    mockGetDueAcks.mockResolvedValueOnce([
      { messageId: "s8", transport: "cloud", attemptCount: 0 },
    ]);

    await pullDeltaMessages("user-1", "tok", "dev-1");
    expect(mockEnqueueAck).toHaveBeenCalledWith("user-1", ["s8"], "cloud");
    expect(mockApi).toHaveBeenCalledWith(
      "/api/v1/messages/delivered",
      expect.objectContaining({
        method: "POST",
        body: { messageIds: ["s8"], transport: "cloud" },
      })
    );
    expect(mockRemoveAcks).toHaveBeenCalledWith("user-1", ["s8"]);
  });
});
