# MESH_BUNDLE_PROTOCOL.md — Nodus v1

> **Source of truth:** `packages/mesh-core/src/bundle.ts`

## 1. Canonical Bundle Separation
Every bundle strictly separates minimal **routing metadata (`header`)** from opaque **E2EE content (`encryptedPayload`)**:
- **Immutable fields** covered by `integritySha256`: `protocolVersion`, `bundleId`, `originalMessageId`, `conversationId`, `senderTag`, `senderDeviceId`, `recipientTag`, `recipientDeviceId`, `createdAtMs`, `expiresAtMs`, `maxHops`, `priority`, `kind`, `payloadBytes`, `ephemeralPublicKeySpki`, `ivBase64`, `ciphertextBase64`, `attachmentManifest`.
- **Mutable relay fields**: `hopCount` (strictly incremented +1), `remainingCopies` (strictly split downward), `lastRelayTag`.

## 2. Six Distinct Acknowledgement Types
| ACK Type | Meaning | Marks "Delivered"? |
|---|---|---|
| `BUNDLE_RECEIVED` | Peer received raw bundle bytes | **NO** |
| `RELAY_STORED` | Relay persisted sealed bundle locally | **NO** |
| `BUNDLE_FORWARDED` | Relay submitted bundle to another peer | **NO** |
| `RECIPIENT_PERSISTED` | Recipient authenticated, decrypted, and durably saved the message | **YES** |
| `SERVER_SYNCHRONIZED` | Backend stored canonical message record | **NO** |
| `MESSAGE_READ` | Recipient read conversation (respecting privacy toggle) | **YES (Read)** |
