# API_SPECIFICATION.md — Nodus

> **REST Base URL:** `/api/v1`  
> **Real-Time Transport:** Socket.IO v4 at `/socket.io` (WSS in production)  
> **Content-Type:** `application/json`  
> **Document Version:** 1.0.0 (Phase 0 Baseline)

---

## 1. Conventions & Standard Envelopes

### Authentication Headers
- `Authorization: Bearer <supabase_access_token>` (required for all protected endpoints)
- `X-Device-Id: <uuid>` (identifies client device for multi-device sync & session revocation)
- `Idempotency-Key: <uuid>` (recommended on POST endpoints creating messages, conversations, tasks, or relay uploads)
- `X-Request-Id: <uuid>` (optional client trace ID; server echoes or generates one)

### Success Envelope
```json
{
  "ok": true,
  "data": { ... },
  "meta": {
    "requestId": "req_019...",
    "cursor": "eyJ0cyI6...",
    "hasMore": true
  }
}
```

### Error Envelope
```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description",
    "details": [{ "field": "username", "message": "Must be 3-30 characters" }],
    "requestId": "req_019..."
  }
}
```

### Standard Error Codes
| HTTP | Code | Meaning |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Zod schema failure or malformed input |
| `401` | `UNAUTHORIZED` | Missing, expired, or invalid JWT / revoked session |
| `403` | `FORBIDDEN` | Insufficient role or non-member of conversation/Space |
| `404` | `NOT_FOUND` | Resource missing (also used to prevent existence leaks) |
| `409` | `CONFLICT` | Duplicate username, version conflict (tasks/notes) |
| `413` | `PAYLOAD_TOO_LARGE` | File or relay envelope exceeds limit |
| `429` | `RATE_LIMITED` | Too many requests (`Retry-After` header included) |
| `500` | `INTERNAL_ERROR` | Unexpected error (no stack traces leaked) |
| `503` | `SERVICE_UNAVAILABLE` | Dependency offline (DB/Redis readiness failure) |

---

## 2. REST Endpoints by Module

### 2.1 Health (Phase 1)
- `GET /health/live` — Process liveness (`200 { status: "ok" }`)
- `GET /health/ready` — Checks PostgreSQL + Redis connectivity (`200` / `503`)

### 2.2 Auth & Sessions (Phase 1)
> Registration, email/password login, email verification, OAuth, and password reset execute directly through **Supabase Auth** (`@supabase/supabase-js`) so password hashes never touch our custom API. The API manages device registration & session revocation.

- `POST /auth/bootstrap` — Called after login/signup to ensure `profiles` + `user_settings` rows exist and register current `devices` + `device_sessions` record.
- `GET /auth/sessions` — List user's active devices & sessions (`isCurrent` flag).
- `DELETE /auth/sessions/:sessionId` — Revoke a specific session (pushes `session:revoked` over Socket.IO).
- `POST /auth/logout` — Revoke current session and disconnect device socket.

### 2.3 Profiles & Settings (Phase 1)
- `GET /profiles/me` — Current user's full profile + settings summary.
- `PATCH /profiles/me` — Update `display_name`, `username`, `bio`, `status_text`, `is_discoverable`.
- `GET /profiles/check-username?username=<str>` — Check availability (rate-limited).
- `GET /profiles/:idOrUsername` — Public discoverable profile (excludes private fields).
- `POST /profiles/me/avatar/upload-url` — Issue short-lived signed upload URL (Phase 1/8).
- `GET /settings` — Fetch full `user_settings`.
- `PATCH /settings` — Update theme, accent color, reduced motion, privacy, relay limits, AI consent.

### 2.4 Devices & Public Keys (Phase 1 / 4–6)
- `GET /devices` — List user's registered devices.
- `DELETE /devices/:deviceId` — Revoke device & unlink keys.
- `POST /keys/bundle` (Phase 4–6) — Upload public identity key, signed pre-key, batch of one-time pre-keys.
- `GET /keys/bundle/:userId` (Phase 4–6) — Fetch recipient devices' public key bundle (atomically consumes 1 OTK per device).

