import type pg from "pg";
import { importPKCS8, SignJWT } from "jose";
import type { Logger } from "../config/logger.js";

// =============================================================================
// Unified Push Notification Dispatcher (Closed-App / Killed-App Delivery)
//
// Supports BOTH:
//   1. Direct Firebase Cloud Messaging HTTP v1 API (`provider = 'fcm'`)
//      when `FIREBASE_SERVICE_ACCOUNT_JSON` is set on Render (no EAS needed!).
//   2. Expo Push API (`provider = 'expo'`) for Expo push tokens.
//
// Zero extra dependencies — uses Node's built-in `fetch` + existing `jose`.
// Fail-open by design: push errors NEVER block or break message persistence.
// =============================================================================

const EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export interface PushPayload {
  title: string;
  body: string;
  channelId: "nodus_messages" | "nodus_groups" | "nodus_calls" | "nodus_updates";
  data: Record<string, string>;
  sound?: "default" | null;
  /** Conversation ID used to filter out muted members server-side before dispatching push. */
  conversationId?: string;
  /** Whether this push belongs to a group or channel conversation. */
  isGroup?: boolean;
  /** Stable dedup/collapse tag (e.g. "msg:<messageId>") so Android/iOS replace duplicates natively. */
  tag?: string;
  /** Conversation grouping key (e.g. conversationId) for APNs thread-id. */
  threadId?: string;
}

export interface ConversationPushMeta {
  isGroup: boolean;
  title: string | null;
}

export interface PushNotifier {
  notifyUsers(recipientUserIds: string[], payload: PushPayload): Promise<void>;
  notifyAllAndroidUsers(payload: PushPayload): Promise<void>;
  getSenderDisplayName(senderUserId: string): Promise<string>;
  getConversationPushMeta(conversationId: string): Promise<ConversationPushMeta>;
}

const DATA_ONLY_ANDROID_TYPES = new Set([
  "call_invite",
  "call_cancelled",
  "call_missed",
  "message",
]);

function isTransientStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 1
): Promise<Response> {
  let attempt = 0;
  while (true) {
    try {
      const resp = await fetch(url, init);
      if (!isTransientStatus(resp.status) || attempt >= maxRetries) {
        return resp;
      }
    } catch (err) {
      if (attempt >= maxRetries) throw err;
    }
    attempt += 1;
    await new Promise((r) => setTimeout(r, 400 * attempt));
  }
}

interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function parseServiceAccount(raw?: string): FirebaseServiceAccount | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FirebaseServiceAccount>;
    if (parsed.project_id && parsed.client_email && parsed.private_key) {
      return {
        project_id: parsed.project_id,
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, "\n"),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface PushNotifierOptions {
  /** Max concurrent FCM HTTP v1 requests per batch (default: 25). */
  fcmConcurrency?: number;
  /** Number of push token rows fetched per keyset page during broadcasts (default: 500). */
  broadcastPageSize?: number;
}

const DEFAULT_FCM_CONCURRENCY = 25;
const DEFAULT_BROADCAST_PAGE_SIZE = 500;

export function createPushNotifier(
  pool: pg.Pool | null,
  logger: Logger,
  firebaseServiceAccountJson?: string,
  options: PushNotifierOptions = {}
): PushNotifier {
  const fcmConcurrency = Math.max(1, Math.min(200, Math.floor(options.fcmConcurrency ?? DEFAULT_FCM_CONCURRENCY)));
  const broadcastPageSize = Math.max(1, Math.min(2000, Math.floor(options.broadcastPageSize ?? DEFAULT_BROADCAST_PAGE_SIZE)));
  const sa = parseServiceAccount(firebaseServiceAccountJson);
  let cachedGoogleToken: { token: string; expiresAtMs: number } | null = null;

  async function getFcmAccessToken(): Promise<string | null> {
    if (!sa) return null;
    if (cachedGoogleToken && Date.now() < cachedGoogleToken.expiresAtMs - 60_000) {
      return cachedGoogleToken.token;
    }
    const privateKey = await importPKCS8(sa.private_key, "RS256");
    const nowSec = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: FCM_SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(sa.client_email)
      .setSubject(sa.client_email)
      .setAudience(GOOGLE_TOKEN_ENDPOINT)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 3600)
      .sign(privateKey);

    const resp = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    });
    if (!resp.ok) {
      logger.warn({ status: resp.status }, "Failed to exchange Google OAuth2 token for FCM");
      return null;
    }
    const json = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    cachedGoogleToken = {
      token: json.access_token,
      expiresAtMs: Date.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  }

  async function sendFcmTokens(
    rows: Array<{ id: string; token: string }>,
    payload: PushPayload
  ): Promise<void> {
    if (!sa || rows.length === 0) return;
    const accessToken = await getFcmAccessToken();
    if (!accessToken) return;

    const url = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
    const msgType = payload.data.type ?? "";
    // Use high-priority DATA-ONLY FCM messages on Android for incoming calls,
    // call cancellations/missed alerts, and messages so `NodusFcmService` ALWAYS wakes
    // natively (even when JS is closed) to post grouped notifications, respect privacy
    // settings, trigger ConnectionService/full-screen call UI, cancel ringing alerts,
    // and send real zero-wake `/api/v1/messages/delivered` ACKs from Kotlin!
    const useDataOnlyAndroid = DATA_ONLY_ANDROID_TYPES.has(msgType);
    const dataPayload: Record<string, string> = {
      ...payload.data,
      title: payload.title,
      body: payload.body.slice(0, 140),
      channelId: payload.channelId,
      ...(payload.tag ? { tag: payload.tag } : {}),
    };

    const buildMessageBody = (token: string) =>
      useDataOnlyAndroid
        ? {
            token,
            android: {
              priority: "HIGH",
              ttl: msgType === "call_invite" ? "45s" : "86400s",
              ...(payload.tag ? { collapse_key: payload.tag.slice(0, 64) } : {}),
            },
            data: dataPayload,
          }
        : {
            token,
            notification: {
              title: payload.title,
              body: payload.body.slice(0, 140),
            },
            android: {
              priority: "HIGH",
              ...(payload.tag ? { collapse_key: payload.tag.slice(0, 64) } : {}),
              notification: {
                channel_id: payload.channelId,
                sound: payload.sound === null ? undefined : "default",
                ...(payload.tag ? { tag: payload.tag.slice(0, 64) } : {}),
              },
            },
            ...(payload.tag || payload.threadId
              ? {
                  apns: {
                    ...(payload.tag
                      ? { headers: { "apns-collapse-id": payload.tag.slice(0, 64) } }
                      : {}),
                    ...(payload.threadId
                      ? { payload: { aps: { "thread-id": payload.threadId } } }
                      : {}),
                  },
                }
              : {}),
            data: dataPayload,
          };

    // Bounded-concurrency batches prevent socket exhaustion, HTTP 429 bursts, and RAM spikes
    // on Render Free when broadcasting to thousands of devices.
    for (let i = 0; i < rows.length; i += fcmConcurrency) {
      const batch = rows.slice(i, i + fcmConcurrency);
      const deadIds: string[] = [];

      await Promise.all(
        batch.map(async (r) => {
          try {
            const resp = await fetchWithRetry(url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ message: buildMessageBody(r.token) }),
            });
            if (!resp.ok) {
              const errBody = await resp.text().catch(() => "");
              if (
                resp.status === 404 ||
                /UNREGISTERED|NOT_FOUND|registration token is not a valid FCM/i.test(errBody)
              ) {
                deadIds.push(r.id);
              } else {
                logger.warn({ status: resp.status }, "FCM v1 send returned non-OK status");
              }
            }
          } catch (err) {
            logger.warn({ err }, "FCM v1 request error");
          }
        })
      );

      // Incrementally deactivate invalid/unregistered tokens after each batch
      if (deadIds.length > 0 && pool) {
        await pool
          .query("UPDATE public.push_tokens SET enabled = false WHERE id = ANY($1::uuid[])", [
            deadIds,
          ])
          .catch(() => {});
      }
    }
  }

  async function sendExpoTokens(
    rows: Array<{ id: string; token: string }>,
    payload: PushPayload
  ): Promise<void> {
    const validRows = rows.filter(
      (r) => r.token.startsWith("ExponentPushToken[") || r.token.startsWith("ExpoPushToken[")
    );
    if (validRows.length === 0) return;

    const messages = validRows.map((r) => ({
      to: r.token,
      title: payload.title,
      body: payload.body.slice(0, 140),
      sound: payload.sound === undefined ? "default" : payload.sound,
      priority: "high",
      channelId: payload.channelId,
      data: payload.data,
      ...(payload.tag ? { _displayInForeground: false } : {}),
    }));

    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      const chunkRows = validRows.slice(i, i + 100);
      const resp = await fetchWithRetry(EXPO_PUSH_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(chunk),
      });
      if (!resp.ok) {
        logger.warn({ status: resp.status }, "Expo push send returned non-OK status");
        continue;
      }
      const json = (await resp.json().catch(() => null)) as {
        data?: Array<{ status?: string; details?: { error?: string } }>;
      } | null;
      if (!json?.data || !pool) continue;

      const deadIds: string[] = [];
      json.data.forEach((ticket, idx) => {
        if (ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
          const id = chunkRows[idx]?.id;
          if (id) deadIds.push(id);
        }
      });
      if (deadIds.length > 0) {
        await pool
          .query("UPDATE public.push_tokens SET enabled = false WHERE id = ANY($1::uuid[])", [
            deadIds,
          ])
          .catch(() => {});
      }
    }
  }

  async function dispatchRows(
    rows: Array<{ id: string; deviceId?: string | null; provider: string; token: string }>,
    payload: PushPayload
  ): Promise<void> {
    // Strictly ONE push per physical device: if a device has an active native FCM token
    // (and FCM v1 credentials are configured), never also send via Expo Push to the same device.
    const fcmDeviceIds = new Set<string>();
    const seenTokens = new Set<string>();
    const fcmRows: Array<{ id: string; token: string }> = [];
    const expoRows: Array<{ id: string; token: string }> = [];

    for (const r of rows) {
      if (r.provider === "fcm" && r.token.length > 10 && sa) {
        if (seenTokens.has(r.token)) continue;
        seenTokens.add(r.token);
        fcmRows.push({ id: String(r.id), token: String(r.token) });
        if (r.deviceId) fcmDeviceIds.add(String(r.deviceId));
      }
    }

    for (const r of rows) {
      if (r.provider === "expo") {
        if (r.deviceId && fcmDeviceIds.has(String(r.deviceId))) continue;
        if (seenTokens.has(r.token)) continue;
        seenTokens.add(r.token);
        expoRows.push({ id: String(r.id), token: String(r.token) });
      }
    }

    await Promise.all([sendFcmTokens(fcmRows, payload), sendExpoTokens(expoRows, payload)]);
  }

  return {
    async getSenderDisplayName(senderUserId: string): Promise<string> {
      if (!pool) return "New message";
      try {
        const res = await pool.query(
          "SELECT display_name, username FROM public.profiles WHERE id = $1 LIMIT 1",
          [senderUserId]
        );
        const row = res.rows[0];
        if (!row) return "New message";
        return String(row.display_name || (row.username ? `@${row.username}` : "New message"));
      } catch {
        return "New message";
      }
    },

    async getConversationPushMeta(conversationId: string): Promise<ConversationPushMeta> {
      if (!pool || !conversationId) return { isGroup: false, title: null };
      try {
        const res = await pool.query(
          "SELECT type, title FROM public.conversations WHERE id = $1 LIMIT 1",
          [conversationId]
        );
        const row = res.rows[0];
        if (!row) return { isGroup: false, title: null };
        const type = String(row.type ?? "direct");
        return {
          isGroup: type === "group" || type === "channel",
          title: row.title ? String(row.title) : null,
        };
      } catch {
        return { isGroup: false, title: null };
      }
    },

    async notifyUsers(recipientUserIds: string[], payload: PushPayload): Promise<void> {
      const uniqueIds = [...new Set(recipientUserIds.filter(Boolean))];
      if (!pool || uniqueIds.length === 0) return;

      try {
        const res = payload.conversationId
          ? await pool.query(
              `SELECT pt.id, pt.device_id, pt.provider, pt.token
               FROM public.push_tokens pt
               WHERE pt.user_id = ANY($1::uuid[])
                 AND pt.provider IN ('fcm', 'expo')
                 AND pt.enabled = true
                 AND NOT EXISTS (
                   SELECT 1 FROM public.conversation_members cm
                   WHERE cm.conversation_id = $2::uuid
                     AND cm.user_id = pt.user_id
                     AND cm.muted_until IS NOT NULL
                     AND cm.muted_until > NOW()
                 )`,
              [uniqueIds, payload.conversationId]
            )
          : await pool.query(
              `SELECT id, device_id, provider, token FROM public.push_tokens
               WHERE user_id = ANY($1::uuid[]) AND provider IN ('fcm', 'expo') AND enabled = true`,
              [uniqueIds]
            );
        await dispatchRows(
          res.rows.map((r) => ({
            id: String(r.id),
            deviceId: r.device_id ? String(r.device_id) : null,
            provider: String(r.provider),
            token: String(r.token),
          })),
          payload
        );
      } catch (err) {
        logger.warn({ err }, "Failed to dispatch push notification");
      }
    },

    async notifyAllAndroidUsers(payload: PushPayload): Promise<void> {
      if (!pool) return;
      // Keyset cursor pagination keeps RAM usage flat regardless of total Android device count.
      let lastId: string | null = null;
      try {
        while (true) {
          const res: pg.QueryResult = lastId
            ? await pool.query(
                `SELECT pt.id, pt.device_id, pt.provider, pt.token
                 FROM public.push_tokens pt
                 JOIN public.devices d ON d.id = pt.device_id
                 WHERE pt.provider IN ('fcm', 'expo') AND pt.enabled = true
                   AND d.platform = 'android' AND d.revoked_at IS NULL
                   AND pt.id > $1::uuid
                 ORDER BY pt.id ASC
                 LIMIT $2`,
                [lastId, broadcastPageSize]
              )
            : await pool.query(
                `SELECT pt.id, pt.device_id, pt.provider, pt.token
                 FROM public.push_tokens pt
                 JOIN public.devices d ON d.id = pt.device_id
                 WHERE pt.provider IN ('fcm', 'expo') AND pt.enabled = true
                   AND d.platform = 'android' AND d.revoked_at IS NULL
                 ORDER BY pt.id ASC
                 LIMIT $1`,
                [broadcastPageSize]
              );
          if (res.rows.length === 0) break;

          await dispatchRows(
            res.rows.map((r) => ({
              id: String(r.id),
              deviceId: r.device_id ? String(r.device_id) : null,
              provider: String(r.provider),
              token: String(r.token),
            })),
            payload
          );

          lastId = String(res.rows[res.rows.length - 1]!.id);
          if (res.rows.length < broadcastPageSize) break;
        }
      } catch (err) {
        logger.warn({ err }, "Failed to broadcast Android update push notification");
      }
    },
  };
}
