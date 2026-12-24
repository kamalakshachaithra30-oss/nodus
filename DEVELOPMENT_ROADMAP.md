# DEVELOPMENT_ROADMAP.md — Nodus

> **Methodology:** Progressive, phase-gated engineering. Each phase ships working, tested, real-backend software without breaking prior phases.  
> **Rule:** Never jump to the next phase until the current phase passes its acceptance criteria, build, typecheck, and tests.

---

## Phase Overview

| Phase | Name | Primary Deliverables | Exit Gate |
|---|---|---|---|
| **Phase 0** | Product & Architecture Design | 10 architecture & product specs at repo root | Docs complete, consistent, approved |
| **Phase 1** | Foundation & Design | Monorepo setup, Frosted Lens design system, responsive shell (18 nav routes mapped), landing page, real Supabase Auth (register/login/verify/logout/reset), real DB migrations (`profiles`, `user_settings`, `devices`, `device_sessions`), Profile & Settings pages, dark/light/accent themes | Builds, typechecks, unit/E2E tests pass, real auth + DB verified |
| **Phase 2** | Private Messaging | Contacts & discovery, block/unblock, 1:1 conversations, Express + Socket.IO real-time messaging, persistence, typing, presence (Redis), replies/edit/delete/react/pin/bookmark, search, delivery/read receipts, cursor pagination, notifications | Two real accounts exchange live persistent messages across 2 browsers/devices |
| **Phase 3** | Offline-First Web App | Service Worker (PWA installable), IndexedDB local DB (Dexie), offline drafts & outbox, Background Sync + foreground fallback, batch `/messages/sync`, deduplication, reconnect recovery, offline task/note prep | Offline message send + reload + reconnect sync with zero duplicates |
| **Phase 4** | Web Nearby Communication | WebRTC Data Channels, QR-code SDP pairing (offline + signaling fast path), LAN P2P direct text & chunked file transfer, connection recovery, unified conversation merge, `TransportEngine` v1 | Two browsers pair via QR and transfer direct text + file inside same chat |
| **Phase 5** | Native Mobile & Nearby Networking | Expo React Native app (`apps/mobile`), Kotlin Android module (Google Nearby Connections + Wi-Fi Direct), Swift iOS module (Network.framework + MultipeerConnectivity / Wi-Fi Aware where supported), shared identity & backend | Cross-platform messaging + native direct nearby transfer on real devices |
| **Phase 6** | Mesh Network | Store-and-forward engine, E2EE signed envelopes (X3DH/XChaCha20-Poly1305/Ed25519 via vetted libs), relay opt-in quotas, hop limits, expiry, duplicate cache, signed ACKs, `/relay/envelopes` opportunistic bridge | Multi-hop `A → B → C → D` verified on physical devices; relay cannot decrypt |
| **Phase 7** | Groups & Spaces | Group chats (roles, invites, Sender Key E2EE), Communities/Spaces, Channels, Discover directory, moderation & reporting queue, Admin panel v1 | Real RBAC enforcement, Space lifecycle, moderation audit logs tested |
| **Phase 8** | Media & Productivity | R2/Supabase signed uploads, image/video/doc sharing, compression, thumbnails, voice messages, Conversation Workspace (Tasks w/ `source_message_id`, Reminders, Shared Notes w/ conflict UI, Calendar/Events, Files vault, Saved Messages) | Offline edit conflict resolution & signed media permissions tested |
| **Phase 9** | AI & Advanced Communication | Opt-in AI Hub (summaries, catchup, transcription, translation, smart replies, action extraction, doc Q&A), WebRTC audio/video calling (1:1 & small groups), call history, automation rules | Explicit AI consent gate verified; real audio/video call tested |
| **Phase 10** | Production & Scaling | Security audit & pentest fixes, load testing, chaos/network-interruption testing, cross-browser & device matrix, CI/CD, Docker prod build, Vercel + Render + Supabase + Upstash deployment, monitoring, backups & DR runbook | Production checklist green, SLA metrics validated |

---

## Detailed Next Phase Preview — Phase 1 Scope

1. **Monorepo Scaffolding:** `package.json`, `pnpm-workspace.yaml`, `packages/config`, `packages/shared-types`, `packages/protocol`, `apps/api`, `apps/web`, `.env.example`, `.gitignore`, optional `docker-compose.yml`.
2. **Database Migration `0001_initial_schema.sql`:** `profiles`, `user_settings`, `devices`, `device_sessions`, `audit_logs` + triggers (`updated_at`, username checks) + RLS policies.
3. **API Foundation (`apps/api`):** Express 5 + TypeScript strict, Zod env validation, `pino` logger, PostgreSQL pool, Redis client (graceful degraded readiness check), `helmet`, CORS, `rateLimit`, `authenticate`, `health`, `auth` (bootstrap, sessions, revoke, logout), `profiles`, `settings`, `devices`.
4. **Brand Identity & Design System (`apps/web`):** `NodusLogo`/`NodusMark`, CSS tokens (`globals.css`), dark/light mode, 6 accent themes, reduced motion, reusable glass primitives (`GlassPanel`, `Button`, `Input`, `Avatar`, `Modal`, `Toast`, `TransportPill`, `EmptyState`, `Skeleton`).
5. **Responsive App Shell & Pages:**
   - Public Landing Page (`/`) showcasing Nodus's unified vision & Frosted Lens aesthetic
   - Auth pages: `/login`, `/register`, `/verify-email`, `/forgot-password`, `/auth/callback` (wired to real Supabase Auth)
   - Protected Responsive Shell (`(app)/layout.tsx`) with desktop sidebar/rail, mobile bottom glass dock, safe-area & `100dvh` keyboard handling
   - Functional `/home`, `/profile`, `/settings` (appearance, accent, privacy, active sessions/device revocation, relay preferences, AI consent)
   - Honest phase-labeled navigation shells for `/chats` etc. (clearly indicating upcoming phases with zero fake messages/users or dead buttons)
6. **Tests & Verification:** Unit tests (Vitest), API integration tests (Supertest), TypeScript strict checks, production builds for both `apps/api` and `apps/web`, Playwright responsive checks across `320px–1920px`.

---

## Dependency & Cost Control Policy

- Add packages only when actively needed for the current phase.
- Favor zero-egress / free-tier services during Phases 1–9 (Vercel Hobby, Render Free/Starter, Supabase Free, Upstash Redis Free, Cloudflare R2 Free).
- Audit dependencies (`pnpm audit`) at the end of every phase.
