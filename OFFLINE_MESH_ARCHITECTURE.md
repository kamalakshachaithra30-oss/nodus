# OFFLINE_MESH_ARCHITECTURE.md — Nodus

> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Core Principle:** Online, Offline, Nearby, and Mesh are **transport adapters** beneath **one** Unified Adaptive Communication Engine and **one** conversation timeline.

---

## 1. Unified Adaptive Communication Engine (`packages/protocol`)

```mermaid
flowchart LR
    UI["Single Conversation UI<br/>(/chats/[id])"] --> ENGINE["TransportEngine<br/>(Deduplication + Outbox + State Machine)"]

    ENGINE --> AD_CLOUD["CloudAdapter<br/>(Socket.IO + REST)<br/>Phase 2"]
    ENGINE --> AD_P2P["WebRTCNearbyAdapter<br/>(Data Channels + QR/LAN)<br/>Phase 4"]
    ENGINE --> AD_NAT["NativeNearbyAdapter<br/>(Kotlin / Swift)<br/>Phase 5"]
    ENGINE --> AD_MESH["MeshRelayAdapter<br/>(Store-and-Forward)<br/>Phase 6"]

    ENGINE <--> STORE[("Local Message DB & Outbox<br/>IndexedDB (Web) / SQLite (Mobile)")]
```

### Route Selection Policy
For each outgoing message destined for `conversationId` / `recipientDeviceIds`:
1. **Always write locally first** (`queued_local`) with client-generated UUIDv7 `client_msg_id` and `client_created_at`.
2. Evaluate available adapters in priority order (configurable by power/data policy):
   - **Priority 1 — Healthy Direct Nearby/LAN Link:** If peer has an open, verified `webrtc_p2p` or `nearby_native` channel (`rtt < 200ms`), transmit immediately for zero-internet, ultra-low-latency delivery. (Also opportunistically mirror encrypted message to cloud if internet is online so other user devices stay in sync!)
   - **Priority 2 — Cloud Socket.IO:** If authenticated cloud connection is healthy, emit `message:send` (or batch via REST `/messages/sync` during reconnect).
   - **Priority 3 — Mesh Relay (Opt-in):** If no direct/cloud route exists AND `allow_mesh_relay` is enabled AND payload fits envelope limit (`<= 256 KB`), wrap in signed E2EE envelope and forward to nearby consented relay peers.
   - **Priority 4 — Remain in Local Outbox:** Exponential backoff retry (`1s, 2s, 4s, 8s ... max 60s` + jitter) triggered on `online` event, Socket.IO reconnect, peer discovery, or app foreground.

---

## 2. Internal & User-Visible Delivery State Machine

A UI **never** displays "Delivered" until actual recipient acknowledgement is verified.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> queued_local: User sends
    queued_local --> sending_server: Cloud route active
    queued_local --> relay_pending: Mesh route selected
    queued_local --> recipient_delivered: Direct P2P ACK verified

    sending_server --> server_stored: DB persist ACK
    sending_server --> failed_retryable: Timeout / offline
    failed_retryable --> queued_local: Retry timer / reconnect

    relay_pending --> relay_accepted: Relay peer accepted envelope
    relay_accepted --> recipient_delivered: Signed recipient ACK received
    relay_accepted --> expired: TTL elapsed without ACK

    server_stored --> recipient_delivered: Recipient device ACK
    recipient_delivered --> read: Recipient opened chat

    queued_local --> failed_permanent: Blocked / rejected / auth revoked