### 2.5 Contacts & Blocks (Phase 2)
- `GET /contacts?status=accepted|pending`
- `GET /contacts/discover?q=<query>&limit=20`
- `POST /contacts/requests` — Body `{ targetUserId, nickname? }`
- `PATCH /contacts/requests/:id` — Body `{ action: "accept" | "decline" }`
- `DELETE /contacts/:id`
- `GET /blocks`
- `POST /blocks` — Body `{ blockedId, reason? }`
- `DELETE /blocks/:blockedId`

### 2.6 Conversations (Phase 2 / 7)
- `GET /conversations?archived=false&cursor=&limit=30` — Inbox ordered by `is_pinned DESC, last_message_at DESC`.
- `POST /conversations/direct` — Idempotently get/create 1:1 chat `{ peerUserId }`.
- `POST /conversations/group` (Phase 7) — Create group `{ title, description?, memberIds[] }`.
- `GET /conversations/:id` — Metadata + members + my member prefs.
- `PATCH /conversations/:id` — Update group info (owner/admin).
- `PATCH /conversations/:id/preferences` — Update `is_archived`, `is_pinned`, `muted_until`, `draft_text`.
- `POST /conversations/:id/read` — Advance read watermark `{ lastReadMessageId }`.
- `POST /conversations/:id/members` / `DELETE /conversations/:id/members/:userId` (Phase 7).

### 2.7 Messages & Sync (Phase 2 / 3)
- `GET /conversations/:id/messages?before=<cursor>&after=<cursor>&limit=50` — Keyset-paginated timeline.
- `POST /conversations/:id/messages` — Send message (idempotent on `clientMsgId`).
  ```json
  {
    "clientMsgId": "01941234-...",
    "messageType": "text",
    "body": "Hello!",
    "originTransport": "cloud",
    "replyToId": null,
    "clientCreatedAt": "2026-12-22T18:00:00.000Z"
  }
  ```
- `POST /messages/sync` (Phase 3) — Batch outbox flush from offline queue (`messages[]`, max 100/batch); returns per-item `{ clientMsgId, status: "stored" | "duplicate" | "rejected", message? }`.
- `PATCH /messages/:id` — Edit own message (preserves history).
- `DELETE /messages/:id?scope=me|everyone` — Delete for self or tombstone for everyone.
- `POST /messages/:id/reactions` — Toggle reaction `{ emoji }`.
- `POST /messages/:id/pin` / `DELETE /messages/:id/pin`.
- `GET /messages/search?q=<query>&conversationId=&cursor=` — Full-text search on non-E2EE messages the user has access to.

### 2.8 Nearby Signaling & Encrypted Relay (Phase 4 / 6)
- `POST /nearby/pairing-session` (Phase 4) — Optional ephemeral short-lived signaling ticket for QR WebRTC pairing (zero message content logged).
- `POST /relay/envelopes` (Phase 6) — Submit signed E2EE store-and-forward envelope (max 256 KB, TTL <= 72h, hop limit <= 10).
- `GET /relay/envelopes?routingTags=...` (Phase 6) — Pull pending encrypted envelopes addressed to caller's routing tags.
- `POST /relay/envelopes/:envelopeId/ack` (Phase 6) — Submit Ed25519-signed delivery ACK to release relay storage.

### 2.9 Spaces & Channels (Phase 7)
- `GET /spaces` / `GET /spaces/discover?q=&category=`
- `POST /spaces` / `GET /spaces/:id` / `PATCH /spaces/:id`
- `POST /spaces/:id/join` / `POST /spaces/:id/leave`
- `GET /spaces/:id/channels` / `POST /spaces/:id/channels`
- `PATCH /spaces/:id/members/:userId/role`

### 2.10 Productivity & Files (Phase 8)
- `GET /tasks?conversationId=&status=` / `POST /tasks` / `PATCH /tasks/:id` (requires `baseVersion` → `409` on conflict) / `DELETE /tasks/:id`
- `POST /messages/:id/convert-to-task` — Atomic task creation linked via `source_message_id`
- `GET /reminders` / `POST /reminders` / `PATCH /reminders/:id` / `DELETE /reminders/:id`
- `GET /notes` / `POST /notes` / `PATCH /notes/:id` (optimistic `version` lock) / `DELETE /notes/:id`
- `GET /events` / `POST /events` / `PATCH /events/:id` / `POST /events/:id/rsvp`
- `GET /bookmarks` / `POST /bookmarks` / `DELETE /bookmarks/:id`
- `POST /media/upload-url` — Presigned upload URL with MIME/size validation
- `GET /media/:attachmentId/download-url` — Short-lived signed download URL (checks conversation membership!)

