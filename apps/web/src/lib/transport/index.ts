import {
  selectBestTransport,
  type TransportHealth,
  type TransportKind,
} from "@nodus/protocol";

export interface BrowserCapabilitySnapshot {
  online: boolean;
  hasIndexedDb: boolean;
  hasServiceWorker: boolean;
  hasWebRtc: boolean;
  hasWebCrypto: boolean;
  supportsNativeNearby: false;
  supportsBackgroundMesh: false;
  activeRouteRecommendation: TransportKind | "offline_queue";
  transports: TransportHealth[];
}

/**
 * Phase 1 Communication Engine Foundation.
 *
 * Truthfully inspects real browser APIs — never simulates fake nearby peers
 * or pretends browsers support background Bluetooth/Wi-Fi Direct mesh relays.
 * Live Socket.IO, IndexedDB outbox, WebRTC QR pairing, and native bridges
 * plug into these same @nodus/protocol contracts in Phases 2–6.
 */
export function inspectBrowserCapabilities(allowMeshRelay = false): BrowserCapabilitySnapshot {
  const isBrowser = typeof window !== "undefined";
  const online = isBrowser ? navigator.onLine : true;
  const hasIndexedDb = isBrowser ? "indexedDB" in window : false;
  const hasServiceWorker = isBrowser ? "serviceWorker" in navigator : false;
  const hasWebRtc = isBrowser ? "RTCPeerConnection" in window : false;
  const hasWebCrypto = isBrowser ? Boolean(window.crypto?.subtle) : false;

  const transports: TransportHealth[] = [
    {
      kind: "cloud",
      available: true,
      connected: online,
      reason: online ? "Phase 2 Socket.IO ready" : "Browser reports offline",
    },
    {
      kind: "webrtc_p2p",
      available: hasWebRtc,
      connected: false,
      reason: hasWebRtc
        ? "Phase 4 QR / WebRTC pairing planned"
        : "WebRTC unavailable in this browser",
    },
    {
      kind: "nearby_native",
      available: false,
      connected: false,
      reason: "Requires native Android/iOS app (Phase 5)",
    },
    {
      kind: "mesh_relay",
      available: false,
      connected: false,
      reason: "Background mesh unavailable in browsers (Phase 5–6 native)",
    },
  ];

  const activeRouteRecommendation = selectBestTransport({
    transports,
    payloadBytes: 512,
    allowMeshRelay,
  });

  return {
    online,
    hasIndexedDb,
    hasServiceWorker,
    hasWebRtc,
    hasWebCrypto,
    supportsNativeNearby: false,
    supportsBackgroundMesh: false,
    activeRouteRecommendation,
    transports,
  };
}
