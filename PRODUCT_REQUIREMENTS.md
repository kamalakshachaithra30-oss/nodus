# PRODUCT_REQUIREMENTS.md — Nodus

> **Product Name:** Nodus  
> **Tagline:** *One Account. One Inbox. One Conversation. Every Connection.*  
> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Status:** Complete — Awaiting Phase 1 Approval  
> **Date:** 2026-12-22

---

## 1. Executive Summary & Vision

**Nodus** is a next-generation, transport-independent unified communication, collaboration, and productivity platform. It brings the immediacy and simplicity of modern messaging together with adaptive multi-transport networking (Internet, Offline Local Queue, Direct Nearby P2P, and Store-and-Forward Mesh), integrated Conversation Workspaces, Communities (Spaces), and privacy-respecting AI assistance.

Nodus is **not** a WhatsApp clone. It introduces an original brand identity (**Nodus**), an original **Frosted Lens** glassmorphic design language, a unified transport badge and routing inspector, and a seamless conversation-to-workspace model where any chat can evolve into an organized hub for tasks, notes, reminders, events, and files.

### Core Product Philosophy

**One Account. One Inbox. One Conversation. Every Connection.**

A user never selects between an "Online Chat", an "Offline Chat", a "Nearby Chat", or a "Mesh Chat". Every conversation has a single canonical `conversation_id`, a single unified chronological timeline, and a single identity. Beneath the surface, the **Unified Adaptive Communication Engine** selects the best verified transport route available at any moment:

1. **Internet (Cloud):** WebSocket (Socket.IO) + HTTPS REST API with persistent PostgreSQL storage and Redis presence.
2. **Offline (Store-and-Queue):** Local IndexedDB/SQLite history, offline composer drafts, outbox queue, and automatic background sync when any route becomes available.
3. **Nearby (Direct P2P):** WebRTC Data Channels with QR-code/LAN pairing on web; Google Nearby Connections / Wi-Fi Direct on Android; Apple Network.framework / MultipeerConnectivity / Wi-Fi Aware (where supported) on iOS.
4. **Mesh (Store-and-Forward):** Encrypted, signed, multi-hop envelopes relayed across consented intermediary devices with hop limits, expiry, duplicate suppression, and cryptographic delivery acknowledgements.

---

## 2. Target Audience & Use Cases

| Persona | Primary Needs | Key Nodus Capabilities |
|---|---|---|
| **Everyday Users & Families** | Fast, private, reliable messaging even on spotty networks | Unified inbox, media/voice notes, read receipts, offline queueing |
| **Students & Campus Communities** | Lecture halls, basements, hostels with weak signal; club coordination | Nearby/LAN/Mesh fallback, Spaces with channels, shared notes, events, tasks |
| **Field Teams & Event Crews** | Coordination at festivals, construction sites, remote trips, emergencies | Direct P2P & multi-hop mesh relays, verified delivery states, battery-aware relay caps |
| **Remote & Hybrid Teams** | Turn chat decisions into tracked work without tool sprawl | Conversation Workspaces (tasks linked to source messages, shared notes, calendar, files) |
| **Privacy-Conscious Professionals** | Strong security, no silent data harvesting, transparent AI consent | Signal-style E2EE architecture, device management, opt-in AI Hub consent gates |
| **Community & Org Admins** | Structured governance across large groups | Role-based Spaces, moderation queue, reporting, audit logs, Admin module |

---

## 3. Product Goals & Non-Goals

### Goals
- Single canonical conversation timeline across all 4 transport modes.
- True production backend (real auth, real PostgreSQL, real Redis, real object storage) — zero mocked production flows.
- Distinct, legible, accessible **Frosted Lens** glassmorphic UI with dark/light modes and customizable accent themes.
- Full responsiveness from `320px` small phones through `1920px+` ultra-wide monitors, installable PWA, and native Android/iOS apps (Phase 5).
- End-to-end encrypted private messaging and relay-blind mesh envelopes using vetted cryptographic libraries (no custom cryptography).
- Honest platform boundaries: never advertise background Bluetooth/mesh capabilities in browsers where browsers forbid them.
- Progressive, phase-gated delivery where each phase builds, passes automated tests, and preserves prior phases.

