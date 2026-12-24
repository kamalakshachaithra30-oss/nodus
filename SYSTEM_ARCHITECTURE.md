# SYSTEM_ARCHITECTURE.md — Nodus

> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Status:** Complete  
> **Companion Docs:** [PRODUCT_REQUIREMENTS.md](file:///c:/xampp/htdocs/chaat/PRODUCT_REQUIREMENTS.md), [DATABASE_SCHEMA.md](file:///c:/xampp/htdocs/chaat/DATABASE_SCHEMA.md), [API_SPECIFICATION.md](file:///c:/xampp/htdocs/chaat/API_SPECIFICATION.md), [OFFLINE_MESH_ARCHITECTURE.md](file:///c:/xampp/htdocs/chaat/OFFLINE_MESH_ARCHITECTURE.md), [SECURITY_ARCHITECTURE.md](file:///c:/xampp/htdocs/chaat/SECURITY_ARCHITECTURE.md)

---

## 1. High-Level System Overview

Nodus uses a modular **pnpm monorepo** separating the Next.js web application, Node.js real-time API service, future native mobile apps, and shared TypeScript/protocol packages. All clients converge on **one backend API contract**, **one relational data model**, and **one transport-independent messaging protocol**.

```mermaid
flowchart TB
    subgraph Clients["Clients (Shared Protocol & Unified Inbox)"]
        WEB["Web / PWA<br/>(Next.js + React + TS + SW + IndexedDB)"]
        AND["Android App (Phase 5)<br/>(Expo RN + Kotlin Nearby/Wi-Fi Direct)"]
        IOS["iOS App (Phase 5)<br/>(Expo RN + Swift Network.framework)"]
    end

    subgraph Edge["Direct & Local Transports"]
        P2P["WebRTC Data Channels / LAN<br/>(QR Pairing + ICE)"]
        MESH["Store-and-Forward Mesh<br/>(Encrypted Multi-Hop Envelopes)"]
    end

    subgraph Backend["Backend Services"]
        API["Nodus API & Socket.IO Server<br/>(Node.js 24 + Express 5 + TS)"]
        REDIS[("Redis / Upstash<br/>Presence, Pub/Sub, Rate Limits, Cache")]
    end

    subgraph Data["Persistence & Identity"]
        AUTH["Supabase Auth<br/>(JWT, OAuth, Email Verify, OTP)"]
        PG[("PostgreSQL 16+ / Supabase<br/>RLS + Migrations + Full-Text Search")]
        OBJ[("Cloudflare R2 / Supabase Storage<br/>Signed URLs + Media + Thumbnails")]
    end

    subgraph OptAI["Optional AI Layer (Phase 9, Consent-Gated)"]
        AI["AI Orchestrator Module<br/>(Provider Adapter / Local Option)"]
    end

    WEB <-->|HTTPS REST + WSS Socket.IO| API
    AND <-->|HTTPS REST + WSS Socket.IO| API
    IOS <-->|HTTPS REST + WSS Socket.IO| API

    WEB <-->|Direct P2P| P2P
    AND <-->|Nearby / Mesh| MESH
    IOS <-->|Nearby / Mesh| MESH
    P2P -.->|Sync on reconnect| API
    MESH -.->|Sync on reconnect| API

    WEB -->|Auth flows| AUTH
    AND -->|Auth flows| AUTH
    IOS -->|Auth flows| AUTH

    API -->|JWT verify / JWKS| AUTH
    API <--> PG
    API <--> REDIS
    API -->|Presigned URLs| OBJ
    WEB -.->|Direct signed PUT/GET| OBJ
    API -.->|Explicit user consent only| AI
```

---

## 2. Architecture Decision Records (ADR Summary)

| ADR | Decision | Rationale | Alternatives Considered |
|---|---|---|---|
| **ADR-001** | **pnpm monorepo** with `apps/*` and `packages/*` | Shared types, Zod schemas, and messaging protocol across web, API, and mobile without duplication; fast symlinked installs | Polyrepo (drift risk), npm workspaces (slower/stricter dep graph needed) |
| **ADR-002** | **Next.js (App Router) + React + TypeScript strict** | Excellent PWA/SSR/landing performance, Vercel zero-config free tier, clean layout nesting for 18 app modules | Vite SPA (weaker SEO/landing SSR) |
| **ADR-003** | **Modular Express 5 + Socket.IO 4 (TypeScript)** | Lightweight memory footprint for free-tier hosting (Render 512MB), transparent middleware, clean domain-module structure, mature Socket.IO ecosystem | NestJS (heavier DI/boilerplate for Phase 1), pure serverless (cannot maintain persistent Socket.IO/presence) |
| **ADR-004** | **Supabase PostgreSQL + Auth + Storage (with R2 option)** | Free-tier Postgres 16 with RLS, managed Auth (email verify, OAuth, OTP), S3-compatible media storage; standard SQL migrations keep zero vendor lock-in | Self-hosted Postgres + custom auth (higher security risk & ops cost) |
| **ADR-005** | **Upstash Redis (or standard Redis via `ioredis`)** | Serverless/free-tier compatible Redis for presence TTLs, Socket.IO Redis adapter for horizontal scale, sliding-window rate limiting, hot caching | In-memory Map (fails across instances & restarts) |
| **ADR-006** | **Canonical `client_msg_id` (UUIDv7) + Idempotency Keys** | Time-ordered, globally unique client-generated IDs enable offline creation, zero-duplicate retries across cloud/P2P/mesh, and cursor pagination stability | Auto-increment BIGINT (breaks offline creation & causes ID collisions) |
| **ADR-007** | **TanStack Query + Zustand + IndexedDB (Dexie)** | Server state cached/invalidated via TanStack Query; ephemeral UI/connection state in Zustand; durable offline messages/outbox in IndexedDB (Phase 3) | Redux Toolkit (excess boilerplate for mixed server/local state) |
| **ADR-008** | **Expo React Native + native Kotlin/Swift modules (Phase 5)** | Rapid shared UI & JS business logic while keeping full native access to Google Nearby Connections, Wi-Fi Direct, and Apple Network.framework | Pure Expo Go (cannot run native nearby/mesh APIs), Flutter (doesn't share TS protocol code directly) |

---

## 3. Target Repository Folder Structure

```text
chaat/                              # Repository root (Nodus monorepo)
├── PRODUCT_REQUIREMENTS.md         # Phase 0 docs (root for fast discovery)
├── SYSTEM_ARCHITECTURE.md
├── DATABASE_SCHEMA.md
├── API_SPECIFICATION.md
├── DESIGN_SYSTEM.md
├── DEVELOPMENT_ROADMAP.md
├── SECURITY_ARCHITECTURE.md
├── OFFLINE_MESH_ARCHITECTURE.md
├── TESTING_STRATEGY.md
├── PROGRESS_TRACKER.md
│
├── package.json                    # Root pnpm workspace scripts
├── pnpm-workspace.yaml
├── .gitignore
├── .env.example                    # Documented env vars (never commit .env)
├── docker-compose.yml              # Optional local Postgres/Redis/API stack
│
├── apps/
│   ├── web/                        # Next.js App Router (Frontend + PWA)
│   │   ├── public/
│   │   │   ├── icons/              # PWA icons & Nodus brand SVGs
│   │   │   └── manifest.webmanifest
│   │   └── src/
│   │       ├── app/
│   │       │   ├── (marketing)/    # Landing page, privacy, security overview
│   │       │   ├── (auth)/         # Login, register, verify-email, callback, reset
│   │       │   ├── (app)/          # Authenticated responsive glass shell
│   │       │   │   ├── home/
│   │       │   │   ├── chats/
│   │       │   │   ├── contacts/
│   │       │   │   ├── groups/
│   │       │   │   ├── spaces/
│   │       │   │   ├── calls/
│   │       │   │   ├── nearby/
│   │       │   │   ├── ai/
│   │       │   │   ├── tasks/
│   │       │   │   ├── calendar/
│   │       │   │   ├── notes/
│   │       │   │   ├── files/
│   │       │   │   ├── discover/
│   │       │   │   ├── saved/
│   │       │   │   ├── notifications/
│   │       │   │   ├── profile/
│   │       │   │   ├── settings/
│   │       │   │   └── admin/
│   │       │   ├── layout.tsx
│   │       │   └── globals.css     # Design tokens & glassmorphic utilities
│   │       ├── components/
│   │       │   ├── ui/             # Reusable glass primitives (buttons, modals, inputs, cards)
│   │       │   ├── layout/         # App shell, sidebar, bottom nav, ambient background
│   │       │   ├── brand/          # Nodus logo, emblem, theme/accent switcher
│   │       │   └── chat/           # (Phase 2+) timeline, composer, transport badge
│   │       ├── lib/
│   │       │   ├── api-client.ts   # Typed fetch wrapper w/ token refresh & error normalization
│   │       │   ├── supabase/       # Browser & server Supabase Auth clients
│   │       │   ├── socket/         # (Phase 2+) Socket.IO client singleton
│   │       │   ├── transport/      # (Phase 3–4+) Unified Adaptive Communication Engine
│   │       │   └── db/             # (Phase 3+) IndexedDB / Dexie schema & outbox
│   │       ├── stores/             # Zustand client state (theme, layout, transport status)
│   │       └── hooks/              # Query & UI hooks
│   │
│   ├── api/                        # Node.js 24 + Express 5 + Socket.IO 4 backend
│   │   ├── Dockerfile              # Multi-stage production container
│   │   └── src/
│   │       ├── server.ts           # HTTP + Socket.IO bootstrap & graceful shutdown
│   │       ├── app.ts              # Express app factory (testable via Supertest)
│   │       ├── config/             # Zod-validated env, logger (pino), db/redis pools
│   │       ├── middleware/         # auth, rbac, rateLimit, validate, errorHandler, requestId
│   │       ├── realtime/           # Socket.IO auth, Redis adapter, room mgmt, event handlers
│   │       └── modules/
│   │           ├── health/         # /health/live, /health/ready
│   │           ├── auth/           # Session registration, device binding, logout/revoke
│   │           ├── profiles/       # Profile CRUD, username availability, avatar URLs
│   │           ├── settings/       # User preferences (theme, privacy, relay limits, AI consent)
│   │           ├── devices/        # Device list, push subscriptions, key bundles
│   │           ├── contacts/       # (Phase 2) discovery, requests, blocks
│   │           ├── conversations/  # (Phase 2/7) 1:1, groups, members, mute/archive
│   │           ├── messages/       # (Phase 2) send, paginate, edit, delete, react, receipts
│   │           ├── media/          # (Phase 8) signed R2/Supabase URLs, quotas
│   │           ├── spaces/         # (Phase 7) communities, channels, roles
│   │           ├── productivity/   # (Phase 8) tasks, reminders, notes, events, bookmarks
│   │           ├── notifications/  # (Phase 2/7) feed, read state, prefs
│   │           ├── relay/          # (Phase 6) encrypted relay upload/pull, ACKs, quotas
│   │           ├── ai/             # (Phase 9) consent-gated AI adapter
│   │           └── admin/          # (Phase 7/10) reports, moderation, audit logs
│   │
│   └── mobile/                     # (Phase 5) Expo React Native + native modules
│       ├── app/
│       └── modules/
│           ├── nodus-nearby-android/ # Kotlin: Google Nearby Connections + Wi-Fi Direct
│           └── nodus-nearby-ios/     # Swift: Network.framework + Multipeer/Wi-Fi Aware
│
├── packages/
│   ├── shared-types/               # Domain DTOs, API envelopes, Zod schemas, enums
│   ├── protocol/                   # Envelope format, state machine, dedup, routing logic
│   └── config/                     # Shared tsconfig.base.json, eslint config
│
└── db/
    ├── migrations/                 # Sequential SQL files (0001_initial_schema.sql, ...)
    └── seeds/                      # Opt-in dev-only seed scripts (never auto-run in prod)
```

---

## 4. Backend Module Pattern

Every module inside `apps/api/src/modules/<domain>/` follows a strict 5-layer separation:

1. `*.routes.ts` — Express router, attaches `authenticate`, `requireRole`, `rateLimit`, and `validate(zodSchema)`.
2. `*.controller.ts` — Parses validated request, calls service, shapes standard API envelope response.
3. `*.service.ts` — Pure business rules, authorization checks (conversation/Space membership), idempotency, emits domain events to Socket.IO/Redis.
4. `*.repository.ts` — Parameterized SQL queries (`pg` pool) with zero string interpolation.
5. `*.test.ts` — Unit & integration tests targeting the module.

No controller touches SQL directly; no repository constructs HTTP responses.

---

## 5. Environment & Runtime Topology

### Detected Development Environment (2026-12-22)
- **OS:** Windows (`C:\xampp\htdocs\chaat`)
- **Node.js:** `v24.18.1`
- **npm:** `12.0.2`
- **pnpm:** `12.21.0`
- **Git:** Installed (repository not yet initialized)
- **Docker / psql / redis-server:** Not detected in PATH

### Development & Production Hosting Plan (Free-Tier Friendly)
| Layer | Local Dev | Staging / Production |
|---|---|---|
| **Web Frontend** | `pnpm --filter @nodus/web dev` (`localhost:3000`) | Vercel (Next.js Edge/Node, automatic HTTPS) |
| **API & Socket.IO** | `pnpm --filter @nodus/api dev` (`localhost:4000`) | Render Web Service (Dockerized Node.js 24, persistent WSS) |
| **PostgreSQL** | Supabase free-tier dev project (or local Docker PG 16) | Supabase PostgreSQL (daily backups, connection pooler) |
| **Authentication** | Supabase Auth (Email Verify + OAuth) | Supabase Auth (custom SMTP for prod email deliverability) |
| **Redis** | Upstash Redis free tier (or local Docker Redis 7) | Upstash Redis (TLS `rediss://`) |
| **Object Storage** | Supabase Storage bucket (private) | Cloudflare R2 (zero egress) or Supabase Storage |
| **Observability** | Structured JSON logs (`pino`) + request IDs | Render logs + Sentry free tier + `/health/ready` uptime check |

---

## 6. Key Cross-Cutting Flows

### 6.1 Authenticated Request Lifecycle
1. Client sends `Authorization: Bearer <supabase_access_token>` and `X-Device-Id: <uuid>`.
2. API `authenticate` middleware verifies JWT signature via Supabase JWKS / JWT secret (cached, zero per-request DB call for signature verification).
3. Verifies device session is not revoked (Redis cache backed by `device_sessions` table).
4. Attaches `req.auth = { userId, deviceId, sessionId, role }`.
5. Zod validates `body`, `query`, and `params`.
6. Service enforces resource-level RBAC (e.g., conversation membership) before querying/mutating data.
7. Returns standardized JSON envelope `{ ok: true, data, meta }` or `{ ok: false, error: { code, message, details, requestId } }`.

### 6.2 Real-Time Presence & Fanout (Phase 2+)
- Each user device connects via Socket.IO with JWT handshake auth.
- Socket joins private room `user:<userId>` and subscribed conversation rooms `conv:<conversationId>` (verified against DB membership on join).
- Presence key `presence:user:<userId>` maintained in Redis SET of active `deviceId`s with 60s heartbeat TTL so disconnecting one device keeps the user online on another.
- Multi-instance API scaling uses `@socket.io/redis-adapter`.

### 6.3 Unified Route Selection (Overview — details in `OFFLINE_MESH_ARCHITECTURE.md`)
```text
Outgoing message created locally with UUIDv7 client_msg_id
  ├── Is destination reachable on healthy Direct P2P (LAN/Nearby) AND payload allowed?
  │     └── Send via P2P Data Channel (lowest latency, works with zero internet)
  ├── Is Cloud Socket.IO connected & authenticated?
  │     └── Send via Cloud (persisted + multi-device sync + push wake)
  ├── Are consented Mesh Relay peers reachable AND user allows relay?
  │     └── Wrap in signed, E2EE envelope & hand to relay queue
  └── Always persist in local Outbox (IndexedDB/SQLite) until verified ACK arrives
```

---

## 7. Scalability Path

- **0–5k users:** Single Render instance, Supabase Free/Pro PG with PgBouncer, Upstash Redis Free, Cloudflare R2.
- **5k–100k users:** Multiple API containers behind load balancer with Socket.IO Redis adapter; read replicas for search/analytics; table partitioning on `messages` by month (`created_at`) if volume exceeds 50M rows; dedicated worker process for push notifications, media thumbnailing, and relay expiry GC.
- **100k+ users:** Regional Socket.IO edge pods, dedicated pgBouncer pools, Elasticsearch/Typesense or partitioned GIN indexes for message search, S3/R2 CDN caching, formal third-party E2EE & penetration audit.

---

## 8. Web vs. Native Compatibility Strategy

| Capability | Web / PWA (Desktop & Mobile) | Android Native (Kotlin, Phase 5) | iOS Native (Swift, Phase 5) |
|---|---|---|---|
| Cloud Chat, Workspaces, Spaces | Full | Full | Full |
| Offline Shell & Outbox Sync | Service Worker + IndexedDB (Background Sync Chromium only; foreground fallback Safari/FF) | SQLite + WorkManager | SQLite + BGTaskScheduler |
| Direct Nearby P2P | WebRTC Data Channels (QR / local signaling / same LAN) | Google Nearby Connections + Wi-Fi Direct | Network.framework + MultipeerConnectivity / Wi-Fi Aware |
| Background Multi-Hop Mesh | **Not supported** by browser sandboxes (documented clearly in UI) | Foreground service + Nearby Connections | Best-effort foreground / OS-permitted background modes |
| Push Notifications | Web Push (VAPID, iOS 16.4+ PWA) | FCM | APNs |

## 9. Phase 1 Implementation Notes (2026-12-22)

- **Monorepo Active:** `pnpm` workspace (`@nodus/config`, `@nodus/shared-types`, `@nodus/protocol`, `@nodus/api`, `@nodus/web`) builds cleanly via `pnpm build`.
- **Middleware Protection:** `apps/web/src/middleware.ts` refreshes Supabase SSR cookies and protects all workspace routes when Supabase env vars are configured; when unconfigured during initial setup, it permits shell inspection with an explicit warning banner (`ConfigurationNotice`) and refuses to fake auth.
- **API Architecture:** `createApp(deps)` in `apps/api/src/app.ts` uses dependency injection for `store`, `redis`, and `tokenVerifier`, enabling fast Supertest integration tests without altering production `PostgresStore` behavior.
- **Security Headers:** Configured at both Next.js (`next.config.ts`) and Express (`helmet`) layers.
- **Honest Transport Readiness:** `apps/web/src/lib/transport/index.ts` reports actual browser API availability (`online`, `indexedDB`, `serviceWorker`, `RTCPeerConnection`, `crypto.subtle`) and explicitly marks `nearby_native` and `mesh_relay` as unavailable in browsers.

---

## 10. Phase 2 Real-Time Messaging Notes (2026-12-22)

- **Single Canonical Store:** `PostgresMessagingStore` (`apps/api/src/repositories/pg-messaging-store.ts`) persists all messages under `messages` with `UNIQUE (conversation_id, sender_id, client_msg_id)` and `origin_transport`, keeping one timeline ready for Phase 3–6 transports.
- **Socket.IO Topology:** `attachSocketServer` (`apps/api/src/realtime/socket-server.ts`) authenticates every handshake with JWT + active session revocation, joins each socket into private `user:<userId>` room (enabling automatic multi-device fanout), verifies membership before joining `conv:<conversationId>`, and optionally attaches `@socket.io/redis-adapter` when `REDIS_URL` is ready.
- **True Delivery Semantics:** Server sends ONLY `server_stored` on `message:send` ACK. `delivered` is recorded and emitted **only** after a recipient's device emits `message:delivered` upon actually receiving the frame.

---

## 11. Phase 3 Offline-First Web Notes (2026-12-24)

- **Write-Local-First Pipeline:** Outgoing messages persist atomically to IndexedDB (`messages` + `outbox`) inside a single Dexie transaction *before* any network call. `Socket.IO` or `OutboxSyncEngine` (`POST /api/v1/messages/sync`) promotes them to `server_stored` upon verified ACK.
- **Service Worker Isolation:** `apps/web/public/sw.js` caches only app shell routes and static assets — never `/api/v1/*`, `/socket.io`, `/auth/*`, or Supabase origins. Updates wait for explicit `SKIP_WAITING` confirmation.
- **Connectivity Accuracy:** `apps/web/src/lib/offline/connectivity.ts` combines `navigator.onLine`, active `/api/v1/health/live` probing, and Socket.IO state to derive 6 truthful states (`online_synced`, `online_syncing`, `connected_pending`, `offline`, `reconnecting`, `server_unavailable`).

---

## 12. Phase 4 WebRTC Nearby Notes (2026-12-24)

- **Decoupled Engine:** All WebRTC logic lives under `apps/web/src/lib/nearby/` (`identity.ts`, `qr-codec.ts`, `ice-config.ts`, `data-channel-manager.ts`, `peer-connection-manager.ts`, `nearby-provider.tsx`) — zero `RTCPeerConnection` orchestration inside React view components.
- **Signaling vs. Data:** Socket.IO `webrtc:signal` exchanges only SDP/ICE frames between authorized peers (trusted pair or active unexpired pairing request). Chat messages travel directly over ordered `RTCDataChannel` when open and persist into the exact same IndexedDB `messages` table using original `conversationId` and `clientMsgId`.
- **Glare & Lifecycle:** Deterministic polite peer selection (`localUserId < peerUserId`), ICE restart on `failed`, max 6 concurrent peers, and periodic `getStats()` reporting candidate category (`host`/`srflx`/`relay`) without exposing raw private IPs in UI.






---

## Phase 5 Architecture Extension (Web + Android + iOS)
- Added `packages/native-nearby` (Expo Modules API bridging Android Kotlin `play-services-nearby` & iOS Swift `Network.framework` + `CoreBluetooth` + optional `WiFiAware`) and `apps/mobile` (Expo Router, React Native New Architecture, `expo-sqlite`).
- Web, Android, and iOS share identical `@nodus/shared-types` and `@nodus/protocol` contracts, canonical UUIDv7 `clientMsgId`, and `/api/v1/messages/sync` backend endpoints.


---

## Phase 6 Mesh Implementation Summary (2026-12-24)
- Implemented `@nodus/mesh-core` with `MeshBundle` v1, `Adaptive`/`Spray-and-Wait`/`Epidemic`/`Direct` routing, 6-state ACK propagation, WebCrypto sealing, crash-safe quota store, and multi-hop DTN simulator.
- Extended backend (`0006_phase6_mesh.sql` + `/api/v1/mesh`), Web (`/mesh` dashboard + honest topology + route lookup), and Mobile (`mesh-sqlite.ts` + `app/mesh.tsx`).


---

## Phase 7 Architecture Summary (2026-12-24)
- See `GROUPS_AND_COMMUNITIES_ARCHITECTURE.md`. Every group and community channel wraps a canonical `public.conversations` row (`type='group'` / `'channel'`), preserving one unified inbox and transport engine.


---

## Phase 8 Architecture Extension (2026-12-24)
- See `CALLING_ARCHITECTURE.md`. LiveKit selected as scalable group SFU; 1:1 calls use direct WebRTC (`RTCPeerConnection`) with STUN/coturn TURN fallback and zero reliance on delayed store-and-forward mesh.


---

## Phase 9 Architecture Extension (2026-12-24)
- See `AI_ARCHITECTURE.md`. Provider-independent `AiOrchestrator` supports Gemini, OpenAI-compatible endpoints, and self-hosted Ollama without coupling UI components to any single vendor.


---

## Phase 10 Complete (Roadmap Final Milestone — 2026-12-24)
- Completed Trust & Security Centre (`/security` Web + `app/security.tsx` Mobile), migration `0010`, `/api/v1/security/*`, formal threat model, risk register, and incident response playbook across the unified Nodus platform.
