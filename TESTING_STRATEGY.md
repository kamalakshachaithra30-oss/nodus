# TESTING_STRATEGY.md — Nodus

> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Policy:** No feature is marked complete until implemented, built, typechecked, and verified by tests.

---

## 1. Test Pyramid & Tooling

| Layer | Tooling | Scope | Target / Gate |
|---|---|---|---|
| **Static Checks** | `tsc --noEmit` (strict), ESLint | Type safety, unused vars, import boundaries | 0 errors across all packages/apps |
| **Unit Tests** | Vitest | Shared protocol (`@nodus/protocol`), Zod schemas, state machine, dedup, crypto envelopes, utility logic | Fast (< 10s), >= 80% coverage on core logic |
| **API Integration** | Vitest + Supertest + Test PostgreSQL & Redis | Auth middleware, RBAC, IDOR checks, SQL queries, pagination, idempotency, rate limits | All endpoints have happy-path + auth/validation failure tests |
| **Component Tests** | Vitest + React Testing Library | Forms, theme switcher, modals, accessibility roles, loading/error states | Critical interactive components |
| **End-to-End (E2E)** | Playwright | Multi-account flows, auth, navigation, theme persistence, real-time messaging, offline/reconnect | Desktop + Mobile viewports |
| **Responsive Matrix** | Playwright viewport sweep | Zero horizontal overflow, readable contrast, accessible composer/dock | `320, 360, 375, 390, 414, 480, 768, 1024, 1280, 1440, 1920` px |
| **Security & Build** | `pnpm audit`, production builds (`next build`, `tsc`) | Supply-chain highs/criticals, secret scan, clean SSR/API bundle | 0 high/critical unmitigated vulns |
| **Real-Device Networking** | Physical Android/iOS + Desktop browsers | WebRTC QR pairing, Wi-Fi/hotspot P2P, multi-hop mesh (`A → B → C → D`), airplane mode recovery | Mandatory before closing Phases 4, 5, and 6 |

---

## 2. Critical Test Scenarios by Phase

### Phase 1 (Foundation & Auth)
- Register new account → email verification screen → login → profile edit → reload persistence.
- Invalid password / duplicate `@username` / expired token / revoked session rejection (`401`/`409`).
- Session revocation from Settings invalidates targeted session immediately.
- Dark/light theme and accent color switching persist in DB & survive reload without flash.
- Zero horizontal overflow across all 11 breakpoints; keyboard focus navigation works on all forms & dialogs.

### Phase 2 (Private Messaging)
- Two separate authenticated contexts (`User A` and `User B`): discovery, request, accept, create 1:1 chat.
- Real-time delivery latency, typing indicators, presence online/offline transition.
- Idempotency: sending identical `clientMsgId` twice creates exactly **1** DB row.
- Cursor pagination: 150+ messages paginate with zero duplicates or skipped rows.
- Reply, edit, delete-for-me, delete-for-everyone, reaction, pin, bookmark, search.
- Security negative test: `User C` cannot read or post to `A ↔ B` conversation (`403`).
- Block test: blocked user cannot send messages or contact requests.

### Phase 3 (Offline-First Web)
- Toggle network offline → compose draft → send message → status shows `queued_local` (NOT `delivered`).
- Reload browser while offline → app shell & history load cleanly from Service Worker + IndexedDB.
- Restore network → outbox flushes automatically via `/messages/sync` → zero duplicate messages.
- Simulated duplicate arrival (socket echo + sync batch) reconciles into single message entry.

### Phase 4–6 (Nearby P2P & Mesh)
- QR SDP pairing connects two browsers without internet access (local Wi-Fi / hotspot).
- Chunked file transfer matches SHA-256 hash byte-for-byte.
- Modified relay envelope byte fails Ed25519 signature check and is dropped.
- Envelope exceeding `ttlHops` or past `expiresAt` is dropped and purged.
- `A → B → C → D` physical device test: `B` & `C` cannot decrypt payload; `D`'s signed ACK updates `A`.
- Route switching test: message received via Mesh then synced via Cloud shows once with merged route history.

### Phase 7–9 (Groups, Spaces, Media, Productivity, AI)
- RBAC matrix: `member` cannot kick `admin`, delete Space, or view moderation queue.
- Signed media URL expiration & non-member download denial (`403`).
- Offline task/note edit conflict triggers `409 Conflict` and resolution UI preserves both edits.
- AI Hub refuses request when `ai_external_consent` is `false` or header missing (`403`).

---

## 3. Manual Cross-Browser & Mobile Checklist (Recurring)

- Chrome (Desktop & Android)
- Edge (Desktop)
- Firefox (Desktop)
- Safari (macOS & iOS — check `100dvh`, `env(safe-area-inset-*)`, virtual keyboard, `backdrop-filter`)
- Installable PWA standalone launch test
- Reduced-motion preference (`prefers-reduced-motion: reduce`)
- Portrait & landscape orientation rotation

---

## 4. Test Data & Environment Hygiene

- Tests run against an isolated test DB/schema (`DATABASE_URL_TEST`) — never production data.
- Automated tests clean up created fixtures or roll back inside transactions.
- Optional demo seeds (`db/seeds/`) are gated by `SEED_DEMO=true` and strictly separated from real app data.

---

## 5. Phase 2 Verification Results (2026-12-22)

