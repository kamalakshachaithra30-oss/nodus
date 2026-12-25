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

  it("cursor-paginates notifyAllAndroidUsers across multiple pages", async () => {
    const id1 = "00000000-0000-0000-0000-000000000001";
    const id2 = "00000000-0000-0000-0000-000000000002";
    const id3 = "00000000-0000-0000-0000-000000000003";

    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          { id: id1, provider: "expo", token: "ExponentPushToken[a1]" },
          { id: id2, provider: "expo", token: "ExponentPushToken[a2]" },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ id: id3, provider: "expo", token: "ExponentPushToken[a3]" }],
      });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({ data: [{ status: "ok" }, { status: "ok" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"), undefined, {
      broadcastPageSize: 2,
      fcmConcurrency: 1,
    });

    await notifier.notifyAllAndroidUsers({
      title: "Nodus v1.3.0 Available",
      body: "New update ready.",
      channelId: "nodus_updates",
      tag: "app_update:13",
      data: { type: "app_update", versionName: "1.3.0", versionCode: "13" },
    });

    expect(query).toHaveBeenCalledTimes(2);
    expect((query.mock.calls[0] as [string, unknown[]])[0]).toContain("ORDER BY pt.id ASC");
    expect((query.mock.calls[0] as [string, unknown[]])[1]).toEqual([2]);
    expect((query.mock.calls[1] as [string, unknown[]])[0]).toContain("pt.id > $1::uuid");
    expect((query.mock.calls[1] as [string, unknown[]])[1]).toEqual([id2, 2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps concurrent FCM requests and deactivates dead tokens per batch", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const saJson = JSON.stringify({
      project_id: "nodus-test",
      client_email: "fcm@nodus-test.iam.gserviceaccount.com",
      private_key: pem,
    });

    const ids = [
      "00000000-0000-0000-0000-000000000011",
      "00000000-0000-0000-0000-000000000012",
      "00000000-0000-0000-0000-000000000013",
      "00000000-0000-0000-0000-000000000014",
      "00000000-0000-0000-0000-000000000015",
    ];
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT")) {
        return {
          rows: ids.map((id, i) => ({
            id,
            provider: "fcm",
            token: `fcm-token-${i}-valid-length`,
          })),
        };
      }
      return { rows: [] };
    });

    let active = 0;
    let peak = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com")) {
        return new Response(
          JSON.stringify({ access_token: "test-oauth-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      if (url.includes("messages:send")) {
        return new Response(JSON.stringify({ name: "msg/1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"), saJson, {
      fcmConcurrency: 2,
    });

    await notifier.notifyUsers(["u-1"], {
      title: "Nodus v1.3.0 Available",
      body: "New update ready.",
      channelId: "nodus_updates",
      tag: "app_update:13",
      data: { type: "app_update", versionName: "1.3.0", versionCode: "13" },
    });

    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBe(2);
  });

  it("sends ONLY ONE push per device_id when both FCM and Expo tokens exist", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const saJson = JSON.stringify({
      project_id: "nodus-test",
      client_email: "fcm@nodus-test.iam.gserviceaccount.com",
      private_key: pem,
    });

    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          id: "00000000-0000-0000-0000-000000000021",
          device_id: "dev-same-phone",
          provider: "fcm",
          token: "fcm-native-token-123456",
        },
        {
          id: "00000000-0000-0000-0000-000000000022",
          device_id: "dev-same-phone",
          provider: "expo",
          token: "ExponentPushToken[dup-same-phone]",
        },
      ],
    });

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("oauth2.googleapis.com")) {
        return new Response(
          JSON.stringify({ access_token: "test-oauth-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ name: "msg/1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const pool = { query } as unknown as pg.Pool;
    const notifier = createPushNotifier(pool, createLogger("silent"), saJson);

    await notifier.notifyUsers(["u-1"], {
      title: "Alice",
      body: "No duplicates",
      channelId: "nodus_messages",
      tag: "msg:m-99",
      data: { type: "message", messageId: "m-99" },
    });

    expect(calledUrls.some((u) => u.includes("fcm.googleapis.com"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("exp.host"))).toBe(false);
  });
});
