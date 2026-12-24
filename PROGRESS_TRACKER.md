# PROGRESS_TRACKER.md — Nodus

> **Product:** Nodus — *One Account. One Inbox. One Conversation. Every Connection.*  
> **Repository:** `C:\xampp\htdocs\chaat`  
> **Last Updated:** 2026-12-24

---

## Phase Status Overview

| Phase | Description | Status | Gate Passed | Notes |
|---|---|---|---|---|
| **Phase 0** | Product & Architecture Design (10 core docs) | **Complete** | Yes | All 10 baseline specs complete |
| **Phase 1** | Foundation, Design System, Auth & Responsive Shell | **Complete (Live Supabase Connected)** | Yes | `database: ok`, migrations `0001`–`0004` live |
| **Phase 2** | Real-Time Private Messaging System | **Complete (Verified Automated + Live DB Ready)** | Conditional | Live 2-account browser test ready; screenshots pending Chrome remote debugging |
| **Phase 3** | Offline-First Messaging System (PWA + IndexedDB + Outbox) | **Complete (Verified Automated + Live DB Ready)** | Conditional | `fake-indexeddb` + API batch sync/delta tests pass |
| **Phase 4** | Web-Based Nearby Communication (WebRTC + QR) | **Complete (Code, Live Migration 0004, Tests & Clean Build Verified)** | Conditional | 28/28 tests pass, 0 TS/lint errors, all 19 Next.js routes built cleanly, 4 new tables live in Supabase; real 2-device LAN/hotspot/offline WebRTC testing & screenshots pending |
| **Phase 5** | Native Mobile & Nearby Networking (Kotlin/Swift) | Not Started | No | Next phase after Phase 4 real-device verification |
| **Phase 6** | Store-and-Forward Mesh Network | Not Started | No | Blocked on Phase 5 |
| **Phase 7** | Groups, Spaces & Moderation | Not Started | No | Blocked on Phase 6 |
| **Phase 8** | Media & Conversation Workspace Productivity | Not Started | No | Blocked on Phase 7 |
| **Phase 9** | AI Hub, Calling & Automation | Not Started | No | Blocked on Phase 8 |
| **Phase 10** | Production Hardening, Audits & Scaling | Not Started | No | Blocked on Phase 9 |

---

