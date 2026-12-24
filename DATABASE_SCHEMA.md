# DATABASE_SCHEMA.md — Nodus

> **Database Engine:** PostgreSQL 16+ (Supabase compatible, standard SQL migrations)  
> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Migration Location:** `db/migrations/` (starting with `0001_initial_schema.sql` in Phase 1)

---

## 1. Design Principles

1. **Zero Separate Inboxes:** Online, Offline, Direct Nearby, and Mesh messages all live in the **single** `messages` table under a single `conversation_id`. Delivery transport metadata is recorded per-hop/per-attempt in `message_routes` and `relay_messages`.
2. **Idempotent Offline-First Writes:** Client-generated UUIDv7 (`client_msg_id`) with `UNIQUE (conversation_id, sender_id, client_msg_id)` guarantees zero duplicate rows when retrying or switching routes.
3. **Zero Plaintext Passwords / Private Keys:** Authentication credentials reside solely in `auth.users` (Supabase Auth / Argon2id). `device_keys` stores **public** identity keys, signed pre-keys, and one-time pre-keys ONLY — never private keys in plaintext.
4. **Defense-in-Depth Security:** Every user-scoped table enables PostgreSQL Row Level Security (RLS) for Supabase client access protection, AND the Node.js API enforces explicit membership/RBAC checks.
5. **Cursor-Based Pagination:** Composite descending indexes `(conversation_id, created_at DESC, id DESC)` support deterministic keyset pagination without `OFFSET` drift.

---

## 2. Entity-Relationship Overview

```mermaid
erDiagram
    PROFILES ||--o{ DEVICES : owns
    PROFILES ||--o{ DEVICE_SESSIONS : has
    PROFILES ||--o| USER_SETTINGS : configures
    DEVICES ||--o{ DEVICE_KEYS : publishes
    DEVICES ||--o{ ENCRYPTION_SESSIONS : maintains

    PROFILES ||--o{ CONTACTS : manages
    PROFILES ||--o{ BLOCKS : blocks

    CONVERSATIONS ||--o{ CONVERSATION_MEMBERS : includes
    CONVERSATIONS ||--o{ MESSAGES : contains
    MESSAGES ||--o{ MESSAGE_RECEIPTS : tracks
    MESSAGES ||--o{ ATTACHMENTS : attaches
    MESSAGES ||--o{ REACTIONS : receives
    MESSAGES ||--o{ MESSAGE_ROUTES : routed_via
    MESSAGES ||--o{ RELAY_MESSAGES : relayed_as
    MESSAGES ||--o{ BOOKMARKS : saved_in

    SPACES ||--o{ CHANNELS : organizes
    SPACES ||--o{ SPACE_MEMBERS : joins
    CHANNELS ||--o{ CHANNEL_MEMBERS : allows
    CHANNELS ||--|| CONVERSATIONS : backs

    CONVERSATIONS ||--o{ TASKS : hosts
    CONVERSATIONS ||--o{ REMINDERS : hosts
    CONVERSATIONS ||--o{ SHARED_NOTES : hosts
    CONVERSATIONS ||--o{ EVENTS : hosts
    MESSAGES ||--o{ TASKS : converts_to
```

---

## 3. Complete Table Inventory (31 Tables)

### 3.1 Identity, Devices & Settings (Phase 1)

