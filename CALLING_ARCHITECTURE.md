# CALLING_ARCHITECTURE.md — Nodus

> **Phase:** 8 — Voice & Video Communication  
> **Core Principle:** Every call carries its own `call_id` referencing the canonical `conversation_id` — zero duplicate conversations or identities.

```mermaid
sequenceDiagram
    participant A as Caller (Web/Mobile)
    participant API as Nodus API + Socket.IO
    participant B as Recipient (Web/Mobile)
    A->>API: POST /api/v1/calls (conversationId, audio/video)
    API->>B: Socket call:invite (authenticated)
    B->>API: POST /api/v1/calls/:id/accept
    API->>A: Socket call:accepted
    A->>B: call:signal (SDP offer / answer / ICE via Socket.IO)
    A<-->>B: Direct WebRTC DTLS-SRTP Media (STUN / coturn TURN fallback)
    A->>API: POST /api/v1/calls/:id/end (duration & state saved)
```

## 1. Media Architecture Selection
- **One-to-One Calls:** Standard **WebRTC** (`RTCPeerConnection`) with DTLS-SRTP transport encryption, STUN + short-lived HMAC-SHA1 **coturn** TURN fallback (`/api/v1/nearby/ice-servers`), seamless voice→video upgrade (`addTrack` + renegotiate), desktop screen sharing (`getDisplayMedia`), and live `getStats()` quality classification.
- **Group Calls (Selected SFU: LiveKit):** Evaluated against mediasoup & Jitsi. **LiveKit** (Apache 2.0) was selected for single-binary self-hosting, first-class Web/React Native/Android/iOS SDKs, built-in simulcast/SVC, and SFrame E2EE integration path. Status is reported honestly via `GET /api/v1/calls/sfu-status` (requires `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`).

## 2. Nearby Calling Honesty & Mesh Separation
- **Live calls NEVER travel over delayed store-and-forward mesh (`@nodus/mesh-core`).**
- Direct nearby calling uses low-latency local LAN/hotspot WebRTC ICE host candidates where supported.
- Bluetooth Low Energy alone is never claimed capable of reliable live video.

## 3. Encryption & E2EE Honesty
- **1:1 WebRTC:** Protected by **DTLS-SRTP** transport encryption.
- **Group SFU (LiveKit):** Target frame-level E2EE is **SFrame (RFC 9605)**. Until client SFrame key exchange + MLS group keys are verified end-to-end, SFU-mediated calls are **not** falsely badged as E2EE.

## 4. Platform Feature Matrix
| Capability | Web Browser | Android App | iOS App |
|---|---|---|---|
| 1:1 Voice/Video | `getUserMedia` + `RTCPeerConnection` (implemented) | Dev build (`react-native-webrtc`, pending build) | Dev build (`react-native-webrtc`, pending macOS build) |
| Screen Sharing | `getDisplayMedia` (implemented) | `MediaProjection` + foreground service (planned) | `ReplayKit` broadcast ext (planned) |
| Incoming Calls | Socket.IO live modal while tab open | Core-Telecom / FCM (planned) | CallKit + PushKit VoIP (planned) |
| Quality Adaptation | Live `getStats()` → `excellent/good/fair/poor` (implemented) | Native RTCStatsReport | Native RTCStatsReport |

## 5. Estimated Self-Hosted Infrastructure Costs (Small–Medium Scale)
- **coturn TURN server (Oracle/Hetzner VPS):** ~\$5–\$12/month + bandwidth (~1–2 Mbps/video participant relay).
- **LiveKit SFU (single 2–4 vCPU node):** ~\$12–\$40/month; horizontal cluster scales per egress Mbps.