- **16/16 automated tests passing:**
  - `@nodus/shared-types`: 5/5
  - `@nodus/protocol`: 4/4 (includes RFC 9562 UUIDv7 ordering & validity tests)
  - `@nodus/web`: 1/1
  - `@nodus/api`: 4/4 Phase 1 tests + 2/2 Phase 2 live Socket.IO E2E tests (`apps/api/src/messaging.test.ts` with 4 real `socket.io-client` connections covering Alice Device 1, Alice Device 2, Bob, and unauthorized Charlie)
- **Live two-account PostgreSQL/Supabase testing** remains queued until `.env` credentials are configured and migrations `0001` + `0002` are applied.

---

## 6. Phase 3 Verification Results (2026-12-24)

- **22/22 automated tests passing:**
  - `@nodus/shared-types`: 5/5
  - `@nodus/protocol`: 5/5 (adds backoff/jitter bounds, chronological ordering, permanent-error classification)
  - `@nodus/web`: 5/5 (adds 4 real `fake-indexeddb` tests covering atomic offline persistence, simulated browser restart, single-flight deduped sync, safe cache clear preserving outbox, transient retry vs. permanent `failedSync`, per-account isolation, honest `deriveConnectionState`, and attachment draft validation)
  - `@nodus/api`: 7/7 (adds live `POST /api/v1/messages/sync` idempotent batch upload with per-item `403` isolation and `GET /api/v1/messages/sync` incremental delta pull)
- **Live physical Android Chrome / iPhone Safari PWA & screenshot checks** remain pending live `.env` credentials and Chrome remote debugging.

---

## 7. Phase 4 Verification Results (2026-12-24)

- **28/28 automated tests passing:**
  - `@nodus/shared-types`: 5/5
  - `@nodus/protocol`: 6/6 (adds SHA-256 fingerprint formatting, expiry check, multi-part QR chunking, adaptive route selector)
  - `@nodus/web`: 8/8 (adds 3 QR codec & offline ICE tests covering signed creation, tampering/expiry rejection, multi-part reassembly, and zero-server offline ICE mode)
  - `@nodus/api`: 9/9 (adds 2 Phase 4 tests verifying HMAC-SHA1 TURN credentials never leak `TURN_AUTH_SECRET`, pairing approval, nonce replay `409`, unauthorized signaling rejection, trusted signaling relay, and immediate revocation block)
- **Live physical Wi-Fi / hotspot / symmetric NAT / internet-disconnected two-device WebRTC tests** remain mandatory before moving to production deployment (cannot be replaced by unit mocks).





---

## Phase 5 Testing Matrix & Environment Notes (2026-12-24)
- **Automated unit/API tests (executed on Windows):**
  - `@nodus/protocol`: `nearby-protocol.test.ts` (version negotiation, framing round-trip, malformed/oversized rejection, anonymous beacon parsing, error normalization, attachment limits).
  - `@nodus/native-nearby`: `adapter.test.ts` (honest Expo Go unavailability, anonymous advertising, wire frame encode/decode, malformed rejection).
  - `@nodus/api`: `app.test.ts` (push token registration & masked preview + deletion) + existing messaging/nearby suites.
- **Pending physical-device QA (requires 2+ real phones + macOS/EAS for iOS):**
  - Android↔Android offline Google Nearby Connections, radio disabled prompts, foreground service Stop control, battery saver.
  - iPhone↔iPhone offline `Network.framework` P2P, Local Network denied flow, background suspension honesty.
  - Android↔iPhone interoperability & WebRTC LAN fallback.
  - Unified Web → Android → iOS → Web conversation sync without duplicate `clientMsgId`.


---

## Phase 6 Tests Added (2026-12-24)
- `packages/mesh-core/src/mesh-core.test.ts`: multi-hop `A → C → D → B`, reverse ACK, relay opt-in rejection, expiry/hop/tamper/block guards, multi-path duplicate suppression, quota eviction protecting own outgoing messages, attachment manifest validation, wrong-key decrypt failure.
- `apps/api/src/mesh.test.ts`: relay opt-in default, preference updates, idempotent bundle bridge, ACK recording, real route lookup.


---

## Phase 7 Tests Added (2026-12-24)
- `apps/api/src/groups.test.ts`: verifies RBAC privilege-escalation blocking, single-use invite reuse rejection, ban preventing rejoin even with fresh invite, `keyEpoch` increments on join/ban, single-choice poll validation & vote counting, and private community isolation from discovery/reads.


---

## Phase 8 Tests Added (2026-12-24)
- `apps/api/src/calls.test.ts`: verifies `classifyCallQuality`, honest unconfigured LiveKit SFU status, call state machine blocking `DECLINED → ACCEPTED` (`409`), and privacy setting `nobody` blocking incoming calls (`403`).


---

## Phase 9 Tests Added (2026-12-24)
- `apps/api/src/ai.test.ts`: verifies prompt-injection detection & XML tag sanitization, honest `activeProvider: "none"` / `503 SERVICE_UNAVAILABLE` when unconfigured (no fake responses), `ask_before_cloud` consent enforcement (`403`), `disabled` mode blocking (`403`), and opt-in memory guard (`403`).


---

## Phase 10 Security Tests Added (2026-12-24)
- `apps/api/src/security.test.ts`: verifies RFC 6238 TOTP generation/verification/clock-skew/rejection, audit log secret redaction, single-use SHA-256 recovery code replay rejection, and exact confirmation-phrase enforcement on account deletion.
