# CROSS_PLATFORM_COMPATIBILITY.md — Nodus

> Honest interoperability matrix as of **Phase 5** (2026-12-24). Entries marked **Pending physical QA** have real code implemented but have NOT yet been verified on physical devices from this Windows workstation.

| Route | Transport Used | Code Status | Physical Device QA |
|---|---|---|---|
| Web ↔ Web (Online) | Socket.IO + REST + PostgreSQL | Implemented & Verified Live | Verified live (2 real Supabase accounts) |
| Web Offline Queue → Cloud | IndexedDB (`Dexie`) + `/messages/sync` | Implemented & Verified Live | Verified live |
| Web ↔ Web (Nearby) | WebRTC Data Channel + QR | Implemented (unit/build verified) | Pending 2-device LAN/hotspot QA |
| Android ↔ Cloud / Web | Socket.IO + REST + SQLite | Implemented | Pending physical Android build |
| iOS ↔ Cloud / Web | Socket.IO + REST + SQLite | Implemented | Pending macOS/EAS build + iPhone |
| Android ↔ Android (Offline Radio) | Google Nearby Connections (Kotlin) | Implemented | Pending 2 physical Android phones |
| iPhone ↔ iPhone (Offline Radio) | Apple `Network.framework` (Swift) | Implemented | Pending 2 physical iPhones |
| Android ↔ iPhone (Direct Radio) | Common v1 wire framing (adapter ready) | **Protocol unified; transport bridge requires cross-OS QA** | Not claimed until tested on physical Android + iPhone (fallback: Cloud or shared LAN/hotspot WebRTC) |
| Background Discovery (Android) | Foreground Service (`connectedDevice`) | Implemented | Pending physical battery/Doze QA |
| Background Discovery (iOS) | Suspended by iOS OS policy | Honest limit documented | N/A — APNs push + foreground resume |

## Unified IDs & Zero Duplication
Web, Android, and iOS share identical:
- `userId`, `conversationId`, `clientMsgId` (UUIDv7)
- `CanonicalMessageEnvelope` and `DeliveryState` machine (`@nodus/protocol`)
- `/api/v1/messages/sync` idempotent batch upload & delta pull endpoints
