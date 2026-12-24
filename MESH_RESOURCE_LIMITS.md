# MESH_RESOURCE_LIMITS.md — Nodus

| Resource | Default Limit | Hard Cap | Notes |
|---|---|---|---|
| Text/control bundle size | 256 KB | 256 KB | Larger payloads rejected (`OVERSIZED`) |
| Attachment manifest total size | 10 MB | 10 MB | Opt-in (`allowAttachmentBundles: false` default) |
| Attachment chunk size | 32 KB | 32 KB | SHA-256 verified per chunk |
| Relay storage quota | 50 MB | 500 MB | Priority-aware LRU eviction (lowest priority, oldest first) |
| Max stored third-party bundles | 500 | 5,000 | User's own outgoing bundles excluded from eviction |
| Daily relay bandwidth | 100 MB/day | 1,024 MB/day | Stops forwarding once exceeded |
| Bundle TTL (lifetime) | 24 hours | 72 hours | Expired third-party bundles pruned automatically |
| Max forwarding hops | 5 | 10 | Stops forwarding at `hopCount >= maxHops` |
| Spray-and-Wait initial copies | 4 | 8 | Binary split; final copy held for direct delivery |
| Simultaneous mesh peers | 6 | 16 | Enforces battery/memory ceiling |
