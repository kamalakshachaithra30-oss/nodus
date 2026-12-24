# SECURITY_ARCHITECTURE.md — Nodus

> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Guiding Rule:** Security is built into the foundation — never bolted on afterward.  
> **Crypto Rule:** Zero custom encryption algorithms. Use audited, peer-reviewed libraries only.

---

## 1. Threat Model & Assets

### Protected Assets
1. User credentials, sessions, and active device bindings.
2. Message content, attachments, and metadata privacy.
3. Cryptographic private keys (device-local only — NEVER transmitted in plaintext).
4. Space/conversation access boundaries and role hierarchies.
5. Availability of real-time and relay infrastructure against spam/DoS.

### Threat Actors
| Actor | Capability | Primary Mitigations |
|---|---|---|
| **External Unauthenticated Attacker** | Brute force, XSS, SQLi, SSRF, DoS, credential stuffing | TLS 1.3, Supabase Auth rate limits, parameterized SQL, strict CSP, Zod validation, Redis rate limits |
| **Authenticated Malicious User** | IDOR, message spoofing, group privilege escalation, spam, giant relay payloads | Resource membership checks, RBAC, server-derived `sender_id`, RLS, upload size/MIME limits, block/report system |
| **Untrusted Mesh Relay Node (B/C)** | Reads, modifies, drops, delays, replays, or impersonates relayed envelopes `A → B → C → D` | E2EE AEAD ciphertext, Ed25519 envelope signature, nonce/envelope_id dedup, hop limit, expiry, opaque routing tags |
| **Compromised Server / Storage** | Reads database dumps or object storage | E2EE architecture prevents reading encrypted message bodies/attachments; zero plaintext passwords or private keys |
| **External AI Provider** | Logs/retains submitted text | Strict opt-in AI consent gate; E2EE messages NEVER transmitted automatically |

---

## 2. Authentication, Sessions & Device Security

