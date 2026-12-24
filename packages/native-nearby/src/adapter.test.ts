import { describe, expect, it, vi } from "vitest";
import { encodeFramedPayload, type NearbyWireFrame } from "@nodus/protocol";
import { NativeNearbyTransportAdapter } from "./adapter.js";
import type { NativeNearbyModuleInterface } from "./types.js";

function createFakeModule(): NativeNearbyModuleInterface {
  return {
    isAvailable: () => true,
    getPlatform: () => "android",
    getRadioStatus: vi.fn(async () => ({
      platform: "android" as const,
      bluetooth: "on" as const,
      wifi: "on" as const,
      wifiAware: "unsupported" as const,
      locationService: "on" as const,
      permissions: {
        bluetoothScan: "granted" as const,
        bluetoothAdvertise: "granted" as const,
        bluetoothConnect: "granted" as const,
        nearbyWifiDevices: "granted" as const,
        localNetwork: "not_required" as const,
        notifications: "granted" as const,
        location: "not_required" as const,
      },
      canAdvertise: true,
      canDiscover: true,
      foregroundServiceActive: false,
      blockingReasons: [],
    })),
    requestRequiredPermissions: vi.fn(),
    openRadioSettings: vi.fn(),
    startAdvertising: vi.fn(async () => {}),
    stopAdvertising: vi.fn(async () => {}),
    startDiscovery: vi.fn(async () => {}),
    stopDiscovery: vi.fn(async () => {}),
    requestConnection: vi.fn(async () => {}),
    acceptConnection: vi.fn(async () => {}),
    rejectConnection: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    disconnectAll: vi.fn(async () => {}),
    sendBytes: vi.fn(async () => ({ payloadId: "p-123" })),
    sendFile: vi.fn(async () => ({ payloadId: "f-456" })),
    cancelTransfer: vi.fn(async () => {}),
    getNearbyDevices: vi.fn(async () => []),
    getConnectionStatus: vi.fn(async () => "disconnected" as const),
    getOrCreateIdentityKey: vi.fn(async () => ({
      publicKeySpkiBase64: "BASE64",
      fingerprint: "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",
      hardwareBacked: true,
    })),
    signChallenge: vi.fn(async () => "SIG"),
  };
}

describe("NativeNearbyTransportAdapter", () => {
  it("reports honestly unavailable when native module is absent (e.g. Expo Go)", async () => {
    const adapter = new NativeNearbyTransportAdapter(null);
    expect(adapter.isNativeAvailable()).toBe(false);
    expect(adapter.getHealth().available).toBe(false);
    const status = await adapter.getRadioStatus();
    expect(status.blockingReasons).toContain("NATIVE_MODULE_MISSING");
  });

  it("advertises using anonymous tags and encodes wire frames for sendBytes", async () => {
    const mod = createFakeModule();
    const received: NearbyWireFrame[] = [];
    const adapter = new NativeNearbyTransportAdapter(mod, {
      onFrameReceived: ({ frame }) => received.push(frame),
    });

    await adapter.startAdvertising({ randomTagHex: "aabbccddeeff" });
    expect(mod.startAdvertising).toHaveBeenCalledWith(
      expect.objectContaining({ anonymousEndpointName: "ND1:A:aabbccddeeff" })
    );

    const frame: NearbyWireFrame = { type: "ping", v: 1, ts: 12345 };
    const sent = await adapter.sendFrame("ep-1", frame);
    expect(sent.queued).toBe(true);
    expect(sent.payloadId).toBe("p-123");

    const encodedBase64 = Buffer.from(encodeFramedPayload(frame)).toString("base64");
    adapter.handleRawFrameBase64("ep-1", encodedBase64);
    expect(received).toEqual([frame]);
  });

  it("rejects malformed incoming frames with normalized error callback", () => {
    const errors: string[] = [];
    const adapter = new NativeNearbyTransportAdapter(createFakeModule(), {
      onError: (e) => errors.push(e.code),
    });
    adapter.handleRawFrameBase64("ep-1", "AA==");
    expect(errors.length).toBe(1);
  });
});