#### `profiles`
Links 1:1 to `auth.users(id)` (Supabase Auth) — never stores passwords.
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` |
| `username` | `CITEXT` | `UNIQUE NOT NULL`, check `^[a-zA-Z0-9_]{3,30}$` |
| `display_name` | `TEXT` | `NOT NULL`, length 1–64 |
| `bio` | `TEXT` | `NOT NULL DEFAULT ''`, max 280 chars |
| `status_text` | `TEXT` | `NOT NULL DEFAULT ''`, max 120 chars |
| `avatar_url` | `TEXT` | Storage object key or signed path |
| `role` | `TEXT` | `NOT NULL DEFAULT 'user' CHECK (role IN ('user','moderator','admin'))` |
| `is_discoverable` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `last_seen_at` | `TIMESTAMPTZ` | Updated by presence flush |
| `is_suspended` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Indexes: `idx_profiles_username_trgm` (GIN trigram for fast discovery), `idx_profiles_discoverable`.

#### `user_settings`
| Column | Type | Constraints / Notes |
|---|---|---|
| `user_id` | `UUID` | `PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE` |
| `theme` | `TEXT` | `NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark','light','system'))` |
| `accent_color` | `TEXT` | `NOT NULL DEFAULT 'cobalt' CHECK (accent_color IN ('cobalt','violet','cyan','emerald','amber','rose'))` |
| `reduced_motion` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `last_seen_visibility` | `TEXT` | `NOT NULL DEFAULT 'contacts' CHECK (... IN ('everyone','contacts','nobody'))` |
| `read_receipts_enabled` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `typing_indicators_enabled` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `allow_nearby_discovery` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `allow_mesh_relay` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `relay_max_storage_mb` | `INT` | `NOT NULL DEFAULT 50 CHECK (relay_max_storage_mb BETWEEN 0 AND 500)` |
| `relay_max_bandwidth_mb_day` | `INT` | `NOT NULL DEFAULT 100 CHECK (relay_max_bandwidth_mb_day BETWEEN 0 AND 1024)` |
| `ai_external_consent` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `notification_prefs` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `devices`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `device_name` | `TEXT` | `NOT NULL` (e.g., `Chrome on Windows`) |
| `platform` | `TEXT` | `NOT NULL CHECK (platform IN ('web','pwa','android','ios','desktop'))` |
| `app_version` | `TEXT` | Client build version |
| `push_token` | `TEXT` | Optional encrypted Web Push / FCM / APNs endpoint |
| `capabilities` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` (e.g., `webrtc`, `nearby`, `mesh_relay`) |
| `last_active_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `revoked_at` | `TIMESTAMPTZ` | Non-null once revoked |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Index: `idx_devices_user_active (user_id) WHERE revoked_at IS NULL`.