### Non-Goals (Explicit Exclusions)
- Replicating WhatsApp's UI, branding, icon, green palette, or interaction clone.
- Building an unverified custom encryption cipher or home-grown key-exchange protocol.
- Sending encrypted private conversations to external AI providers without explicit per-action/per-scope user consent.
- Shipping non-functional "placeholder" buttons, fake contacts, fake unread counts, or fabricated online statuses in production screens.
- Supporting legacy IE / unmaintained browsers lacking ES2022, WebCrypto, IndexedDB, or Service Worker APIs.

---

## 4. Complete Application Modules (18 Sections)

All 18 modules share the Frosted Lens design system, responsive shell, keyboard navigation, and unified search.

| # | Module | Route | Phase | Core Responsibilities |
|---|---|---|---|---|
| 1 | **Home** | `/home` | 1 (shell) / 7–9 (widgets) | Unified command center: pinned chats, active transport status card, due tasks, upcoming events, unread mentions, quick actions |
| 2 | **Chats** | `/chats`, `/chats/[id]` | 1 (shell) / 2 (live) | Unified inbox (1:1, groups, archived, muted), message composer, transport route indicator, reply/edit/delete/react/forward/pin/bookmark, search |
| 3 | **Contacts** | `/contacts` | 2 | Contact directory, username discovery, pending requests, QR identity card, safety number verification, blocked users |
| 4 | **Groups** | `/groups` | 7 | Multi-user group conversations, roles (owner/admin/member), invite links, member management, Sender Key E2EE readiness |
| 5 | **Spaces** | `/spaces`, `/spaces/[id]` | 7 | Public/private communities (colleges, orgs, clubs, teams), channels, announcements, moderation, shared resources |
| 6 | **Calls** | `/calls` | 9 | 1:1 & group WebRTC audio/video calls, call history, mute/camera/screen-share controls, network quality stats |
| 7 | **Nearby Connections** | `/nearby` | 4 (web) / 5–6 (native/mesh) | Peer discovery radar, QR pairing, WebRTC Data Channel pairing, LAN status, relay opt-in controls, hop/bandwidth/storage limits |
| 8 | **AI Hub** | `/ai` | 9 | Opt-in summaries, missed-message digests, transcription, translation, smart replies, action extraction, document Q&A |
| 9 | **Tasks** | `/tasks` | 8 | Personal and conversation-linked tasks, convert-message-to-task, deadlines, assignees, status filters, offline editing + sync |
| 10 | **Calendar** | `/calendar` | 8 | Events, reminders, RSVPs, linked conversations/Spaces, month/week/agenda responsive views |
| 11 | **Shared Notes** | `/notes` | 8 | Collaborative rich-text/Markdown notes tied to conversations or personal storage, version history, conflict-safe offline sync |
| 12 | **Files** | `/files` | 8 | Unified media & document vault across chats/Spaces, previews, signed downloads, offline cache toggle, quota tracking |
| 13 | **Discover** | `/discover` | 7 | Public Spaces directory, invite-code join, verified org/community badges, category filters |
| 14 | **Saved Messages** | `/saved` | 2/8 | Personal cross-device inbox & bookmarked messages/files/links/notes with tags and full-text search |
| 15 | **Notifications** | `/notifications` | 2/7 | Categorized activity feed (mentions, replies, requests, tasks, Spaces, system/security alerts), granular mute rules |
| 16 | **Profile** | `/profile` | 1 | Avatar, display name, unique `@username`, bio, status message, verified devices, QR contact card |
| 17 | **Settings** | `/settings` | 1 (core) / progressive | Appearance (dark/light/accent/motion/density), privacy & security, sessions/devices, notifications, offline storage, nearby & mesh relay limits, AI consent |
| 18 | **Administration** | `/admin` | 7/10 | Platform/Space admin dashboard: reports queue, moderation actions, user/Space status, audit logs, system health, feature flags |

---

## 5. User Roles & Permissions Matrix