- **Password Storage:** Managed exclusively by Supabase Auth (`bcrypt`/`Argon2`). Zero passwords stored in Nodus application tables.
- **Email Verification:** Required before full messaging privileges in production.
- **Token Handling:** Short-lived JWT access tokens + rotating refresh tokens. Web uses Supabase SSR cookie helpers (`HttpOnly`, `Secure`, `SameSite=Lax`) for session protection on server routes and avoids leaking service keys to client bundles.
- **Device Revocation:** Every login binds a `device_sessions` row. Revoking a session marks `revoked_at`, clears Redis session cache immediately, emits `session:revoked` over Socket.IO, and forces client logout.
- **Environment Secrets:**
  - `NEXT_PUBLIC_*` variables contain **only** public configuration (Supabase URL, anon key, API URL).
  - `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `REDIS_URL`, `R2_SECRET_ACCESS_KEY`, AI keys exist strictly server-side and are validated via Zod at startup (fail fast if missing).

---

## 3. Authorization & Multi-Layer Access Control

1. **API Middleware (`authenticate`):** Rejects unauthenticated or revoked requests before route handlers execute.
2. **RBAC Guards (`requireRole`):** Admin/moderator endpoints reject unauthorized platform roles with `403`.
3. **Resource Ownership & Membership Checks:** Every conversation/message/Space/task/attachment operation verifies active membership (`left_at IS NULL`) inside the service layer — eliminating IDOR vulnerabilities.
4. **PostgreSQL Row Level Security (RLS):** Enabled on all user-facing tables as defense-in-depth against accidental direct Supabase client exposure.
5. **Block Enforcement:** Blocked users cannot create direct conversations, send messages, send contact requests, or initiate WebRTC signaling to the blocker.

---

## 4. End-to-End Encryption (E2EE) & Mesh Cryptography Design

> **Implementation Status:** Designed in Phase 0; implemented with audited libraries in Phases 4–6. Never mark E2EE complete before cryptographic integration & vector tests pass.

### Approved Cryptographic Primitives (via `libsodium` / `@noble/curves` / Signal-compatible library)
| Purpose | Primitive | Notes |
|---|---|---|
| **Key Agreement (1:1)** | X3DH (X25519 + Ed25519 identity signature) | Async pre-key bundle allows encrypting to offline recipients |
| **Forward Secrecy / Post-Compromise** | Double Ratchet (1:1) / Sender Keys (Groups, Phase 7) | Per-message ephemeral keys stored strictly on client device |
| **Symmetric Payload AEAD** | XChaCha20-Poly1305 (or AES-256-GCM) | Confidentiality + integrity tag; 192-bit nonce for XChaCha20 |
| **Envelope Authentication** | Ed25519 Detached Signature | Prevents relay tampering and sender impersonation |
| **Routing Privacy** | Blinded / Rotating Routing Tag (`HMAC-SHA256` derived per pair/epoch) | Minimizes plaintext metadata exposed to relay nodes |
| **Device Verification** | Safety Number (60-digit numeric / QR fingerprint of identity keys) | Detects MITM on key exchange |
| **Local Key Storage** | Web: non-extractable WebCrypto wrap / encrypted IndexedDB; Mobile: Android Keystore / iOS Keychain (Secure Enclave) | Never plaintext in `localStorage` |

### Relay Integrity Guarantees (`A → B → C → D`)
1. **Confidentiality:** `B` and `C` only see outer routing metadata (`envelope_id`, `recipient_routing_tag`, `sender_routing_tag`, `hop_count`, `ttl_hops`, `expires_at`, `size_bytes`) and opaque `encrypted_payload`.
2. **Authenticity & Tamper Detection:** `sender` signs canonical serialization of immutable fields (`envelope_id || recipient_tag || sender_tag || ttl_hops || expires_at || ciphertext || nonce`). Only `hop_count` increments per hop (excluded from sender signature; bounded by `<= ttl_hops`). Any modification fails Ed25519 verification and is dropped silently.
3. **Replay Protection:** Receiving nodes keep a bounded Bloom filter / LRU cache of seen `envelope_id`s until `expires_at`. Duplicates are dropped immediately.
4. **Verified Delivery ACK:** Recipient `D` sends back a small signed ACK envelope (`type: "ack"`, `ack_for: envelope_id`, Ed25519 signature). Only upon verifying `D`'s signature does `A` transition the message to `recipient_delivered`.

---

## 5. Web, API & Storage Hardening

- **Transport:** HTTPS & WSS mandatory in production; HSTS (`max-age=31536000; includeSubDomains; preload`).
- **Headers (`helmet` + Next.js headers):** Strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, restrictive `Permissions-Policy`.
- **XSS Prevention:** React JSX escaping by default; zero `dangerouslySetInnerHTML` for user content; Markdown/rich notes rendered via sanitized pipeline (`rehype-sanitize` / DOMPurify).
- **SQL Injection Prevention:** 100% parameterized queries (`$1, $2, ...`) with `pg`; zero dynamic SQL concatenation of user input.
- **CORS & CSRF:** Explicit origin allowlist from `WEB_ORIGIN` env var (no wildcard `*` with credentials); bearer tokens + `SameSite=Lax` cookies; Socket.IO origin verification.
- **File Uploads:** Presigned URLs with strict byte-size cap, allowlisted MIME types, server-side randomized storage keys (never trust client filenames), `Content-Disposition: attachment` for non-media downloads, private bucket access via short-lived signed GET URLs (default 5 min TTL).
- **Logging Hygiene:** Never log JWTs, cookies, passwords, private keys, message bodies, or raw phone/email PII. Pino redaction paths configured at startup.

---

## 6. AI Privacy Policy (Phase 9)

- AI features are **strictly opt-in**.
- `user_settings.ai_external_consent` defaults to `false`.
- E2EE private conversations are **blocked** from automatic server-side AI indexing or summarization.
- When a user invokes an AI action on decrypted content, the UI displays an explicit confirmation modal detailing: what text is sent, which provider processes it, and that processing is ephemeral (no training opt-in where provider APIs support it).

---

## 7. Security Verification Checklist (Recurring per Phase)

- [ ] No secrets committed (scan with `gitleaks` / manual review)
- [ ] All inputs validated by Zod schemas (body, query, params, Socket.IO payloads)
- [ ] Dependency audit clean (`pnpm audit --audit-level=high`)
- [ ] Auth & IDOR negative tests passing (user A cannot read/edit/delete user B's resources)
- [ ] Rate limiting verified on auth, discovery, send, and relay endpoints
- [ ] RLS enabled on every new migration table
- [ ] Security headers verified on deployed web & API responses

---

## 8. Phase 1 Verification Status (2026-12-22)

- [x] Zero secrets committed (`.env` gitignored; `.env.example` contains placeholders only)
- [x] Zod validation on all API bodies/queries/params and auth/profile forms
- [x] API unit/integration tests verify `401` on unauthenticated calls, `409` on duplicate username, `404` on cross-user session revocation, and `401` after own-session revocation
- [x] RLS enabled on all 5 Phase 1 tables in `0001_initial_schema.sql` + `prevent_profile_privilege_escalation()` trigger
- [x] Web security headers verified live (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`)
- [x] `pino` log redaction configured for `authorization`, `cookie`, `password`, `token`, `secret`
- [ ] Live Supabase RLS verification across two real user accounts (pending live `.env` credentials)
- [ ] `pnpm audit --audit-level=high` check recommended prior to production deployment