```

| Internal State | Subtle UI Indicator | Meaning |
|---|---|---|
| `queued_local` | Clock icon (`Offline` chip) | Saved safely on this device only |
| `relay_pending` / `relay_accepted` | Relay hop icon (`Relayed`) | Accepted by intermediary node — **NOT** yet delivered to recipient |
| `server_stored` | Single check (`Sent`) | Durably stored by Nodus server |
| `recipient_delivered` | Double check (`Delivered`) | Verified ACK received from recipient's device |
| `read` | Accent double check (`Read`) | Recipient viewed conversation (respecting privacy toggle) |
| `failed_retryable` | Retry badge | Temporary failure; automatic retry queued |
| `failed_permanent` | Warning icon + reason | Rejected (e.g., blocked, oversized, revoked) |

---

## 3. Deduplication & Conflict Resolution

- **Primary Dedup Key:** `(conversation_id, sender_id, client_msg_id)` where `client_msg_id` is UUIDv7.
- **Mesh Relay Dedup Key:** `envelope_id` stored in bounded local LRU + IndexedDB/SQLite cache until `expires_at`.
- **Route Merging:** If message `M` arrives via Mesh at `18:00:05` and again via Cloud Sync at `18:02:10`, the local DB updates receipt/server-ID metadata and appends a `message_routes` entry (`duplicate_ignored`) — **never** rendering a second bubble.
- **Chronological Ordering:** Sorted by `(client_created_at, client_msg_id)` with bounded clock-skew guard (clamped to server arrival window when ingesting via cloud).
- **Edits & Deletions:** Edits carry `(edited_at, edit_seq)`; tombstones (`deleted_for_all_at`) override stale content during delayed sync.

---

## 4. Phase 3: Offline-First Web Architecture

- **Service Worker (Serwist / Workbox):**
  - Precaches app shell, CSS, JS chunks, icons, fonts.
  - Network-first for API JSON (never cache sensitive auth tokens in Cache Storage).
  - Stale-while-revalidate for static assets and cached thumbnails (quota-bounded).
  - Clean offline fallback route (`/offline`) for unvisited pages.
- **IndexedDB (Dexie.js):**
  - Stores: `conversations`, `messages`, `outbox`, `drafts`, `media_cache`, `sync_cursors`, `seen_envelopes`, `tasks_local`, `notes_local`.
  - Scoped by `userId` and wiped cleanly on explicit logout (with option to warn if unsent outbox messages exist!).
- **Background Sync:**
  - Uses `SyncManager` API on Chromium browsers when available.
  - Graceful fallback on Safari/Firefox/iOS: flushes outbox immediately on `online`, `visibilitychange`, `focus`, and periodic foreground intervals.

**Phase 3 Implementation Details (2026-12-24):**
- Implemented in `apps/web/public/sw.js` (`nodus-v3.0.0`, safe `SKIP_WAITING` update lifecycle) and `apps/web/src/lib/offline/{db,connectivity,sync-engine,attachment-store,offline-provider}.ts`.
- Concurrency protection: per-user in-tab `activeFlushes` promise deduplication + cross-tab Web Locks API (`nodus-outbox-<userId>`).
- Retry policy: exponential backoff with bounded jitter (`computeRetryDelayMs`, max 60s, max 6 auto-retries); permanent rejections (`400`/`403`/`404`/`413`) move to `failedSync` without looping forever.
- Conflict resolution: server-confirmed messages never regress from `read` → `delivered` → `server_stored`; unsent local-only outbox items survive `clearSafeLocalCache()` and server inbox refreshes.


---

## 5. Phase 4: Web Nearby Communication (WebRTC + QR)

- **Browser Capabilities & Honest Limits:**
  - Modern browsers allow direct `RTCPeerConnection` Data Channels (text + chunked binary file transfer with SCTP flow control).
  - Same-LAN discovery works via ICE host candidates (note: browsers obscure LAN IPs via mDNS `.local` hostnames, which work within the same broadcast domain when both browsers resolve mDNS).
  - **QR-Code Pairing Flow (works with zero internet!):**
    1. Device A creates an SDP Offer (compressed base64url + ephemeral session ID) and displays it as an animated/compact QR code (or chunked QR frames if > 2.5 KB).
    2. Device B scans Device A's QR code, generates an SDP Answer, and displays its answer QR.
    3. Device A scans Device B's Answer QR → WebRTC Data Channel opens directly!
    4. Optional fast path when internet *is* available: QR carries an ephemeral pairing ticket and exchanges SDP/ICE via `webrtc:signal` Socket.IO relay.
- **Chunked File Transfer:** 16 KB chunks with SHA-256 integrity hash verification, progress bar, cancel/resume support, and `bufferedAmountLowThreshold` backpressure.
- **Honest Limitation:** Browsers do **not** allow silent background peer discovery, raw BLE advertising, or background mesh relay while tabs are closed or screens locked.

**Phase 4 Implementation Details (2026-12-24):**
- Implemented online-assisted QR pairing (Socket.IO `webrtc:signal` + mutual approval) AND offline-assisted QR Offer/Answer exchange (`iceServers: []`, zero public STUN/TURN dependency) with `NODUSQR1|<id>|<idx>/<total>|<data>` multi-part chunking and manual copy/paste fallback.
- Direct ordered `RTCDataChannel` (`nodus-direct-v1`) transfers existing message envelopes + 16 KB chunked binary files (max 10 MB, SHA-256 verified, `bufferedAmountLowThreshold` backpressure).
- Recipient sends explicit `accepted_nearby` ACK **only after** persisting to IndexedDB — never treats `dc.send()` as delivered.
- Adaptive routing (`selectAdaptiveMessageRoute`) selects `webrtc_p2p` when trusted + open + healthy, else `cloud`, else `offline_queue` — always using the same `conversationId` and `clientMsgId`.


---

## 6. Phase 5: Native Mobile Nearby Networking (Expo + Kotlin/Swift)

### Android Module (`nodus-nearby-android`, Kotlin)
- **Google Nearby Connections API** (`P2P_CLUSTER` strategy for mesh, `P2P_STAR` / `P2P_POINT_TO_POINT` for high-bandwidth direct file transfer).
- **Wi-Fi Direct** fallback for high-throughput LAN transfers when supported by OEM hardware.
- Proper Android 12–15+ runtime permissions (`BLUETOOTH_SCAN`, `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT`, `NEARBY_WIFI_DEVICES`, `POST_NOTIFICATIONS`) with clear rationale dialogs.
- Foreground service notification during active opt-in mesh relay mode (explicit battery-usage control).

### iOS Module (`nodus-nearby-ios`, Swift)
- **Apple Network.framework** (`NWBrowser` / `NWListener` over Bonjour `_nodus._tcp`) for local Wi-Fi P2P.
- **MultipeerConnectivity** for cross-iOS nearby discovery & encrypted peer-to-peer transfer.
- **Wi-Fi Aware (DeviceDiscoveryExtension / Wireless Insights)** where supported by iOS hardware/entitlements.
- Explicit background execution honesty: iOS aggressively suspends background radio operations; foreground & user-initiated sessions are prioritized with clean resume prompts.

### Shared JS Bridge Contract
Both native modules expose an identical TypeScript interface to `apps/mobile` matching `TransportAdapter`:
`startDiscovery()`, `stopDiscovery()`, `startAdvertising()`, `stopAdvertising()`, `connect(peerId)`, `disconnect(peerId)`, `sendFrame(peerId, bytes)`, and event emitters `onPeerFound`, `onPeerLost`, `onFrameReceived`, `onConnectionStateChanged`.

---

## 7. Phase 6: Store-and-Forward Mesh Protocol

### Canonical Envelope Wire Format (CBOR / JSON canonical bytes)
```json
{
  "v": 1,
  "type": "data",
  "envelopeId": "01941234-...",
  "senderTag": "base64url(16-byte-rotating-tag)",
  "recipientTag": "base64url(16-byte-rotating-tag)",
  "createdAt": 1766426400000,
  "expiresAt": 1766512800000,
  "ttlHops": 5,
  "hopCount": 0,
  "payload": "base64url(ephemeralX25519 || nonce24 || xchacha20poly1305_ciphertext)",
  "signature": "base64url(ed25519_sig_over_immutable_fields)"
}
```
> Only `hopCount` is mutable by relays; relays increment `hopCount` and drop any envelope where `hopCount >= ttlHops` or `Date.now() > expiresAt`.

### Forwarding & Abuse-Prevention Rules
- **Opt-In Only:** `allow_mesh_relay` defaults to `false`.
- **Max Payload:** `256 KB` per mesh envelope (prevents memory exhaustion over BLE/Nearby links; larger media transfers wait for Direct P2P or Cloud).
- **Default TTL / Expiry:** `ttlHops = 5` (hard cap `10`); `expiresAt = +24h` (hard cap `72h`).
- **Storage & Bandwidth Quotas:** Configurable per device (default `50 MB` queue cap, `100 MB/day` relay cap, LRU eviction prioritizing expiring/acknowledged envelopes).
- **ACK Propagation:** Recipient `D` emits signed `type: "ack"` envelope referencing `envelopeId` so relays drop the stored copy promptly and `A` updates status to `recipient_delivered`.
- **Opportunistic Cloud Bridge:** If a relay node `B` regains internet access, it MAY forward sealed envelopes it holds to `POST /relay/envelopes` — still completely blind to message contents!

---

## 8. Test Progression Plan for Networking

1. **Simulated Unit Tests:** Envelope signing, tampering rejection, hop limit enforcement, expiry eviction, duplicate suppression, state machine transitions.
2. **Two-Device Tests:** Direct WebRTC QR pairing + file transfer across Wi-Fi & hotspot; offline queue + reconnect sync.
3. **Three-Device Relay Tests (`A → B → C`):** Airplane-mode/isolated test confirming `B` stores & forwards opaque bytes, cannot decrypt payload, and `C`'s signed ACK updates `A`.
4. **Multi-Device (4+ Devices) Mesh Tests (`A → B → C → D`):** Partial overlap topology, route switch (mesh → cloud) zero-duplicate merge verification.


---

## Phase 5 Implementation Status (2026-12-24)
- **Android:** Real Kotlin `NodusNearbyModule` (`com.google.android.gms:play-services-nearby:19.3.0`), `NodusNearbyForegroundService` (`connectedDevice`), explicit radio/permission checks (never assumes silent BT/Wi-Fi enablement per late-2026 Android API policy).
- **iOS:** Real Swift `NodusNearbyModule` using Apple `Network.framework` (`includePeerToPeer = true`, `_nodus-nearby._tcp`), `CoreBluetooth` state/beacon helper, optional `#if canImport(WiFiAware)` stub, and **zero deprecated `MultipeerConnectivity`**.
- **Shared wire protocol:** `packages/protocol/src/nearby-protocol.ts` (4-byte BE length header + UTF-8 JSON, `persisted` ACK only after durable local DB write).
- **Remaining for Phase 6:** Store-and-forward multi-hop mesh relay (`A → B → C → D`), rotating sender/recipient tags, TTL/hop enforcement, and relay quotas.


---

## Phase 6 Status (2026-12-24)
- Full DTN store-and-forward engine implemented in `packages/mesh-core/` and verified with simulated multi-hop tests (`A → C → D → B`, reverse ACK, multi-path dedup, quota protection, expiry, hop limits, tampering rejection).
- Detailed specs: `MESH_ROUTING_SPECIFICATION.md`, `MESH_BUNDLE_PROTOCOL.md`, `RELAY_SECURITY_POLICY.md`, `MESH_RESOURCE_LIMITS.md`, `MESH_TESTING_REPORT.md`.
- Physical multi-phone radio mesh QA remains pending real Android/iOS hardware.
