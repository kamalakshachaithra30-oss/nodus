import { describe, expect, it } from "vitest";
import { loadIceConfiguration } from "./ice-config";
import {
  createSignedQrPayload,
  QrChunkAssembler,
  verifyAndDecodeQrPayload,
} from "./qr-codec";

describe("Phase 4 QR codec & offline ICE config", () => {
  it("creates, verifies, and rejects tampered or expired QR payloads", async () => {
    const { payload, encoded } = await createSignedQrPayload({
      mode: "offline_offer",
      nonce: "nonce_1234567890_abcdef",
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      deviceId: "11111111-1111-4111-8111-111111111111",
      deviceName: "Chrome Desktop",
      platform: "web",
      fingerprint: "ABCD-EF01-2345-6789-ABCD-EF01",
      sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n",
      expiresAtMs: Date.now() + 60_000,
    });

    const valid = await verifyAndDecodeQrPayload(encoded, { checkReplay: false });
    expect(valid.ok).toBe(true);

    // Expired check
    const expired = await verifyAndDecodeQrPayload(encoded, {
      checkReplay: false,
      nowMs: payload.expiresAtMs + 1000,
    });
    expect(expired.ok).toBe(false);

    // Tampered checksum check
    const tampered = JSON.stringify({ ...payload, deviceName: "Evil Device" });
    const bad = await verifyAndDecodeQrPayload(tampered, { checkReplay: false });
    expect(bad.ok).toBe(false);
  });

  it("reassembles multi-part QR frames accurately", async () => {
    const bigSdp = "v=0\r\n" + "a=candidate:test\r\n".repeat(120);
    const { chunks } = await createSignedQrPayload({
      mode: "offline_offer",
      nonce: "nonce_multipart_1234567890",
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      deviceId: "11111111-1111-4111-8111-111111111111",
      deviceName: "Laptop",
      platform: "web",
      fingerprint: "1111-2222-3333-4444-5555-6666",
      sdp: bigSdp,
      expiresAtMs: Date.now() + 60_000,
    });
    expect(chunks.length).toBeGreaterThan(1);

    const assembler = new QrChunkAssembler();
    let finalEncoded = "";
    for (let i = 0; i < chunks.length; i++) {
      const r = assembler.addFrame(chunks[i]!);
      if (i < chunks.length - 1) expect(r.status).toBe("partial");
      else {
        expect(r.status).toBe("complete");
        if (r.status === "complete") finalEncoded = r.encoded;
      }
    }
    const decoded = await verifyAndDecodeQrPayload(finalEncoded, { checkReplay: false });
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.payload.sdp).toBe(bigSdp);
  });

  it("returns empty iceServers cleanly for offline-only LAN pairing", async () => {
    const cfg = await loadIceConfiguration(null, true);
    expect(cfg.iceServers).toEqual([]);
    expect(cfg.hasTurn).toBe(false);
  });
});