### Platform-Level Roles
| Role | Description | Key Capabilities |
|---|---|---|
| `user` | Standard authenticated account | Messaging, contacts, personal productivity, joining/creating Spaces, opt-in relay |
| `moderator` | Platform trust & safety moderator | Review user reports, suspend offending public Spaces/content, view minimal abuse metadata (NEVER message plaintext if E2EE) |
| `admin` | Platform administrator | Manage platform config, feature flags, abuse enforcement, role assignment, audit logs (NEVER private E2EE keys/plaintext) |

### Conversation-Level Roles
| Role | Capabilities |
|---|---|
| `owner` (groups) | Full settings, promote/demote admins, transfer ownership, delete group |
| `admin` (groups) | Add/remove members, edit info, pin messages, manage invite links |
| `member` | Send/read messages, react, create tasks/notes (subject to settings), leave |

### Space-Level Roles
| Role | Capabilities |
|---|---|
| `owner` | Full Space & channel control, billing/quotas, role management, delete Space |
| `admin` | Manage channels, roles (below owner), moderation, announcements, events |
| `moderator` | Delete/hide reported public channel posts, mute/timeout members, resolve reports |
| `member` | Participate in allowed channels, access shared resources, RSVP events |
| `guest` | Read-only or scoped access to specifically permitted public/invited channels |

---

## 6. Functional Requirements Summary

### 6.1 Identity & Account Management (FR-ID)
- **FR-ID-01:** Register and sign in via email/password (Supabase Auth), with mandatory email verification flow.
- **FR-ID-02:** OAuth sign-in support (Google, GitHub) when provider credentials are configured.
- **FR-ID-03:** Phone OTP authentication prepared as an optional configurable provider.
- **FR-ID-04:** Unique case-insensitive `@username` handle (3–30 chars, alphanumeric + `_`), display name, bio, avatar upload with compression.
- **FR-ID-05:** Multi-device session tracking (`devices`, `device_sessions`) with ability to inspect and revoke active sessions remotely.

### 6.2 Unified Messaging (FR-MSG)
- **FR-MSG-01:** Private 1:1 conversations created idempotently for any non-blocked user pair.
- **FR-MSG-02:** Real-time text messaging with optimistic local send and server/peer reconciliation via client-generated UUIDv7 (`client_msg_id`).
- **FR-MSG-03:** Cursor-based pagination (forward and backward) for smooth scrolling across large histories.
- **FR-MSG-04:** Accurate internal & user-visible delivery states: `queued_local`, `relay_accepted`, `server_stored`, `recipient_delivered`, `read`, `failed`. Never fake `delivered`.
- **FR-MSG-05:** Typing indicators, online presence, configurable last-seen privacy, unread counters.
- **FR-MSG-06:** Replies, edits (with `edited_at` & edit history), delete-for-me / delete-for-everyone, forwarding, emoji reactions, bookmarks, pinning, message search.
- **FR-MSG-07:** Draft persistence per conversation (local + optional sync), scheduled messages, chat archive, mute (timed/indefinite), user blocking.
- **FR-MSG-08:** Rich attachments (images, videos, voice notes, documents) via signed URLs with thumbnailing, compression, and MIME/size validation.

### 6.3 Adaptive Transport & Mesh (FR-NET)
- **FR-NET-01:** Single transport abstraction (`TransportEngine`) selecting route order: Direct active socket (Cloud or LAN/P2P based on health/latency/policy) → Store-and-forward Mesh relay → Local offline queue.
- **FR-NET-02:** Automatic deduplication when a message arrives via multiple routes (e.g., first via mesh, later synced via cloud).
- **FR-NET-03:** Offline-first web shell via Service Worker + IndexedDB outbox + Background Sync (where supported).
- **FR-NET-04:** QR-code pairing & WebRTC Data Channels for browser-to-browser direct text & file transfer.
- **FR-NET-05:** Native Android/iOS bridges (Phase 5) for background-capable nearby discovery and Bluetooth/Wi-Fi peer transport.
- **FR-NET-06:** Encrypted multi-hop relay with TTL hop limit (default `5`, max `10`), expiry (default `24h`, max `72h`), relay opt-in permission, storage quota, and bandwidth cap.

