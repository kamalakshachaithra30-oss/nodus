# MESH_ROUTING_SPECIFICATION.md — Nodus

> **Phase:** 6 — Store-and-Forward Mesh Messaging Network  
> **Source of truth:** `packages/mesh-core/src/routing.ts`

## 1. Pluggable Routing Strategies
| Strategy | Behavior | Use Case |
|---|---|---|
| `direct_delivery` | Forwards ONLY when the intended recipient is directly connected | Ultra-low overhead / strict privacy |
| `epidemic` | Forwards eligible bundles to every opted-in connected peer lacking them (strictly bounded by TTL, hops & quotas) | Dense short-lived partitions |
| `spray_and_wait` | Binary Spray-and-Wait: splits forwarding allowance (`floor(copies/2)` to peer, keeps `ceil(copies/2)`); holds final copy for direct delivery | Balanced delivery rate vs replication cost |
| `adaptive` *(default)* | Always checks direct delivery first → orders bundles by priority (`critical` > `high` > `normal` > `low`) then earliest expiry (EDF) → applies binary Spray-and-Wait over best-quality opted-in peers | General production default |

## 2. Routing Signals (Zero Location Tracking)
- Recipient reachability (anonymous tag / device hint match).
- Peer opt-in consent (`relayOptedIn === true`).
- Available relay storage bytes ≥ bundle size.
- Connection quality score (`0..1`) and recency of last successful forward.
- Remaining hop budget (`hopCount < maxHops`) and TTL (`now < expiresAtMs`).
- Never requires GPS or precise physical location tracking.
