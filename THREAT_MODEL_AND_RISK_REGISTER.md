# THREAT_MODEL_AND_RISK_REGISTER.md — Nodus

> **Phase:** 10 — Formal Threat Model, Risk Register & Standards Baseline  
> **Honesty notice:** Guided by **OWASP ASVS 5.0**, **OWASP MASVS**, **OWASP API Security Top 10**, **NIST SP 800-63B-4**, and **W3C WebAuthn Level 3** principles. **Nodus is NOT externally certified** — independent third-party penetration testing and cryptographic audit remain required before public production assurance claims.

## 1. Trust Boundaries
```mermaid
flowchart LR
    U["Web / Android / iOS Clients (Untrusted Network)"] -- "TLS 1.3 / WSS + ES256 JWT" --> API["Nodus API + Socket.IO"]
    API -- "SQL + RLS" --> DB[("Supabase PostgreSQL")]
    U <-- "DTLS-SRTP / ECDH-P256-AES-GCM" --> P["Nearby & Mesh Peers (Untrusted Relays)"]
    API -- "Optional Consent-Gated HTTPS" --> AI["Cloud AI Provider / Local Ollama"]
```

## 2. Prioritized Security Risk Register
| ID | Threat | Surface | Severity | Preventive Control | Status |
|---|---|---|---|---|---|
| R-01 | Cross-account device ID collision on shared browser | `pg-store.ts` `bootstrapAccount` | High | Issue isolated UUID if `deviceId` belongs to another user | **Fixed in Phase 10** |
| R-02 | Missing Signal Double Ratchet / MLS TreeKEM / SFrame | Chats, Groups, SFU Calls | High | Transport encryption (TLS/DTLS-SRTP) + Mesh per-bundle sealing active; honest `is_e2ee=false` labels | **Open (roadmap)** |
| R-03 | Credential previously pasted in `.env.example` | Repo history / Supabase | Critical | `.env.example` scrubbed; user advised to rotate DB/JWT/`service_role` keys | **Action required by owner** |
| R-04 | Unencrypted mobile SQLite at rest | `apps/mobile` (`expo-sqlite`) | Medium | Auth tokens in `expo-secure-store`; SQLCipher recommended pre-release | **Open (pre-store)** |
| R-05 | Prompt injection via untrusted chat/docs | `/api/v1/ai/execute` | High | `<untrusted_data>` XML delimiters, tag sanitization, injection flags, server-side permission checks | **Implemented & tested** |
| R-06 | Unauthorized group/channel privilege escalation | `/api/v1/groups`, `/communities` | High | Server-side RBAC (`requirePerm`), RLS, hashed invites, ban checks | **Implemented & tested** |
| R-07 | Malicious relay inspecting/flooding mesh | `@nodus/mesh-core` | High | Opt-in default `false`, ECDH-P256+AES-GCM, hop/TTL/size/quota caps, SHA-256 integrity | **Implemented & tested** |
| R-08 | Unauthorized call signaling / reactivation | `/api/v1/calls`, `call:signal` | High | Participant verification, 15-state machine (`409`), privacy/block checks | **Implemented & tested** |
| R-09 | Audit log secret leakage | API logging | High | `redactSecurityObject()` strips password/token/secret/recovery keys | **Implemented & tested** |
| R-10 | Recovery code replay / theft | `/api/v1/security/recovery-codes` | Medium | 192-bit CSPRNG, stored strictly as SHA-256 hashes, single-use atomic burn | **Implemented & tested** |
