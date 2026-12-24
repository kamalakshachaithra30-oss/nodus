import { describe, expect, it } from "vitest";
import {
  NEARBY_ATTACHMENT_CHUNK_BYTES,
  NEARBY_MAX_ATTACHMENT_BYTES,
  decodeFramedPayload,
  encodeFramedPayload,
  formatAnonymousEndpointName,
  negotiateProtocolVersion,
  normalizeNearbyError,
  parseAnonymousEndpointName,
  validateAttachmentTransfer,
  type NearbyWireFrame,
} from "./nearby-protocol.js";

describe("Phase 5 @nodus/protocol nearby wire protocol", () => {
  it("negotiates highest mutually compatible version and rejects disjoint ranges", () => {
    expect(negotiateProtocolVersion(1, 2, 1, 1)).toBe(1);
    expect(negotiateProtocolVersion(1, 3, 2, 4)).toBe(3);
    expect(negotiateProtocolVersion(1, 1, 2, 3)).toBeNull();
  });

  it("round-trips length-prefixed JSON wire frames identically across platforms", () => {
    const frame: NearbyWireFrame = {
      type: "message_ack",
      v: 1,
      frameId: "01941234-5678-7abc-8def-0123456789ab",
      clientMsgId: "01941234-5678-7abc-8def-0123456789ac",
      conversationId: "01941234-5678-7abc-8def-0123456789ad",
      status: "persisted",
      recipientDeviceId: "01941234-5678-7abc-8def-0123456789ae",
      persistedAt: "2026-12-24T13:00:00.000Z",
    };
    const encoded = encodeFramedPayload(frame);
    const view = new DataView(encoded.buffer);
    expect(view.getUint32(0, false)).toBe(encoded.byteLength - 4);

    const decoded = decodeFramedPayload(encoded);
    expect(decoded.error).toBeUndefined();
    expect(decoded.frame).toEqual(frame);
  });

  it("rejects truncated, invalid-version, and unknown-type frames", () => {
    expect(decodeFramedPayload(new Uint8Array([0, 0])).frame).toBeNull();

    const badJson = new TextEncoder().encode(JSON.stringify({ v: 1, type: "hack" }));
    const framed = new Uint8Array(4 + badJson.byteLength);
    new DataView(framed.buffer).setUint32(0, badJson.byteLength, false);
    framed.set(badJson, 4);
    expect(decodeFramedPayload(framed).error).toBe("PROTOCOL_MISMATCH");
  });

  it("formats and parses anonymous discovery endpoint tags without PII", () => {
    const name = formatAnonymousEndpointName("android", "a1b2c3d4e5f6");
    expect(name).toBe("ND1:A:a1b2c3d4e5f6");
    expect(parseAnonymousEndpointName(name)).toEqual({
      version: 1,
      platform: "android",
      beaconTag: "a1b2c3d4e5f6",
    });
    expect(parseAnonymousEndpointName("dhanush@gmail.com")).toBeNull();
  });

  it("normalizes radio and permission errors cleanly", () => {
    expect(normalizeNearbyError("BLUETOOTH_DISABLED").requiresUserAction).toBe("enable_bluetooth");
    expect(normalizeNearbyError("LOCAL_NETWORK_DENIED").requiresUserAction).toBe("open_settings");
    expect(normalizeNearbyError("NATIVE_MODULE_MISSING").recoverable).toBe(false);
  });

  it("validates attachment sizes and chunk counts", () => {
    const ok = validateAttachmentTransfer(NEARBY_ATTACHMENT_CHUNK_BYTES * 3 + 10);
    expect(ok.valid).toBe(true);
    expect(ok.totalChunks).toBe(4);
    expect(validateAttachmentTransfer(NEARBY_MAX_ATTACHMENT_BYTES + 1).error).toBe(
      "TRANSFER_TOO_LARGE"
    );
  });
});
