# RELAY_SECURITY_POLICY.md — Nodus

1. **Strict Opt-In Only:** `DEFAULT_RELAY_POLICY.enabled === false`. No device may silently forward third-party messages. Users can stop relaying immediately in `/mesh` (web) or `Mesh Relay Network` (mobile).
2. **Zero Plaintext on Relays:** Bundles are sealed with standard WebCrypto **ECDH P-256 + AES-256-GCM** bound to AAD (`conversationId:originalMessageId:senderTag:recipientTag`). Relays never receive private keys and cannot decrypt message content.
3. **Honest E2EE Boundary:** Per-bundle asymmetric sealing protects third-party relays from reading messages. Full Signal Double Ratchet (forward secrecy / post-compromise security) and group MLS encryption remain separately tracked security milestones.
4. **Abuse & Flooding Controls:** Peer block list, SHA-256 integrity validation, protocol version check, bundle size cap (`256 KB`), TTL cap (`72h`), hop hard cap (`10`), copy hard cap (`8`), storage quotas, and daily bandwidth limits.
5. **Own-Message Protection:** Third-party eviction NEVER deletes the user's own unsynchronized outgoing messages.
