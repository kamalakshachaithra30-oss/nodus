import { describe, expect, it } from "vitest";
import {
  buildDirectPairKey,
  canTransitionDeliveryState,
  compareMessagesChronologically,
  computeRetryDelayMs,
  formatSafetyFingerprint,
  generateUuidV7,
  isConfirmedDelivered,
  isPairingExpired,
  isPermanentSyncError,
  isValidUuid,
  messageDedupKey,
  parseQrChunkFrame,
  selectAdaptiveMessageRoute,
  selectBestTransport,
  splitPayloadForQr,
} from "./index.js";

describe("@nodus/protocol state machine & routing", () => {
  it("prevents invalid delivery state jumps and never falsely reports delivered", () => {
    expect(isConfirmedDelivered("queued_local")).toBe(false);
    expect(isConfirmedDelivered("relay_accepted")).toBe(false);
    expect(isConfirmedDelivered("server_stored")).toBe(false);
    expect(isConfirmedDelivered("recipient_delivered")).toBe(true);
    expect(isConfirmedDelivered("read")).toBe(true);

    expect(canTransitionDeliveryState("relay_accepted", "read")).toBe(false);
    expect(canTransitionDeliveryState("relay_accepted", "recipient_delivered")).toBe(true);
    expect(canTransitionDeliveryState("sending_server", "server_stored")).toBe(true);
  });

  it("builds stable dedup and direct pair keys regardless of argument order", () => {
    expect(buildDirectPairKey("user-b", "user-a")).toBe(
      buildDirectPairKey("user-a", "user-b")
    );
    expect(messageDedupKey("c1", "u1", "m1")).toBe("c1:u1:m1");
  });

  it("selects best available route in priority order", () => {
    expect(
      selectBestTransport({
        payloadBytes: 512,
        allowMeshRelay: true,
        transports: [
          { kind: "cloud", available: true, connected: true },
          { kind: "webrtc_p2p", available: true, connected: true, estimatedRttMs: 40 },
        ],
      })
    ).toBe("webrtc_p2p");

    expect(
      selectBestTransport({
        payloadBytes: 512,
        allowMeshRelay: false,
        transports: [
          { kind: "cloud", available: true, connected: true },
          { kind: "mesh_relay", available: true, connected: true },
        ],
      })
    ).toBe("cloud");

    expect(
      selectBestTransport({
        payloadBytes: 512,
        allowMeshRelay: false,
        transports: [
          { kind: "cloud", available: false, connected: false },
          { kind: "mesh_relay", available: true, connected: true },
        ],
      })
    ).toBe("offline_queue");

    expect(
      selectBestTransport({
        payloadBytes: 1024,
        allowMeshRelay: true,
        transports: [
          { kind: "cloud", available: false, connected: false },
          { kind: "mesh_relay", available: true, connected: true },
        ],
      })
    ).toBe("mesh_relay");

    expect(
      selectBestTransport({
        payloadBytes: 500_000,
        allowMeshRelay: true,
        transports: [
          { kind: "cloud", available: false, connected: false },
          { kind: "mesh_relay", available: true, connected: true },
        ],
      })
    ).toBe("offline_queue");
  });

  it("generates unique valid RFC 9562 UUIDv7 identifiers", () => {
    const a = generateUuidV7(1700000000000);
    const b = generateUuidV7(1700000000001);
    expect(isValidUuid(a)).toBe(true);
    expect(isValidUuid(b)).toBe(true);
    expect(a).not.toBe(b);
    expect(a[14]).toBe("7");
    expect(b > a).toBe(true);
  });

  it("computes bounded exponential backoff with jitter and classifies permanent sync errors", () => {
    const d0 = computeRetryDelayMs(0, 1000, 10000, 0);
    const d1 = computeRetryDelayMs(1, 1000, 10000, 0);
    const d2 = computeRetryDelayMs(2, 1000, 10000, 0.5);
    const dCap = computeRetryDelayMs(20, 1000, 10000, 1);
    expect(d0).toBe(1000);
    expect(d1).toBe(2000);
    expect(d2).toBe(4500);
    expect(dCap).toBe(10000);

    expect(isPermanentSyncError(403, "FORBIDDEN")).toBe(true);
    expect(isPermanentSyncError(400, "VALIDATION_ERROR")).toBe(true);
    expect(isPermanentSyncError(503, "SERVICE_UNAVAILABLE")).toBe(false);
    expect(isPermanentSyncError(500, "INTERNAL_ERROR")).toBe(false);

    const ordered = [
      { clientMsgId: "01900000-0000-7000-8000-000000000002", clientCreatedAt: "2026-12-24T10:00:00.000Z" },
      { clientMsgId: "01900000-0000-7000-8000-000000000001", clientCreatedAt: "2026-12-24T10:00:00.000Z" },
      { clientMsgId: "01900000-0000-7000-8000-000000000003", clientCreatedAt: "2026-12-24T09:59:59.000Z" },
    ].sort(compareMessagesChronologically);
    expect(ordered.map((x) => x.clientMsgId.slice(-1))).toEqual(["3", "1", "2"]);
  });

  it("splits/parses multi-part QR frames, formats fingerprints, and picks adaptive routes", () => {
    expect(formatSafetyFingerprint("abcdef0123456789abcdef012345")).toBe(
      "ABCD-EF01-2345-6789-ABCD-EF01"
    );
    expect(isPairingExpired(1000, 2000)).toBe(true);
    expect(isPairingExpired(5000, 2000)).toBe(false);

    const payload = "X".repeat(2000);
    const frames = splitPayloadForQr(payload, "pid123", 900);
    expect(frames.length).toBe(3);
    const parsed0 = parseQrChunkFrame(frames[0]!);
    expect(parsed0?.index).toBe(1);
    expect(parsed0?.total).toBe(3);

    expect(
      selectAdaptiveMessageRoute({
        isPeerTrusted: true,
        isDirectDataChannelOpen: true,
        isDirectConnectionHealthy: true,
        isCloudConnected: true,
        isServerReachable: true,
        preferDirect: true,
      })
    ).toBe("webrtc_p2p");
    expect(
      selectAdaptiveMessageRoute({
        isPeerTrusted: false,
        isDirectDataChannelOpen: true,
        isDirectConnectionHealthy: true,
        isCloudConnected: true,
        isServerReachable: true,
        preferDirect: true,
      })
    ).toBe("cloud");
    expect(
      selectAdaptiveMessageRoute({
        isPeerTrusted: true,
        isDirectDataChannelOpen: false,
        isDirectConnectionHealthy: false,
        isCloudConnected: false,
        isServerReachable: false,
        preferDirect: true,
      })
    ).toBe("offline_queue");
  });
});