### 6.4 Productivity & Conversation Workspace (FR-PROD)
- **FR-PROD-01:** Any group, Space channel, or eligible 1:1 chat exposes a side panel/tab for Tasks, Notes, Reminders, Events, Files, and Members.
- **FR-PROD-02:** Convert any message directly into a Task or Reminder preserving `source_message_id` deep-link.
- **FR-PROD-03:** Offline editing for Tasks and Shared Notes with version-based conflict detection and deterministic merge/resolution UI.

### 6.5 AI Hub (FR-AI)
- **FR-AI-01:** Disabled by default for private E2EE conversations; requires explicit opt-in consent.
- **FR-AI-02:** Summaries, missed-message catchup, voice transcription, translation, smart replies, action item extraction, document Q&A, meeting notes, personal assistant.
- **FR-AI-03:** Transparent data-usage indicator showing whether processing is local or external API and which message scope is sent.

---

## 7. Non-Functional Requirements (NFR)

| Category | Requirement Target |
|---|---|
| **Performance (Web)** | LCP < 2.5s (4G), INP < 200ms, CLS < 0.1; 60fps scroll on 1,000+ cached messages (virtualized list) |
| **Messaging Latency** | Cloud 1:1 P95 < 250ms intra-region; Direct WebRTC P2P < 80ms on LAN |
| **Responsiveness** | Zero horizontal overflow at `320px, 360px, 375px, 390px, 414px, 480px, 768px, 1024px, 1280px, 1440px, 1920px+`; safe-area insets & virtual keyboard handling |
| **Accessibility** | WCAG 2.1 AA contrast (min 4.5:1 body text over glass surfaces), keyboard navigation, focus rings, `prefers-reduced-motion` support |
| **Reliability** | At-least-once transport delivery with exactly-once UI/DB deduplication; graceful reconnection with exponential backoff + jitter |
| **Security** | Zero hardcoded secrets; TLS 1.3 / WSS; Zod validation on all inputs; RBAC + RLS; CSPRNG IDs; audited E2EE design |
| **Cost Efficiency** | Runs on free/low-cost tiers during dev & MVP (Vercel Hobby, Render Free/Starter, Supabase Free, Upstash Redis Free, Cloudflare R2 Free tier) |
| **Browser Support** | Latest 2 versions of Chrome, Edge, Firefox, Safari (macOS/iOS), Chrome for Android |

---

## 8. Success Criteria (MVP Milestones)

1. **Phase 1 Gate:** Authenticated user can register, verify email, log in/out, edit profile, switch dark/light/accent themes, inspect active sessions, and navigate all responsive layouts (320px–1920px) backed by real database & auth.
2. **Phase 2 Gate:** Two separate real accounts on two browsers/devices exchange real-time persistent messages with typing, presence, replies, reactions, search, receipts, and cursor pagination.
3. **Phase 3 Gate:** Going offline mid-conversation queues drafts/messages in IndexedDB, reloads cleanly offline via Service Worker, and syncs upon reconnect with zero duplicates.
4. **Phase 4 Gate:** Two browsers pair via QR + WebRTC Data Channel and exchange direct messages/files inside the *same* unified conversation timeline.
5. **Phase 6 Gate:** Three+ physical devices route an encrypted, signed message `A → B → C` where `B` cannot decrypt payload and `C` returns a verified ACK.

---

## 9. Assumptions & Open Decisions for Phase 1 Kickoff

- **Environment:** Workspace `C:\xampp\htdocs\chaat` runs Windows with Node `v24.18.1`, npm `12.0.2`, pnpm `12.21.0`, Git. Docker, PostgreSQL, and Redis are not installed locally in PATH.
- **Decision needed before Phase 1 backend wiring:** Confirm whether to connect to a free-tier **Supabase** project (PostgreSQL + Auth + Storage) + **Upstash Redis** (recommended), or install local Docker Desktop / PostgreSQL + Redis.
- **Demo data policy:** Production flows never seed fake users/messages; an optional isolated development seed script (explicitly tagged `SEED_DEMO=true` and labeled in UI if ever loaded) may be used solely for local testing.