## Phase 4 Implementation Checklist
- [x] `@nodus/shared-types/nearby.ts` (peer statuses, paired devices, pairing requests, QR payloads, WebRTC signal schemas, direct file metadata)
- [x] `@nodus/protocol` SHA-256 checksums, safety fingerprint formatter, expiry check, multi-part QR chunking/parsing, `selectAdaptiveMessageRoute`
- [x] Migration [0004_phase4_nearby.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0004_phase4_nearby.sql) authored **and applied live to Supabase** (`paired_devices`, `peer_pairing_requests`, `peer_connection_sessions`, `direct_delivery_receipts` + RLS)
- [x] Short-lived HMAC-SHA1 TURN credential generator ([ice-config.ts](file:///c:/xampp/htdocs/chaat/apps/api/src/modules/nearby/ice-config.ts)) — zero permanent TURN secrets exposed
- [x] REST `/api/v1/nearby/*` endpoints + authenticated Socket.IO `webrtc:signal` relay enforcing trusted-pair or active-pairing authorization
- [x] Modular WebRTC engine (`apps/web/src/lib/nearby/`): `identity.ts` (non-extractable ECDSA P-256), `qr-codec.ts` (signed checksum + expiry + replay nonce + multi-part), `ice-config.ts`, `data-channel-manager.ts` (ordered channel + 16 KB chunked file transfer + backpressure + SHA-256 + explicit ACK), `peer-connection-manager.ts` (polite/impolite glare handling + ICE restart + max 6 peers + `getStats()`), `nearby-provider.tsx`
- [x] Adaptive route selection wired into `/chats` (`selectAdaptiveMessageRoute`) routing direct P2P messages into the **same IndexedDB conversation** with deduplication
- [x] Glassmorphic `/nearby` dashboard + QR display/camera scanner (`qrcode` + `jsqr`) + manual copy/paste fallback + online & offline QR workflows
- [x] 28/28 automated tests passing (`@nodus/protocol` 6, `@nodus/shared-types` 5, `@nodus/web` 8, `@nodus/api` 9)
- [x] `pnpm typecheck` (0 errors) & `pnpm lint` (0 errors/warnings)
- [ ] Real two-device LAN/hotspot/internet-disconnected WebRTC test runs & Chrome screenshots

---

## Known Issues & Limitations

| ID | Category | Description | Mitigation |
|---|---|---|---|
| **ENV-01** | Config | Live Supabase PostgreSQL connected (`0001`–`0004` live). `REDIS_URL`, `STUN_URLS`, `TURN_URLS`, `TURN_AUTH_SECRET` optional/not configured yet. | Direct LAN/hotspot works without TURN; add coturn credentials for symmetric NATs across internet. |
| **ENV-02** | Browser QA | Chrome DevTools remote debugging unavailable; screenshots not captured. | Enable `chrome://inspect/#remote-debugging` to capture desktop/mobile screenshots. |
| **SEC-03** | Credentials | Rotate Supabase credentials previously saved in `.env.example` (already scrubbed). | Rotate in Supabase Dashboard when convenient. |
| **SEC-04** | Crypto | WebRTC pairing uses ECDSA P-256 device identity fingerprints + DTLS transport security, not yet full Signal Double Ratchet E2EE. | Full E2EE arrives in Phases 5–6; documented honestly in UI and docs. |
| **NET-01** | WebRTC | Browsers cannot perform automatic Bluetooth discovery, raw LAN IP scanning, or background mesh relay. | Explicit QR pairing + WebRTC in Phase 4; native Kotlin/Swift networking in Phase 5. |

---

## Change Log

- **2026-12-22 — Phases 0–2:** Baseline docs, monorepo, migrations `0001`–`0002`, real Supabase Auth, Express 5 API, Socket.IO v4, Frosted Lens UI.
- **2026-12-24 — Phase 3:** Migration `0003`, batch sync & delta pull API, Service Worker & `/offline`, user-scoped Dexie IndexedDB, `OutboxSyncEngine`, Storage & Offline settings.
- **2026-12-24 — Phase 4:** Migration `0004` applied live to Supabase, coturn ephemeral TURN creds, authenticated `webrtc:signal` relay, modular WebRTC engine, ECDSA P-256 device fingerprint, online & offline QR pairing with multi-part chunking & replay protection, `/nearby` dashboard, adaptive `/chats` integration, 28/28 passing tests.


---

## Phase 5: Native Mobile Application & Nearby Radio Communication (2026-12-24)

**Status:** Code & Architecture Complete — Physical Hardware Build/Radio QA Pending (Windows workstation; 0 physical devices attached; no macOS/Xcode locally).

- **New packages & apps:**
  - `packages/protocol/src/nearby-protocol.ts` (+ Vitest suite) — canonical v1 length-prefixed wire protocol, anonymous `ND1:` discovery tags, version negotiation, delivery ACK integrity rules, error normalization, attachment validation.
  - `packages/shared-types/src/mobile.ts` — push token registration & privacy-safe push payload contracts.
  - `packages/native-nearby/` — Expo Modules API native package (`NativeNearbyTransportAdapter` + real Android Kotlin `com.google.android.gms:play-services-nearby:19.3.0`, `NodusNearbyForegroundService`, `NodusKeystore` + real iOS Swift `Network.framework` `includePeerToPeer`, `CoreBluetooth`, conditional `WiFiAware`, `NodusKeychain` — zero deprecated `MultipeerConnectivity`).
  - `apps/mobile/` — Expo Router React Native app (New Architecture `newArchEnabled: true`, Frosted Lens glassmorphic UI, dark/light + 6 accents, `expo-sqlite` offline DB with schema/ID parity with web Dexie, Socket.IO realtime, single-flight outbox sync, `expo-notifications`, QR camera pairing, full Nearby dashboard).
- **Database & API:**
  - `db/migrations/0005_phase5_mobile_push.sql` (+ `.down.sql`): `public.push_tokens` with RLS (pending live Supabase apply).
  - `POST /api/v1/devices/push-token`, `DELETE /api/v1/devices/push-token/:deviceId` (returns masked `tokenPreview` only).
- **New docs:** `NATIVE_ANDROID_ARCHITECTURE.md`, `NATIVE_IOS_ARCHITECTURE.md`, `NATIVE_NEARBY_PROTOCOL.md`, `MOBILE_PERMISSION_MATRIX.md`, `MOBILE_BUILD_GUIDE.md`, `CROSS_PLATFORM_COMPATIBILITY.md`.
- **Honest pending items:** Physical Android APK build & 2-phone Nearby QA, macOS/EAS iOS build & iPhone QA, physical Android↔iPhone interoperability QA, SQLCipher local DB encryption evaluation, and Phase 6 (store-and-forward mesh relay).


---

## Phase 6: Store-and-Forward Mesh Messaging Network (2026-12-24)
**Status:** Core DTN Engine, Simulator, DB Migration, API Bridge, Web `/mesh` Dashboard & Mobile Mesh UI Complete — Physical Multi-Device Radio QA Pending.
- Added `packages/mesh-core/` (`MeshBundle`, WebCrypto ECDH-P256+AES-256-GCM sealing, `MeshBundleStore` w/ priority eviction protecting own outgoing messages, `Direct`/`Epidemic`/`Spray-and-Wait`/`Adaptive` routers, `MeshNetworkEngine`, `simulator.ts`, comprehensive Vitest tests).
- Added `db/migrations/0006_phase6_mesh.sql` (+ `.down.sql`) and `/api/v1/mesh/*` REST relay bridge (`preferences`, `bundles`, `bundles/inbox`, `acknowledgements`, `messages/:id/route`, `diagnostics`) with `mesh.test.ts`.
- Added Web **Mesh** navigation item & `/mesh` dashboard (`apps/web/src/app/(app)/mesh/page.tsx`) and Mobile `mesh-sqlite.ts` + `apps/mobile/app/mesh.tsx`.
- Added docs: `MESH_ROUTING_SPECIFICATION.md`, `MESH_BUNDLE_PROTOCOL.md`, `RELAY_SECURITY_POLICY.md`, `MESH_RESOURCE_LIMITS.md`, `MESH_TESTING_REPORT.md`.


---

## Phase 7: Advanced Groups, Communities & Decentralized Spaces (2026-12-24)
**Status:** Complete (Automated Verification Passed; MLS RFC 9420 TreeKEM execution & physical multi-phone radio QA explicitly documented as pending).
- Added `packages/shared-types/src/groups.ts` (RBAC matrix, schemas, `GROUP_SOCKET_EVENTS`).
- Added `db/migrations/0007_phase7_groups_communities.sql` (+ `.down.sql`): 14 normalized tables with RLS & hashed invite tokens.
- Added `/api/v1/groups/*` & `/api/v1/communities/*` (`groups-store.ts`, `pg-groups-store.ts`, `groups.routes.ts`) + `apps/api/src/groups.test.ts`.
- Upgraded Web `/groups` (`apps/web/src/app/(app)/groups/page.tsx`) and added Mobile `apps/mobile/app/groups.tsx` — opening any group/channel directly inside the unified `/chats` / `chat/[id]` timeline.
- Added [GROUPS_AND_COMMUNITIES_ARCHITECTURE.md](file:///c:/xampp/htdocs/chaat/GROUPS_AND_COMMUNITIES_ARCHITECTURE.md).


---

## Phase 8: Voice & Video Communication (2026-12-24)
**Status:** Core 1:1 WebRTC Calling, Signaling, Call History, Privacy, State Machine & LiveKit SFU Architecture Complete — Physical Multi-Device & LiveKit/TURN Server QA Pending.
- Added `packages/shared-types/src/calls.ts` (15-state call machine, 20 signaling events, `classifyCallQuality`, privacy & room schemas).
- Added `db/migrations/0008_phase8_calls.sql` (+ `.down.sql`): 5 RLS-enabled tables referencing canonical `conversations(id)`.
- Added `/api/v1/calls/*` (`calls-store.ts`, `pg-calls-store.ts`, `calls.routes.ts`), `call:signal` in `socket-server.ts`, and `apps/api/src/calls.test.ts`.
- Added Web `CallProvider` (real `getUserMedia`, `RTCPeerConnection`, voice→video upgrade, `getDisplayMedia` screen sharing, live `getStats()` quality indicator, incoming/active/minimized call dock), Voice/Video buttons in `/chats` header, Web `/calls` page, and Mobile `apps/mobile/app/calls.tsx`.
- Added [CALLING_ARCHITECTURE.md](file:///c:/xampp/htdocs/chaat/CALLING_ARCHITECTURE.md).


---

## Phase 9: AI-Powered Communication & Smart Assistant (2026-12-24)
**Status:** Complete (Provider-Independent Backend, Privacy/Safety Layer, Web `/ai` Hub & Mobile `app/ai.tsx` Verified; Live Provider API Keys & Native On-Device Models Pending Configuration).
- Added `packages/shared-types/src/ai.ts`, `db/migrations/0009_phase9_ai.sql` (+ `.down.sql`).
- Added `apps/api/src/modules/ai/` (`ai-providers.ts` w/ Gemini, OpenAI-compatible & Ollama adapters, `ai-safety.ts` XML isolation & injection flagging, `ai.routes.ts`), `ai-store.ts`, `pg-ai-store.ts`, and `apps/api/src/ai.test.ts`.
- Added Web `/ai` Hub (`apps/web/src/app/(app)/ai/page.tsx`) and Mobile `apps/mobile/app/ai.tsx`.
- Added [AI_ARCHITECTURE.md](file:///c:/xampp/htdocs/chaat/AI_ARCHITECTURE.md).


---

## Phase 10: Advanced Privacy, Security, Trust & Digital Identity (2026-12-24)
**Status:** Complete (Final Phase of Defined Roadmap — Automated Checks Passing; Independent Audit, Credential Rotation & Full E2EE Ratchet/MLS/SFrame Explicitly Tracked Open).
- **Security bug fixed:** Cross-account `deviceId` collision in `pg-store.ts` `bootstrapAccount` now issues an isolated UUID on conflict with another user.
- Added `packages/shared-types/src/security.ts`, `db/migrations/0010_phase10_security.sql` (+ `.down.sql`, 10 RLS-enabled tables).
- Added RFC 6238 TOTP & single-use SHA-256 recovery codes (`totp.ts`), `redactSecurityObject()`, `/api/v1/security/*` (`security-store.ts`, `pg-security-store.ts`, `security.routes.ts`), and `security.test.ts`.
- Added Web Trust & Security Centre (`/security`) and Mobile `app/security.tsx`.
- Added [THREAT_MODEL_AND_RISK_REGISTER.md](file:///c:/xampp/htdocs/chaat/THREAT_MODEL_AND_RISK_REGISTER.md) and [INCIDENT_RESPONSE_AND_GOVERNANCE.md](file:///c:/xampp/htdocs/chaat/INCIDENT_RESPONSE_AND_GOVERNANCE.md).
- **Secret scan:** Confirmed zero hardcoded API keys/tokens in source code or `.env.example`.