### 2.11 Notifications, AI & Admin (Phase 2 / 7 / 9 / 10)
- `GET /notifications` / `POST /notifications/:id/read` / `POST /notifications/read-all`
- `POST /ai/summarize`, `POST /ai/translate`, `POST /ai/transcribe`, `POST /ai/extract-actions`, `POST /ai/suggest-replies`, `POST /ai/ask-document` (Phase 9 — require explicit consent header `X-AI-Consent: confirmed`)
- `POST /reports` — Submit abuse report
- `GET /admin/reports`, `PATCH /admin/reports/:id`, `GET /admin/audit-logs`, `PATCH /admin/users/:id/status` (requires `moderator` or `admin` role)

---

## 3. Real-Time Socket.IO Protocol (Phase 2+)

### Connection & Authentication
```ts
const socket = io(API_URL, {
  path: "/socket.io",
  transports: ["websocket", "polling"],
  auth: { token: supabaseAccessToken, deviceId }
});
```
Server verifies JWT + active `device_session` on handshake; rejects unauthorized sockets with `connect_error` (`UNAUTHORIZED`).

### Client → Server Events
| Event | Payload | Ack / Behavior |
|---|---|---|
| `conversation:join` | `{ conversationId }` | Verifies membership; joins `conv:<id>` |
| `conversation:leave` | `{ conversationId }` | Leaves room |
| `message:send` | `{ conversationId, clientMsgId, messageType, body, ... }` | Idempotent persist → ack `{ ok, message, duplicate }` + broadcast |
| `message:ack_delivered` | `{ messageId, conversationId, transport }` | Records `delivered` receipt; notifies sender |
| `message:ack_read` | `{ conversationId, lastReadMessageId }` | Advances cursor & notifies peers |
| `typing:start` / `typing:stop` | `{ conversationId }` | Ephemeral Redis TTL broadcast (respects setting) |
| `presence:heartbeat` | `{}` | Refreshes Redis `presence:user:<id>` TTL (every 25s) |
| `webrtc:signal` (Phase 4/9) | `{ targetUserId, targetDeviceId?, sessionId, signal }` | Blind SDP/ICE relay for authorized contacts/peers |

### Server → Client Events
| Event | Payload | Description |
|---|---|---|
| `message:new` | `{ message }` | New message in joined conversation |
| `message:updated` | `{ message }` | Edited message |
| `message:deleted` | `{ conversationId, messageId, scope }` | Deleted message tombstone |
| `message:reaction` | `{ conversationId, messageId, reactions }` | Reaction update |
| `receipt:update` | `{ conversationId, messageId, userId, state, transport }` | True delivery/read state update |
| `typing:update` | `{ conversationId, userId, isTyping }` | Typing indicator |
| `presence:update` | `{ userId, status, lastSeenAt }` | Online/offline broadcast to contacts |
| `session:revoked` | `{ sessionId }` | Forces immediate sign-out on revoked device |
| `notification:new` | `{ notification }` | New activity notification |
| `webrtc:signal` | `{ fromUserId, fromDeviceId, sessionId, signal }` | Incoming P2P/call signaling frame |

---

## 4. Rate Limiting Defaults (Redis Sliding Window)

| Scope | Limit | Window |
|---|---|---|
| Global authenticated API | 120 req | 1 min / user |
| Auth bootstrap / username check | 20 req | 1 min / IP |
| Message send (REST & Socket) | 60 msgs | 1 min / user |
| Contact discovery search | 30 req | 1 min / user |
| Relay envelope upload | 30 envelopes | 1 min / device |
| Abuse reports | 10 req | 1 hour / user |
| AI endpoints (Phase 9) | 20 req | 1 min / user |

---

