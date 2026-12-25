import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "./config/logger.js";
import { createPushNotifier } from "./lib/push-notifications.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createPushNotifier", () => {
  it("filters out muted conversation members in SQL when conversationId is provided", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"));

    await notifier.notifyUsers(["u-1", "u-2", "u-1"], {
      title: "Alice",
      body: "Hello",
      channelId: "nodus_messages",
      conversationId: "00000000-0000-0000-0000-000000000010",
      data: { type: "message", messageId: "m-1" },
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("muted_until > NOW()");
    expect(params).toEqual([
      ["u-1", "u-2"],
      "00000000-0000-0000-0000-000000000010",
    ]);
  });

  it("detects group conversations via getConversationPushMeta", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ type: "group", title: "College Squad" }],
    });
    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"));

    const meta = await notifier.getConversationPushMeta("conv-1");
    expect(meta).toEqual({ isGroup: true, title: "College Squad" });
  });

  it("deactivates DeviceNotRegistered Expo push tokens and retries transient 503", async () => {
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT")) {
        return {
          rows: [
            { id: "tok-1", provider: "expo", token: "ExponentPushToken[dead123]" },
          ],
        };
      }
      return { rows: [] };
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("transient", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ status: "error", details: { error: "DeviceNotRegistered" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"));

    await notifier.notifyUsers(["u-1"], {
      title: "Alice",
      body: "Hey",
      channelId: "nodus_messages",
      data: { type: "message", messageId: "m-2" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledWith(
      "UPDATE public.push_tokens SET enabled = false WHERE id = ANY($1::uuid[])",
      [["tok-1"]]
    );
  });
});
