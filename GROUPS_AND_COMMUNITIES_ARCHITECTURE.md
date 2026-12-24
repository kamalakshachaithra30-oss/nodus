# GROUPS_AND_COMMUNITIES_ARCHITECTURE.md — Nodus

> **Phase:** 7 — Advanced Groups, Communities & Decentralized Spaces  
> **Core Principle:** Every group and community channel links 1:1 to a canonical `public.conversations(id)` row — **ONE messaging engine, ONE inbox, every transport.**

```mermaid
flowchart TD
    COMM["Community (public/private/invite_only/approval_required/unlisted)"] --> CH1["Channel: General"]
    COMM --> CH2["Channel: Announcements"]
    COMM --> CH3["Channel: Topic/Q&A/Events"]
    CH1 --> CONV["public.conversations (type='channel')"]
    GRP["Group (roles, invites, bans, polls, events)"] --> CONV2["public.conversations (type='group')"]
    CONV --> ENGINE["Unified Messaging Engine (Cloud / Offline / Nearby / Mesh)"]
    CONV2 --> ENGINE
```

## 1. Role & Permission Matrix (`packages/shared-types/src/groups.ts`)
| Permission | Owner | Admin | Moderator | Member | Restricted |
|---|---|---|---|---|---|
| `send_messages` / `share_media` | ✅ | ✅ | ✅ | ✅ | ❌ |
| `vote_polls` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `create_polls` / `create_events` | ✅ | ✅ | Poll only | ✅ | ❌ |
| `pin_messages` / `delete_any_message` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `restrict_members` / `remove_members` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `ban_members` / `manage_invitations` / `approve_join_requests` / `manage_settings` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `manage_roles` / `transfer_ownership` / `delete_group` | ✅ | ❌ | ❌ | ❌ | ❌ |

All permissions are enforced **server-side** in `PostgresGroupsStore.requirePerm()`.

## 2. Invitation Security
- Raw tokens are generated with 192 bits of entropy (`crypto.randomBytes(24).toString("base64url")`), returned **once** on creation, and stored exclusively as **SHA-256 hashes** (`token_hash`).
- Supports expiry (`expires_at`), single-use or configurable `max_uses`, instant revocation (`revoked_at`), and ban checks preventing banned users from rejoining even with a fresh invite.

## 3. Group End-to-End Encryption (MLS RFC 9420 Design & Honest Status)
- **Target Protocol:** Messaging Layer Security (**MLS, RFC 9420**) — chosen over naive pairwise fan-out for `O(log N)` group key updates and forward secrecy / post-compromise security.
- **Implemented in Phase 7:** Server-side **`key_epoch`** tracking + immutable `group_member_key_epochs` log incremented atomically inside transactions on every member join, removal, leave, or ban.
- **Honest Status:** Full cryptographic MLS TreeKEM commit/welcome execution is **NOT** yet wired into client binaries — therefore groups are currently marked `is_e2ee = false` (transport-encrypted via TLS / Nearby / DTLS only). We **never** claim MLS group E2EE is complete until audited client execution lands.

## 4. Offline, Nearby & Mesh Group Delivery
- Group messages keep their canonical `clientMsgId` and `conversationId` across Cloud, Offline Outbox, Nearby, and Mesh bundles.
- Relay acknowledgements (`RELAY_STORED`) **never** mark a group message as delivered to every member — only each recipient's `RECIPIENT_PERSISTED` ACK confirms delivery.
- Private and unlisted communities never leak descriptions, channels, or member lists in `/api/v1/communities/discover` or RLS reads.