---

## 9. Phase 2 Messaging Security Verification (2026-12-22)

- [x] Socket.IO handshake verifies JWT signature + active `device_sessions` revocation
- [x] Room-join authorization (`conversation:join`) rejects non-members with `FORBIDDEN`
- [x] All socket payloads validated with Zod; 60 msgs/min per-user socket & REST rate limiting
- [x] Block enforcement checked on conversation creation, contact requests, and message sends (`403`)
- [x] Cross-user edit / delete-for-everyone rejected (`403`); read-receipt privacy setting respected
- [x] Message body max length enforced (`4000` chars) at Zod schema, API, and PostgreSQL CHECK constraint
- [x] Security-sensitive actions logged to `audit_logs` (`user.blocked`, `user.unblocked`, `report.created`)
- [x] UI explicitly discloses that TLS/WSS transport security is active today and full E2EE arrives in Phases 4–6

---

## 10. Phase 3 Offline Storage Security Considerations (2026-12-24)

- **Account Scoping:** Every IndexedDB compound key starts with `ownerUserId`; automated tests confirm Account B cannot read or search Account A's cached messages on the same browser.
- **Service Worker Cache Boundaries:** `/api/v1/*`, `/socket.io`, `/auth/*`, and Supabase origins are explicitly bypassed in `sw.js` so auth tokens and private API responses are never stored in Cache Storage.
- **Safe Logout Policy:** Logout checks `pendingCount` and warns the user before signing out while keeping unsynchronized outbox records safely scoped to the account (never silently discarding user messages).
- **Local Encryption Honesty:** IndexedDB does **not** provide hardware-backed encryption at rest; zero credentials, passwords, or private keys are stored in IndexedDB, and Settings → Storage & Offline explicitly discloses shared-device risk.

---

## 11. Phase 4 WebRTC Pairing & Signaling Security (2026-12-24)

- **Device Identity:** Non-extractable WebCrypto ECDSA P-256 keypairs generate SPKI public keys & SHA-256 human-readable safety fingerprints (`XXXX-XXXX-...`). Private keys never leave the browser.
- **QR Hardening:** Payloads include `expiresAtMs`, unique single-use `nonce`, and SHA-256 canonical checksum. Expired, tampered, or replayed invitations are rejected both client-side and server-side (`409`). Zero passwords, access tokens, or private keys in QR codes.
- **Signaling Authorization:** `webrtc:signal` rejects unpaired/revoked/blocked peers (`UNAUTHORIZED_PEER` / `FORBIDDEN`). Reciprocal revocation immediately blocks future signaling.
- **TURN Secret Protection:** Ephemeral coturn credentials are derived server-side with HMAC-SHA1 and bounded TTL (`TURN_CREDENTIAL_TTL_SEC`). Permanent `TURN_AUTH_SECRET` never reaches clients.
- **Honest E2EE Boundary:** DTLS secures WebRTC transport, but full Signal-style Double Ratchet E2EE is scheduled for Phases 5–6.