## 5. Phase 1 Implementation Status (2026-12-22)

- **Implemented & Verified (Supertest + Live HTTP):**
  - `GET /api/v1/health/live` (200 OK)
  - `GET /api/v1/health/ready` (503 degraded until `DATABASE_URL`/`REDIS_URL` are configured)
  - `POST /api/v1/auth/bootstrap`, `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:sessionId`, `POST /api/v1/auth/logout`
  - `GET /api/v1/profiles/me`, `PATCH /api/v1/profiles/me`, `GET /api/v1/profiles/check-username`, `GET /api/v1/profiles/:idOrUsername`, `POST /api/v1/profiles/me/avatar/upload-url`
  - `GET /api/v1/settings`, `PATCH /api/v1/settings`
  - `GET /api/v1/devices`, `DELETE /api/v1/devices/:deviceId`
- **JWT Verification:** Implemented via `jose` supporting both `SUPABASE_JWT_SECRET` (HS256) and Supabase JWKS (`SUPABASE_URL/auth/v1/.well-known/jwks.json`), plus active revocation check against `device_sessions`.

---

## 6. Phase 2 Implementation Status (2026-12-22)

- **REST Modules Live:**
  - `contacts`: `GET /discover`, `GET /`, `POST /requests`, `PATCH /requests/:id`, `DELETE /:id`
  - `blocks` & `reports`: `GET /blocks`, `POST /blocks`, `DELETE /blocks/:blockedId`, `POST /reports`
  - `conversations`: `GET /?filter=all|unread|archived`, `POST /direct`, `GET /:id`, `PATCH /:id/preferences`, `POST /:id/read`, `POST /:id/unread`, `POST /:id/clear`, `DELETE /:id`, `GET /:id/messages`, `GET /:id/pinned`, `POST /:id/messages`
  - `messages`: `GET /search`, `GET /bookmarks`, `PATCH /:id`, `DELETE /:id?scope=me|everyone`, `POST /:id/forward`, `POST /:id/reactions`, `POST /:id/pin`, `DELETE /:id/pin`, `POST /:id/bookmark`, `DELETE /:id/bookmark`
  - `notifications`: `GET /`, `POST /:id/read`, `POST /read-all`
- **Socket.IO Events Implemented (`SOCKET_EVENTS`):**
  - Client → Server: `conversation:join`, `conversation:leave`, `message:send`, `message:edit`, `message:delete`, `message:delivered`, `message:read`, `typing:start`, `typing:stop`, `presence:heartbeat`
  - Server → Client: `message:new`, `message:updated`, `message:deleted`, `message:reaction`, `message:pinned`, `receipt:update`, `typing:update`, `presence:update`, `conversation:updated`, `notification:new`

---

## 7. Phase 3 Offline Sync Endpoints (2026-12-24)

- `POST /api/v1/messages/sync` — Authenticated idempotent batch outbox upload (1–100 items). Processes items chronologically, returns per-item `{ clientMsgId, conversationId, status: "stored" | "duplicate" | "rejected", message?, error?: { code, message, permanent } }`, and emits Socket.IO `message:new` / `conversation:updated` for newly stored messages.
- `GET /api/v1/messages/sync?since=<iso>&sinceSeq=<n>&conversationId=<uuid>&limit=<1..200>` — Incremental delta pull across authorized conversations ordered by `server_seq ASC`, returning `{ messages, serverTime, nextSeq, hasMore }`.

---

## 8. Phase 4 Nearby & Signaling Endpoints (2026-12-24)

- `GET /api/v1/nearby/ice-servers` — Returns configured STUN URLs + short-lived HMAC-SHA1 coturn TURN credentials (`TURN_AUTH_SECRET` never exposed).
- `GET /api/v1/nearby/paired-devices`, `PATCH /api/v1/nearby/paired-devices/:id`, `DELETE /api/v1/nearby/paired-devices/:id` (reciprocal revoke + Socket.IO `nearby:device_revoked`).
- `GET /api/v1/nearby/pairing-requests`, `POST /api/v1/nearby/pairing-requests`, `POST /api/v1/nearby/pairing-requests/:id/respond` (enforces nonce, expiry, single-use, block check, symmetric trust creation).
- `GET /api/v1/nearby/sessions`, `POST /api/v1/nearby/sessions`
- `POST /api/v1/nearby/receipts`
- Socket.IO event `webrtc:signal` — Authenticated SDP/ICE relay authorized strictly for trusted paired peers or active unexpired pairing requests; rate-limited to 120 signals/min/user; blocks enforced.






