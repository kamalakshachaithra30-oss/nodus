# NATIVE_NEARBY_PROTOCOL.md — Nodus v1 Wire Protocol

> **Source of truth:** `packages/protocol/src/nearby-protocol.ts`  
> **Applies to:** Android Kotlin, iOS Swift, and Web TypeScript adapters.

## 1. Framing Format
Every control message, chat envelope, and ACK uses a single cross-platform binary frame:

```
+-----------------------------+--------------------------------------+
| 4-byte uint32 big-endian    | UTF-8 JSON payload (1..256 KB)       |
+-----------------------------+--------------------------------------+
```

- Control frames: max **64 KB** (`NEARBY_MAX_CONTROL_FRAME_BYTES`)
- Message / chunk frames: max **256 KB** (`NEARBY_MAX_MESSAGE_FRAME_BYTES`)
- Attachment transfers: max **25 MB** native cap, **32 KB** chunks (`NEARBY_ATTACHMENT_CHUNK_BYTES`)
- Concurrent peer limit: **6** (`NEARBY_MAX_CONCURRENT_PEERS`)

## 2. Anonymous Discovery Beacons (Zero PII)
Advertised endpoint names strictly follow:
```
ND1:<platform>:<random-hex-tag>
  platform: A (android) | I (ios) | W (web)
  random-hex-tag: 12 lowercase hex chars, rotated every 15 minutes
```
Emails, usernames, display names, and user UUIDs are **never** broadcast during unauthenticated discovery.

## 3. Frame Types (`v: 1`)
| `type` | Purpose |
|---|---|
| `hello` | Version negotiation (`minV`, `maxV`), platform, transport kind, nonce, capabilities |
| `auth_challenge` | Random challenge nonce + device fingerprint + claimed device metadata (post-hello only) |
| `auth_response` | ECDSA P-256 signature over `challengeNonce` using Keystore/Keychain identity key |
| `message` | Canonical `CanonicalMessageEnvelope` + `integritySha256` hex digest |
| `message_ack` | Explicit `persisted` / `duplicate` / `rejected` emitted **ONLY after** SQLite/IndexedDB commit |
| `file_meta` / `file_chunk` / `file_ack` | Chunked attachment transfer with SHA-256 integrity verification |
| `transfer_cancel` | Cooperative transfer cancellation |
| `ping` / `pong` / `disconnect` | Liveness and clean teardown |

## 4. Delivery State Integrity Rule
1. `sendBytes()` returning success = frame handed to local OS radio (**NOT** delivered).
2. Receiver verifies SHA-256 integrity, checks dedup key `(conversationId, senderId, clientMsgId)`, commits inside a SQLite/IndexedDB transaction, and **then** emits `message_ack` (`status: "persisted"` or `"duplicate"`).
3. Sender transitions status to `accepted_nearby` until cloud sync reconciles `server_stored` / `delivered` / `read`.