#### `device_sessions`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `device_id` | `UUID` | `NOT NULL REFERENCES devices(id) ON DELETE CASCADE` |
| `auth_session_id` | `TEXT` | Hash/reference to Supabase Auth session ID (`UNIQUE`) |
| `ip_prefix` | `INET` | Truncated `/24` or `/48` for privacy-preserving security log |
| `user_agent` | `TEXT` | Parsed summary |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` |
| `revoked_at` | `TIMESTAMPTZ` | Null if active |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Index: `idx_sessions_user_active (user_id, last_seen_at DESC) WHERE revoked_at IS NULL`.

---

### 3.2 Cryptographic Keys & Sessions (Phase 4–6)

#### `device_keys`
Public keys ONLY — server NEVER stores private keys in plaintext.
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `device_id` | `UUID` | `NOT NULL REFERENCES devices(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `key_type` | `TEXT` | `NOT NULL CHECK (key_type IN ('identity_x25519','identity_ed25519','signed_prekey','one_time_prekey'))` |
| `key_id` | `INT` | Numeric key identifier for protocol lookups |
| `public_key` | `BYTEA` | `NOT NULL` raw public key bytes |
| `signature` | `BYTEA` | Signature by identity Ed25519 key (required for `signed_prekey`) |
| `is_consumed` | `BOOLEAN` | `NOT NULL DEFAULT false` (one-time prekeys marked true atomically) |
| `expires_at` | `TIMESTAMPTZ` | For rotating signed prekeys |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Unique: `UNIQUE (device_id, key_type, key_id)`.

#### `encryption_sessions`
Tracks non-secret metadata/ratchet epoch between two devices (ratchet state secrets remain on client devices!).
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `local_device_id` | `UUID` | `NOT NULL REFERENCES devices(id) ON DELETE CASCADE` |
| `remote_device_id` | `UUID` | `NOT NULL REFERENCES devices(id) ON DELETE CASCADE` |
| `protocol_version` | `TEXT` | `NOT NULL DEFAULT 'nodus-x3dh-dr-v1'` |
| `session_fingerprint` | `TEXT` | Public verification hash for UI safety number |
| `key_epoch` | `INT` | `NOT NULL DEFAULT 1` |
| `is_verified` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `verified_at` | `TIMESTAMPTZ` | Timestamp when user verified QR/safety number |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Unique: `UNIQUE (local_device_id, remote_device_id)`.

---

### 3.3 Contacts & Safety (Phase 2)

#### `contacts`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `owner_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `contact_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `nickname` | `TEXT` | Optional private alias |
| `status` | `TEXT` | `NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined'))` |
| `requested_by` | `UUID` | `NOT NULL REFERENCES profiles(id)` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Check: `owner_id <> contact_id`. Unique: `UNIQUE (owner_id, contact_id)`.

#### `blocks`
| Column | Type | Constraints / Notes |
|---|---|---|
| `blocker_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `blocked_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `reason` | `TEXT` | Optional private note |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

PK: `PRIMARY KEY (blocker_id, blocked_id)`. Check: `blocker_id <> blocked_id`.

---

### 3.4 Unified Conversations & Messaging (Phase 2, 3, 7, 8)

#### `conversations`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `type` | `TEXT` | `NOT NULL CHECK (type IN ('direct','group','channel','saved'))` |
| `direct_pair_key` | `TEXT` | `UNIQUE` canonical `min(u1,u2):max(u1,u2)` for `type='direct'` (prevents duplicate 1:1 chats!) |
| `title` | `TEXT` | Required for groups/channels; null for direct |
| `description` | `TEXT` | Group/channel description |
| `avatar_url` | `TEXT` | Optional group icon |
| `created_by` | `UUID` | `REFERENCES profiles(id) ON DELETE SET NULL` |
| `channel_id` | `UUID` | `UNIQUE` nullable FK to `channels(id)` (Phase 7) |
| `is_e2ee` | `BOOLEAN` | `NOT NULL DEFAULT false` (enabled per crypto rollout) |
| `workspace_enabled` | `BOOLEAN` | `NOT NULL DEFAULT true` (tasks/notes/events panel) |
| `last_message_id` | `UUID` | Denormalized pointer for fast inbox sorting |
| `last_message_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `invite_code` | `TEXT` | `UNIQUE` optional hashed/random invite token |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Index: `idx_conversations_last_msg (last_message_at DESC, id DESC)`.

#### `conversation_members`
| Column | Type | Constraints / Notes |
|---|---|---|
| `conversation_id` | `UUID` | `NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `role` | `TEXT` | `NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member'))` |
| `joined_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `left_at` | `TIMESTAMPTZ` | Soft-leave preserves historical message attribution |
| `muted_until` | `TIMESTAMPTZ` | Null = unmuted; `'infinity'` = forever |
| `is_archived` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `is_pinned` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `last_read_message_id` | `UUID` | Cursor for unread calculation |
| `last_read_at` | `TIMESTAMPTZ` | Timestamp of last read |
| `unread_count` | `INT` | `NOT NULL DEFAULT 0 CHECK (unread_count >= 0)` |
| `draft_text` | `TEXT` | Optional synced draft |
| `cleared_before_at` | `TIMESTAMPTZ` | Per-user chat clear watermark |

PK: `PRIMARY KEY (conversation_id, user_id)`.  
Indexes: `idx_conv_members_user_inbox (user_id, is_archived, is_pinned DESC)`.

#### `messages`
Single source of truth for ALL transports (Cloud, Offline Sync, Nearby P2P, Mesh).
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` (UUIDv7) |
| `client_msg_id` | `UUID` | `NOT NULL` client-generated UUIDv7 for idempotency |
| `conversation_id` | `UUID` | `NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` |
| `sender_id` | `UUID` | `NOT NULL REFERENCES profiles(id)` |
| `sender_device_id` | `UUID` | `REFERENCES devices(id) ON DELETE SET NULL` |
| `message_type` | `TEXT` | `NOT NULL DEFAULT 'text' CHECK (message_type IN ('text','image','video','audio','voice','file','system','event_card','task_card'))` |
| `body` | `TEXT` | Plaintext if non-E2EE channel; `NULL` when E2EE |
| `ciphertext` | `BYTEA` | AEAD-encrypted payload when `is_encrypted = true` |
| `encryption_header` | `JSONB` | Protocol version, nonce, ratchet/key epoch (never private keys) |
| `is_encrypted` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `origin_transport` | `TEXT` | `NOT NULL DEFAULT 'cloud' CHECK (origin_transport IN ('cloud','webrtc_p2p','nearby_native','mesh_relay'))` |
| `reply_to_id` | `UUID` | `REFERENCES messages(id) ON DELETE SET NULL` |
| `forwarded_from_id` | `UUID` | `REFERENCES messages(id) ON DELETE SET NULL` |
| `is_pinned` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `edited_at` | `TIMESTAMPTZ` | Non-null after edit |
| `deleted_for_all_at` | `TIMESTAMPTZ` | Tombstone (body/ciphertext scrubbed on delete) |
| `deleted_for_users` | `UUID[]` | `NOT NULL DEFAULT '{}'` (or join table at very large scale) |
| `search_vector` | `TSVECTOR` | Generated column on non-encrypted `body` for FTS |
| `client_created_at` | `TIMESTAMPTZ` | `NOT NULL` original creation timestamp (offline/mesh ordering) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` server ingestion time |

Unique: `UNIQUE (conversation_id, sender_id, client_msg_id)`.  
Indexes: `idx_messages_cursor (conversation_id, client_created_at DESC, id DESC)`, `idx_messages_search USING GIN (search_vector) WHERE is_encrypted = false`.

#### `message_edits`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `message_id` | `UUID` | `NOT NULL REFERENCES messages(id) ON DELETE CASCADE` |
| `previous_body` | `TEXT` | Null if E2EE |
| `previous_ciphertext` | `BYTEA` | For E2EE audit history |
| `edited_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `scheduled_messages`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `conversation_id` | `UUID` | `NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` |
| `sender_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `payload` | `JSONB` | Text/media/header payload |
| `send_at` | `TIMESTAMPTZ` | `NOT NULL` |
| `status` | `TEXT` | `NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sent','cancelled','failed'))` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `message_receipts`
| Column | Type | Constraints / Notes |
|---|---|---|
| `message_id` | `UUID` | `NOT NULL REFERENCES messages(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `device_id` | `UUID` | `REFERENCES devices(id) ON DELETE SET NULL` |
| `state` | `TEXT` | `NOT NULL CHECK (state IN ('relay_accepted','server_stored','delivered','read'))` |
| `transport` | `TEXT` | `NOT NULL CHECK (transport IN ('cloud','webrtc_p2p','nearby_native','mesh_relay'))` |
| `verified_signature` | `BYTEA` | Optional Ed25519 ACK signature from recipient device |
| `recorded_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

PK: `PRIMARY KEY (message_id, user_id, state)`.

#### `attachments`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `message_id` | `UUID` | `REFERENCES messages(id) ON DELETE CASCADE` (nullable during pre-upload) |
| `uploader_id` | `UUID` | `NOT NULL REFERENCES profiles(id)` |
| `conversation_id` | `UUID` | `NOT NULL REFERENCES conversations(id) ON DELETE CASCADE` |
| `storage_key` | `TEXT` | `NOT NULL UNIQUE` object key in R2 / Supabase Storage |
| `thumbnail_key` | `TEXT` | Optional thumbnail key |
| `file_name` | `TEXT` | `NOT NULL` sanitized filename |
| `mime_type` | `TEXT` | `NOT NULL` server-validated MIME |
| `size_bytes` | `BIGINT` | `NOT NULL CHECK (size_bytes >= 0)` |
| `width` / `height` / `duration_ms` | `INT` | Media dimensions / voice duration |
| `sha256_hash` | `BYTEA` | Integrity checksum |
| `is_encrypted` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `encryption_meta` | `JSONB` | Nonce/algorithm if client-encrypted |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `reactions`
| Column | Type | Constraints / Notes |
|---|---|---|
| `message_id` | `UUID` | `NOT NULL REFERENCES messages(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `emoji` | `TEXT` | `NOT NULL` length 1–16 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

PK: `PRIMARY KEY (message_id, user_id, emoji)`.

#### `bookmarks`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `user_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `message_id` | `UUID` | `NOT NULL REFERENCES messages(id) ON DELETE CASCADE` |
| `note` | `TEXT` | Optional personal annotation |
| `tags` | `TEXT[]` | `NOT NULL DEFAULT '{}'` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Unique: `UNIQUE (user_id, message_id)`.

---

### 3.5 Relay & Adaptive Routing (Phase 4–6)

#### `relay_devices`
Tracks consented relay nodes (opt-in only).
| Column | Type | Constraints / Notes |
|---|---|---|
| `device_id` | `UUID` | `PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE` |
| `owner_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `relay_enabled` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `storage_quota_mb` | `INT` | `NOT NULL DEFAULT 50` |
| `bandwidth_quota_mb_day` | `INT` | `NOT NULL DEFAULT 100` |
| `bytes_relayed_today` | `BIGINT` | `NOT NULL DEFAULT 0` |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `relay_messages`
Stores encrypted store-and-forward envelopes awaiting pickup (blind to payload!).
| Column | Type | Constraints / Notes |
|---|---|---|
| `envelope_id` | `UUID` | `PRIMARY KEY` |
| `recipient_routing_tag` | `BYTEA` | `NOT NULL` opaque HMAC/hash tag (avoids leaking social graph where configured) |
| `sender_routing_tag` | `BYTEA` | `NOT NULL` opaque sender tag |
| `encrypted_payload` | `BYTEA` | `NOT NULL` AEAD ciphertext + ephemeral pubkey |
| `envelope_signature` | `BYTEA` | `NOT NULL` Ed25519 signature over canonical header + payload |
| `hop_count` | `SMALLINT` | `NOT NULL DEFAULT 0 CHECK (hop_count >= 0)` |
| `ttl_hops` | `SMALLINT` | `NOT NULL DEFAULT 5 CHECK (ttl_hops BETWEEN 1 AND 10)` |
| `size_bytes` | `INT` | `NOT NULL CHECK (size_bytes <= 262144)` (256 KB max mesh envelope) |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` (max 72h from creation) |
| `delivered_ack_at` | `TIMESTAMPTZ` | Null until signed recipient ACK received |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Indexes: `idx_relay_recipient (recipient_routing_tag, expires_at)`, `idx_relay_expiry (expires_at)` (for GC cron).

#### `message_routes`
Observability & route deduplication ledger (never stores plaintext).
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `message_id` | `UUID` | `REFERENCES messages(id) ON DELETE CASCADE` |
| `client_msg_id` | `UUID` | `NOT NULL` |
| `transport` | `TEXT` | `NOT NULL CHECK (transport IN ('cloud','webrtc_p2p','nearby_native','mesh_relay'))` |
| `hop_count` | `SMALLINT` | `NOT NULL DEFAULT 0` |
| `latency_ms` | `INT` | Observed round-trip/delivery time |
| `outcome` | `TEXT` | `NOT NULL CHECK (outcome IN ('queued','accepted','delivered','duplicate_ignored','failed','expired'))` |
| `recorded_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

---

### 3.6 Communities / Spaces (Phase 7)

#### `spaces`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `slug` | `CITEXT` | `UNIQUE NOT NULL` |
| `name` | `TEXT` | `NOT NULL` |
| `description` | `TEXT` | `NOT NULL DEFAULT ''` |
| `category` | `TEXT` | `college`, `business`, `club`, `org`, `friends`, `community` |
| `visibility` | `TEXT` | `NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','invite_only'))` |
| `icon_url` / `banner_url` | `TEXT` | Media keys |
| `owner_id` | `UUID` | `NOT NULL REFERENCES profiles(id)` |
| `is_verified` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `member_count` | `INT` | `NOT NULL DEFAULT 1` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `space_members`
PK `(space_id, user_id)`, `role IN ('owner','admin','moderator','member','guest')`, `status IN ('active','muted','banned')`, `joined_at`.

#### `channels`
`id PK`, `space_id FK spaces`, `slug`, `name`, `description`, `channel_type IN ('text','announcement','forum','voice','resources')`, `visibility IN ('space_members','restricted')`, `position INT`, `created_at`.

#### `channel_members`
PK `(channel_id, user_id)`, `role IN ('admin','moderator','member','viewer')`, `joined_at`.

---

### 3.7 Conversation Workspace & Productivity (Phase 8)

#### `tasks`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `conversation_id` | `UUID` | `REFERENCES conversations(id) ON DELETE CASCADE` (null = personal task) |
| `owner_id` | `UUID` | `NOT NULL REFERENCES profiles(id) ON DELETE CASCADE` |
| `assignee_id` | `UUID` | `REFERENCES profiles(id) ON DELETE SET NULL` |
| `source_message_id` | `UUID` | `REFERENCES messages(id) ON DELETE SET NULL` (links back to original message!) |
| `title` | `TEXT` | `NOT NULL` |
| `description` | `TEXT` | `NOT NULL DEFAULT ''` |
| `status` | `TEXT` | `NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done','cancelled'))` |
| `priority` | `TEXT` | `NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent'))` |
| `due_at` | `TIMESTAMPTZ` | Optional deadline |
| `version` | `INT` | `NOT NULL DEFAULT 1` (optimistic concurrency for offline conflict detection) |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

#### `reminders`
`id PK`, `user_id FK`, `conversation_id FK nullable`, `source_message_id FK nullable`, `task_id FK nullable`, `title`, `remind_at TIMESTAMPTZ NOT NULL`, `repeat_rule TEXT`, `status IN ('pending','fired','snoozed','done')`, `created_at`.

#### `shared_notes`
`id PK`, `conversation_id FK nullable`, `owner_id FK`, `title`, `content_md TEXT NOT NULL DEFAULT ''`, `version INT NOT NULL DEFAULT 1`, `last_edited_by FK`, `updated_at`, `created_at`.

#### `events`
`id PK`, `conversation_id FK nullable`, `space_id FK nullable`, `creator_id FK`, `title`, `description`, `location`, `starts_at TIMESTAMPTZ NOT NULL`, `ends_at TIMESTAMPTZ`, `all_day BOOLEAN DEFAULT false`, `rsvp_summary JSONB DEFAULT '{}'`, `created_at`.

---

### 3.8 Notifications, Moderation & Audit (Phase 2, 7, 10)

#### `notifications`
`id PK`, `user_id FK`, `type TEXT`, `title`, `body`, `actor_id FK nullable`, `resource_type`, `resource_id UUID`, `is_read BOOLEAN DEFAULT false`, `read_at TIMESTAMPTZ`, `created_at`.  
Index: `idx_notifications_user_unread (user_id, is_read, created_at DESC)`.

#### `reports`
`id PK`, `reporter_id FK`, `target_type IN ('user','message','space','channel')`, `target_id UUID NOT NULL`, `reason TEXT NOT NULL`, `details TEXT`, `status IN ('open','reviewing','resolved','dismissed')`, `resolved_by FK nullable`, `resolution_note TEXT`, `created_at`, `resolved_at`.

#### `audit_logs`
Append-only security & admin event log: `id BIGSERIAL PK`, `actor_id FK nullable`, `action TEXT NOT NULL`, `target_type`, `target_id`, `metadata JSONB`, `ip_prefix INET`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

---

## 4. Row Level Security (RLS) Policy Strategy

- Every table enables `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;`.
- Example policies:
  - `profiles`: SELECT allowed if `is_discoverable = true OR id = auth.uid()`; UPDATE only `id = auth.uid()` (cannot self-modify `role` or `is_suspended`).
  - `user_settings`, `device_sessions`, `bookmarks`, `notifications`: strictly `user_id = auth.uid()`.
  - `conversations`, `messages`: SELECT/INSERT only where `EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = ... AND user_id = auth.uid() AND left_at IS NULL)`.
  - `relay_messages`: no direct client SELECT of other users' envelopes except via verified API endpoints enforcing opaque routing tag + quota limits.
- Privileged mutations (admin suspension, role changes, atomic prekey consumption) run exclusively inside API service transactions using server-side role credentials.

---

## 5. Offline Sync & Conflict Rules

- **Messages:** Append-only immutable creation (idempotent on `(conversation_id, sender_id, client_msg_id)`); edits use last-writer-wins by `(edited_at, sender_device_id)`.
- **Tasks & Shared Notes:** Optimistic concurrency via integer `version` column. If client submits `base_version < current_version`, API returns `409 Conflict` with both versions so the client displays a clean merge/keep-mine/keep-server resolution dialog.
- **Settings & Read Pointers:** Read pointer (`last_read_at`) is monotonic (only advances forward).

---

## 6. Phase 1 Applied Migration Status

- Created [0001_initial_schema.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0001_initial_schema.sql) and rollback [0001_initial_schema.down.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0001_initial_schema.down.sql).
- Covers Phase 1 tables: `profiles` (with `account_status`, username regex, privilege-escalation guard trigger), `user_settings` (with `profile_photo_visibility`, relay quotas, `ai_external_consent`), `devices`, `device_sessions`, and `audit_logs`.
- Includes optional Supabase `auth.users` trigger `handle_new_auth_user()` with deterministic collision-safe username fallback.
- RLS enabled on all 5 tables. Ready to execute against a live Supabase PostgreSQL or local PostgreSQL 16+ instance (`psql` / Supabase SQL Editor).

---

## 7. Phase 2 Applied Migration Status

- Created [0002_phase2_messaging.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0002_phase2_messaging.sql) and rollback [0002_phase2_messaging.down.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0002_phase2_messaging.down.sql).
- Explicit table names aligned with Phase 2 implementation:
  - `contacts`, `user_blocks`, `user_reports`
  - `conversations` (`UNIQUE direct_pair_key` prevents duplicate 1:1 chats)
  - `conversation_members` (adds `is_marked_unread` and `hidden_at` for inbox delete)
  - `messages` (`UNIQUE (conversation_id, sender_id, client_msg_id)`, `search_vector` GIN index, cursor index `(conversation_id, client_created_at DESC, id DESC)`)
  - `message_edits`, `message_receipts`, `message_reactions`, `message_bookmarks`, `notifications`
- Added recursion-safe security-definer helper `public.is_conversation_member(conv_id, user_id)` used across RLS policies on all 11 tables.

---

## 8. Phase 3 Sync Migration & Client IndexedDB Schema

### Server Migration: [0003_phase3_sync_revisions.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0003_phase3_sync_revisions.sql)
- Added `server_seq BIGSERIAL NOT NULL`, `rev INT NOT NULL DEFAULT 1`, and `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()` to `public.messages`.
- Added trigger `trg_messages_bump_rev` incrementing `rev` and touching `updated_at` on every update (edits, pins, tombstones).
- Added indexes `idx_messages_server_seq` and `idx_messages_sync_delta (conversation_id, updated_at ASC, server_seq ASC)`.

### Client IndexedDB (`nodus_offline_v1`, Dexie)
Every object store prefixes keys with `ownerUserId` for strict account isolation:
`conversations`, `participants`, `messages`, `outbox`, `drafts`, `preferences`, `syncCheckpoints`, `failedSync`, `attachments`, `profiles`.

---

## 9. Phase 4 Migration (Applied Live to Supabase 2026-12-24)

- [0004_phase4_nearby.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0004_phase4_nearby.sql) (rollback: `0004_phase4_nearby.down.sql`)
- Tables created with RLS enabled:
  - `paired_devices`: trusted peer device relationships (`trust_status IN ('trusted','blocked','revoked')`, `safety_fingerprint`, `peer_public_key_spki`)
  - `peer_pairing_requests`: short-lived expiring pairing invitations (`nonce UNIQUE`, `expires_at`, status transitions) — zero indefinite SDP storage
  - `peer_connection_sessions`: lightweight metadata (`candidate_type`, `rtt_ms`, `bytes_sent`, `bytes_received`, `disconnect_reason`)
  - `direct_delivery_receipts`: verified direct P2P ACK ledger reconciled with server history






---

## Phase 5 Migration: `0005_phase5_mobile_push.sql`
- **`public.push_tokens`**: `id`, `user_id` (`FK profiles`), `device_id` (`FK devices`), `provider` (`expo` | `fcm` | `apns`), `token`, `app_version`, `enabled`, `created_at`, `updated_at`.
  - Unique constraint `(device_id, provider)` and partial index `(user_id, enabled) WHERE enabled = true`.
  - RLS policy `push_tokens_manage_own` (`auth.uid() = user_id`).
- **Native SQLite (`apps/mobile/src/lib/db/sqlite.ts`, `nodus_mobile_v1.db`)**: User-scoped (`owner_user_id`) parity tables — `conversations`, `messages`, `outbox`, `drafts`, `sync_checkpoints`, `paired_devices`, `receipts`, `attachments`, `contacts`.


---

## Phase 6 Migration: `0006_phase6_mesh.sql`
- Tables (opaque ciphertext + minimal routing metadata only — **never** plaintext or private keys):
  `mesh_protocol_versions`, `mesh_relay_preferences`, `mesh_bundles`, `mesh_forwarding_events`, `mesh_delivery_acknowledgements`, `mesh_attachment_chunks`.
- All tables enforce RLS. Local mobile storage adds `mesh_bundles` & `mesh_acks` in `apps/mobile/src/lib/db/mesh-sqlite.ts`.


---

## Phase 7 Migration: `0007_phase7_groups_communities.sql`
- Tables: `communities`, `community_members`, `groups`, `channels`, `group_invitations`, `group_join_requests`, `group_bans`, `moderation_actions`, `group_member_key_epochs`, `polls`, `poll_options`, `poll_votes`, `group_events`, `event_rsvps` (all RLS-enabled).
- Extended `conversation_members_role_chk` to include `'restricted'`.


---

## Phase 8 Migration: `0008_phase8_calls.sql`
- Tables (zero audio/video streams stored; all RLS-enabled):
  `call_sessions`, `call_participants`, `call_events`, `call_privacy_settings`, `group_call_rooms`.


---

## Phase 9 Migration: `0009_phase9_ai.sql`
- Tables (zero raw prompts/responses logged in usage records; all RLS-enabled):
  `ai_user_preferences`, `ai_consents`, `ai_usage_records`, `ai_memory_items`, `ai_action_drafts`, `ai_feedback`.


---

## Phase 10 Migration: `0010_phase10_security.sql`
- Tables (zero plaintext secrets or private keys; all RLS-enabled):
  `user_passkeys`, `user_mfa_methods`, `user_recovery_codes`, `key_verification_records`, `key_transparency_records`, `encrypted_backup_metadata`, `security_events`, `security_alerts`, `data_export_jobs`, `account_deletion_jobs`.
