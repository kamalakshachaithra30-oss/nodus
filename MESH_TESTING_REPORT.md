# MESH_TESTING_REPORT.md — Nodus

> **Honesty notice:** Automated multi-hop simulations run in Vitest (`packages/mesh-core/src/mesh-core.test.ts`) and verify protocol/routing/security logic. **Simulations are NOT proof of physical Bluetooth / Wi-Fi Direct / iPhone radio interoperability.**

## 1. Automated Verification Matrix
| Test | Result | Notes |
|---|---|---|
| Multi-hop `A → C → D → B` offline | **Covered in Vitest** | Preserves original message ID, E2EE opaque on C & D, returns `RECIPIENT_PERSISTED` via `D → C → A`, relay cleans up copy |
| `RELAY_STORED` never shows Delivered | **Covered in Vitest** | `deriveMeshDisplayState` returns `stored_by_relay` until `RECIPIENT_PERSISTED` |
| Relay opt-in default `false` | **Covered in Vitest** | Non-relay rejects with `RELAY_DISABLED` |
| Hop limit, expiry, tampering, blocked peer | **Covered in Vitest** | All rejected with normalized reasons |
| Multi-path dedup (`A→C→B` & `A→E→B`) | **Covered in Vitest** | Second copy flagged `duplicate: true`, single delivery |
| Quota eviction protects own outgoing | **Covered in Vitest** | Own unsent bundle survives third-party saturation |
| Wrong-key decryption rejected | **Covered in Vitest** | WebCrypto AES-GCM tag failure throws cleanly |
| API relay bridge & route history | **Covered in Vitest** | `apps/api/src/mesh.test.ts` (idempotent submit, inbox, ACK, route lookup) |

## 2. Pending Physical Hardware QA
- Android ↔ Android multi-hop (`A → C → D → B`) with airplane mode + Wi-Fi/BT enabled.
- iPhone ↔ iPhone multi-hop foreground sessions.
- Android ↔ iPhone cross-OS relay bridge verification.
- Real battery drain & Doze / iOS suspension measurements.