---

## Phase 5 API Additions (Mobile Push Tokens)
- **`POST /api/v1/devices/push-token`** (authenticated): Validates `RegisterPushTokenSchema` (`deviceId`, `provider`, `token`, `appVersion`), verifies active device ownership, upserts into `public.push_tokens`, returns masked `tokenPreview` (raw token never returned).
- **`DELETE /api/v1/devices/push-token/:deviceId`** (authenticated): Deletes push token(s) for the user's device on logout/revocation.


---

## Phase 6 API Additions (`/api/v1/mesh`)
- `GET /preferences`, `PATCH /preferences` — opt-in relay consent & quotas (default `enabled: false`).
- `POST /bundles`, `GET /bundles/inbox?recipientTag=...` — idempotent opaque encrypted bundle bridge.
- `POST /acknowledgements` — records 6 distinct ACK types (`BUNDLE_RECEIVED`, `RELAY_STORED`, `BUNDLE_FORWARDED`, `RECIPIENT_PERSISTED`, `SERVER_SYNCHRONIZED`, `MESSAGE_READ`).
- `GET /messages/:messageId/route` — real recorded forwarding events & ACKs only.
- `GET /diagnostics` — aggregate relay counters (no message content).


---

## Phase 7 API Additions (`/api/v1/groups` & `/api/v1/communities`)
- Groups: `GET/POST /`, `GET/PATCH/DELETE /:id`, `GET /:id/members`, `PATCH /:id/members/:userId/role`, `DELETE /:id/members/:userId`, `POST /:id/leave`, `POST /:id/transfer-ownership`.
- Invitations & Join Requests: `GET/POST /:id/invitations`, `DELETE /:id/invitations/:inviteId`, `POST /invitations/join`, `GET/POST /:id/join-requests`, `POST /:id/join-requests/:reqId/respond`.
- Moderation & Bans: `POST /:id/bans`, `DELETE /:id/bans/:userId`, `GET/POST /:id/moderation`.
- Polls & Events: `GET/POST /:id/polls`, `POST /polls/:pollId/vote`, `GET/POST /:id/events`, `POST /events/:eventId/rsvp`.
- Communities & Channels: `GET/POST /`, `GET /discover`, `GET /:id`, `POST /:id/join`, `GET/POST /:id/channels`, `DELETE /channels/:channelId`.


---

## Phase 8 API & Socket Additions (`/api/v1/calls` + `call:signal`)
- `GET /sfu-status`, `GET/PATCH /privacy`, `GET /history`, `DELETE /history/:id`, `POST /`, `GET /:id`, `POST /:id/{accept,connected,decline,missed,end}`, `POST /rooms`, `GET /rooms/:id`, `POST /rooms/:id/end`.
- Socket.IO: `call:invite`, `call:accepted`, `call:rejected`, `call:ended`, `call:state_updated`, `call:signal` (participant-verified SDP/ICE relay).


---

## Phase 9 API Additions (`/api/v1/ai`)
- `GET /status`, `GET/PATCH /preferences`, `POST /execute` (enforces privacy modes, explicit consent, quota & honest `503` when unconfigured), `GET/POST/DELETE /memory`, `GET /drafts`, `POST /drafts/:id/decide`, `POST /feedback`.


---

## Phase 10 API Additions (`/api/v1/security`)
- `GET /overview`, `GET /passkeys`, `POST /passkeys/challenge`, `DELETE /passkeys/:id`, `GET /mfa`, `POST /recovery-codes/regenerate`, `GET/POST /key-verifications`, `GET /key-transparency/:userId`, `POST /backups/metadata`, `GET /events`, `GET /alerts`, `POST /alerts/:id/ack`, `GET/POST /privacy/export`, `POST /privacy/delete-account`.
