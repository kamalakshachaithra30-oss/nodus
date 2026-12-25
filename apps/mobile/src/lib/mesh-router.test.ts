import { describe, expect, it } from "vitest";
import { canForwardMeshBundle, selectOptimalTransport } from "./mesh-router";

describe("mesh-router", () => {
  it("selects cloud -> nearby_native -> mesh_relay -> local_queued in priority order", () => {
    expect(
      selectOptimalTransport({
        internetConnected: true,
        hasDirectNearbyPeer: true,
        meshRelayEnabled: true,
        hasConnectedRelayPeer: true,
      })
    ).toBe("cloud");

    expect(
      selectOptimalTransport({
        internetConnected: false,
        hasDirectNearbyPeer: true,
        meshRelayEnabled: true,
        hasConnectedRelayPeer: true,
      })
    ).toBe("nearby_native");

    expect(
      selectOptimalTransport({
        internetConnected: false,
        hasDirectNearbyPeer: false,
        meshRelayEnabled: true,
        hasConnectedRelayPeer: true,
      })
    ).toBe("mesh_relay");

    expect(
      selectOptimalTransport({
        internetConnected: false,
        hasDirectNearbyPeer: false,
        meshRelayEnabled: false,
        hasConnectedRelayPeer: true,
      })
    ).toBe("local_queued");
  });

  it("enforces expiry, hop limit, copy budget, and loop prevention", () => {
    const now = 1_000_000;
    expect(
      canForwardMeshBundle(
        { hopCount: 1, maxHops: 5, remainingCopies: 2, expiresAtMs: now + 5000, visitedPeerIds: ["p1"] },
        "p2",
        now
      ).allowed
    ).toBe(true);

    expect(
      canForwardMeshBundle(
        { hopCount: 1, maxHops: 5, remainingCopies: 2, expiresAtMs: now - 1 },
        "p2",
        now
      )
    ).toEqual({ allowed: false, reason: "expired" });

    expect(
      canForwardMeshBundle(
        { hopCount: 5, maxHops: 5, remainingCopies: 2, expiresAtMs: now + 5000 },
        "p2",
        now
      )
    ).toEqual({ allowed: false, reason: "hop_limit_reached" });

    expect(
      canForwardMeshBundle(
        { hopCount: 1, maxHops: 5, remainingCopies: 0, expiresAtMs: now + 5000 },
        "p2",
        now
      )
    ).toEqual({ allowed: false, reason: "no_copies_remaining" });

    expect(
      canForwardMeshBundle(
        { hopCount: 1, maxHops: 5, remainingCopies: 2, expiresAtMs: now + 5000, visitedPeerIds: ["p2"] },
        "p2",
        now
      )
    ).toEqual({ allowed: false, reason: "loop_detected" });
  });
});