---

## Phase 5 Mobile Security Notes
- **Hardware-backed identity keys:** Android Keystore ECDSA P-256 (`StrongBox` with TEE fallback) and iOS Secure Enclave / Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`). Private keys never leave OS keystore boundaries.
- **Anonymous discovery:** Beacons advertise only rotating `ND1:<A|I|W>:<hex>` tags (15-min TTL) — zero PII before pairing/auth.
- **Local storage honesty:** Auth tokens & device IDs live in `expo-secure-store`. Standard `expo-sqlite` is NOT encrypted at rest; evaluate SQLCipher + Keychain/Keystore key wrapping prior to store release.
- **Push privacy:** Push tokens are masked in API responses; push payloads carry IDs/deep links only without decrypted message bodies.
- **E2EE honesty:** Transport-level link encryption (TLS / Nearby Connections / DTLS) is **not** full application-level E2EE. Full Signal/Double Ratchet E2EE remains planned.


---

## Phase 6 Mesh Security Summary
- See `RELAY_SECURITY_POLICY.md`. Relays enforce strict opt-in (`enabled: false` default), ECDH-P256 + AES-256-GCM sealing via standard WebCrypto (relays cannot decrypt), AAD binding, SHA-256 integrity, hop/TTL/size/quota limits, and blocked-peer rejection. Full Signal Double Ratchet & group MLS remain tracked future milestones.


---

## Phase 7 Group & Community Security Summary
- Server-side RBAC enforced on every mutation via `DEFAULT_ROLE_PERMISSIONS` (`owner`, `admin`, `moderator`, `member`, `restricted`).
- Invitations store only SHA-256 `token_hash`; single-use, max-uses, expiry, revocation, and ban checks run atomically inside SQL transactions.
- Private/unlisted communities excluded from discovery & blocked by RLS.
- Honest E2EE status: `key_epoch` tracking is active for future MLS (RFC 9420), while groups currently keep `is_e2ee = false` until client TreeKEM execution is implemented and audited.


---

## Phase 8 Calling Security Summary
- Signaling is authenticated and verified against `call_participants` membership.
- Call state transitions are strictly validated (`DECLINED`/`ENDED` cannot reactivate; `409 Conflict`).
- Call privacy (`nobody`, `do_not_disturb`) and user blocks enforced server-side.
- 1:1 WebRTC uses DTLS-SRTP; SFU group calls require SFrame (RFC 9605) verification before claiming E2EE.


---

## Phase 9 AI Security Summary
- See `AI_ARCHITECTURE.md`. API keys stay strictly backend-only; default privacy mode is `ask_before_cloud`; prompt injection wrapped in `<untrusted_data>`; opt-in memory disabled by default; state-changing actions require explicit user confirmation; E2EE messages are never automatically read by cloud providers.


---

## Phase 10 Final Security Posture
- Formal threat model & risk register: `THREAT_MODEL_AND_RISK_REGISTER.md`.
- Incident response & governance: `INCIDENT_RESPONSE_AND_GOVERNANCE.md`.
- Fixed cross-account `deviceId` isolation bug in `pg-store.ts`.
- Added RFC 6238 TOTP helper, single-use SHA-256 recovery codes, log redactor, WebAuthn challenge endpoint, append-only key transparency log, backup metadata, data export & 7-day deletion jobs.
- **Not certified** by OWASP/NIST; independent penetration testing and cryptographic audit remain required before public production release.
