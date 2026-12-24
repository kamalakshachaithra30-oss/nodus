import { describe, expect, it } from "vitest";
import {
  DEFAULT_RELAY_POLICY,
  deriveMeshDisplayState,
  validateAttachmentManifest,
} from "./bundle.js";
import { createSimNode, simulateEncounter } from "./simulator.js";
import { openMeshPayload } from "./security.js";

describe("Phase 6 @nodus/mesh-core DTN store-and-forward engine", () => {
  it("delivers A → C → D → B offline while keeping original message ID, E2EE, and returning RECIPIENT_PERSISTED ACK", async () => {
    const nodeA = await createSimNode("tag-a", "11111111-1111-4111-8111-111111111111", { relayEnabled: true });
    const nodeC = await createSimNode("tag-c", "22222222-2222-4222-8222-222222222222", { relayEnabled: true });
    const nodeD = await createSimNode("tag-d", "33333333-3333-4333-8333-333333333333", { relayEnabled: true });
    const nodeB = await createSimNode("tag-b", "44444444-4444-4444-8444-444444444444", { relayEnabled: false });

    const deliveredTexts: string[] = [];
    const nodeBWithHook = await createSimNode("tag-b2", "55555555-5555-4555-8555-555555555555", { relayEnabled: false });
    void nodeB;

    const origMsgId = "01941234-0000-7000-8000-000000000001";
    const convId = "01941234-0000-7000-8000-0000000000aa";

    const origBundle = await nodeA.engine.createOutgoingBundle({
      originalMessageId: origMsgId,
      conversationId: convId,
      recipientTag: nodeBWithHook.tag,
      recipientDeviceId: nodeBWithHook.deviceId,
      recipientPublicKeySpkiBase64: nodeBWithHook.publicKeySpki,
      plaintext: "Secret offline mesh message!",
      maxHops: 5,
      initialCopies: 4,
    });

    // Hop 1: A encounters C
    await simulateEncounter(nodeA, nodeC);
    const ackTypesAfterC = nodeA.engine.store.getMessageAckTypes(origMsgId);
    expect(ackTypesAfterC).toContain("RELAY_STORED");
    expect(ackTypesAfterC).not.toContain("RECIPIENT_PERSISTED");
    // CRITICAL: relay storage NEVER displays "delivered"!
    expect(deriveMeshDisplayState(ackTypesAfterC)).toBe("stored_by_relay");

    // Verify relay C stored opaque ciphertext and CANNOT read plaintext
    const storedOnC = nodeC.engine.store.getBundle(origBundle.header.bundleId);
    expect(storedOnC).toBeDefined();
    expect(JSON.stringify(storedOnC!.bundle)).not.toContain("Secret offline mesh message!");

    // Hop 2: C encounters D
    await simulateEncounter(nodeC, nodeD);
    expect(nodeD.engine.store.hasBundle(origBundle.header.bundleId)).toBe(true);

    // Hop 3: D encounters recipient B
    const bEncounter = await simulateEncounter(nodeD, nodeBWithHook);
    expect(bEncounter.deliveries).toBe(1);
    expect(nodeBWithHook.engine.getDiagnostics().totalDeliveredToSelf).toBe(1);
    expect(nodeD.engine.store.getMessageAckTypes(origMsgId)).toContain("RECIPIENT_PERSISTED");

    // Reverse ACK propagation: D → C → A
    await simulateEncounter(nodeD, nodeC);
    await simulateEncounter(nodeC, nodeA);
    const finalAcksOnA = nodeA.engine.store.getMessageAckTypes(origMsgId);
    expect(finalAcksOnA).toContain("RECIPIENT_PERSISTED");
    expect(deriveMeshDisplayState(finalAcksOnA)).toBe("delivered");
    // Third-party relay C cleaned up copy after RECIPIENT_PERSISTED
    expect(nodeC.engine.store.hasBundle(origBundle.header.bundleId)).toBe(false);
    void deliveredTexts;
  });

  it("rejects third-party bundles when relay opt-in is disabled (default false)", async () => {
    expect(DEFAULT_RELAY_POLICY.enabled).toBe(false);
    const sender = await createSimNode("s", "11111111-1111-4111-8111-000000000001", { relayEnabled: true });
    const nonRelay = await createSimNode("nr", "11111111-1111-4111-8111-000000000002", { relayEnabled: false });
    const recipient = await createSimNode("r", "11111111-1111-4111-8111-000000000003", { relayEnabled: false });

    const b = await sender.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000002",
      conversationId: "01941234-0000-7000-8000-0000000000bb",
      recipientTag: recipient.tag,
      recipientPublicKeySpkiBase64: recipient.publicKeySpki,
      plaintext: "Should not relay",
    });
    const res = await nonRelay.engine.receiveBundle(b, sender.tag);
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe("RELAY_DISABLED");
  });

  it("enforces hop limits, expiry, integrity tampering, and blocked peers", async () => {
    const sender = await createSimNode("s2", "11111111-1111-4111-8111-000000000011", { relayEnabled: true });
    const relay = await createSimNode("r2", "11111111-1111-4111-8111-000000000012", { relayEnabled: true });
    const target = await createSimNode("t2", "11111111-1111-4111-8111-000000000013", { relayEnabled: false });

    const now = 1_700_000_000_000;
    const b = await sender.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000003",
      conversationId: "01941234-0000-7000-8000-0000000000cc",
      recipientTag: target.tag,
      recipientPublicKeySpkiBase64: target.publicKeySpki,
      plaintext: "Check limits",
      maxHops: 1,
      ttlMs: 60_000,
      nowMs: now,
    });

    // Expired
    const exp = await relay.engine.receiveBundle(b, sender.tag, "nearby_native", now + 120_000);
    expect(exp.reason).toBe("EXPIRED");

    // Tampered ciphertext fails integrity check
    const tampered = structuredClone(b);
    tampered.encryptedPayload.ciphertextBase64 = "AAAA";
    const bad = await relay.engine.receiveBundle(tampered, sender.tag, "nearby_native", now + 1_000);
    expect(bad.reason).toBe("INTEGRITY_MISMATCH");

    // Hop limit reached
    const maxHopCopy = structuredClone(b);
    maxHopCopy.header.hopCount = 1;
    const hopFail = await relay.engine.receiveBundle(maxHopCopy, sender.tag, "nearby_native", now + 1_000);
    expect(hopFail.reason).toBe("HOP_LIMIT_EXCEEDED");

    // Blocked sender rejected
    relay.engine.blockPeer(sender.tag);
    const blocked = await relay.engine.receiveBundle(b, sender.tag, "nearby_native", now + 1_000);
    expect(blocked.reason).toBe("PEER_BLOCKED");
  });

  it("suppresses duplicates arriving across multiple independent relay paths (A→C→B and A→E→B)", async () => {
    const a = await createSimNode("dup-a", "22222222-1111-4111-8111-000000000001", { relayEnabled: true, strategy: "epidemic" });
    const c = await createSimNode("dup-c", "22222222-1111-4111-8111-000000000002", { relayEnabled: true, strategy: "epidemic" });
    const e = await createSimNode("dup-e", "22222222-1111-4111-8111-000000000003", { relayEnabled: true, strategy: "epidemic" });
    const b = await createSimNode("dup-b", "22222222-1111-4111-8111-000000000004", { relayEnabled: false });

    const bundle = await a.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000004",
      conversationId: "01941234-0000-7000-8000-0000000000dd",
      recipientTag: b.tag,
      recipientPublicKeySpkiBase64: b.publicKeySpki,
      plaintext: "Arrive twice safely",
    });

    await simulateEncounter(a, c);
    await simulateEncounter(a, e);
    const r1 = await simulateEncounter(c, b);
    expect(r1.deliveries).toBe(1);

    // Force duplicate submission directly to simulate simultaneous multi-path arrival
    const dupRes = await b.engine.receiveBundle(bundle, e.tag);
    expect(dupRes.duplicate).toBe(true);
    expect(dupRes.deliveredToSelf).toBe(false);
    expect(b.engine.getDiagnostics().duplicatesSuppressed).toBe(1);
    expect(b.engine.getDiagnostics().totalDeliveredToSelf).toBe(1);
  });

  it("never evicts own unsynchronized outgoing messages when relay quota fills up", async () => {
    const node = await createSimNode("q-node", "33333333-1111-4111-8111-000000000001", {
      relayEnabled: true,
      maxStorageBytes: 600,
    });
    const other = await createSimNode("q-other", "33333333-1111-4111-8111-000000000002", { relayEnabled: true });

    const own = await node.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000010",
      conversationId: "01941234-0000-7000-8000-0000000000ee",
      recipientTag: other.tag,
      recipientPublicKeySpkiBase64: other.publicKeySpki,
      plaintext: "My own unsent message MUST survive!",
      priority: "low",
    });

    const thirdParty1 = await other.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000011",
      conversationId: "01941234-0000-7000-8000-0000000000ff",
      recipientTag: "someone-else-1",
      recipientPublicKeySpkiBase64: other.publicKeySpki,
      plaintext: "A".repeat(120),
      priority: "low",
    });
    const thirdParty2 = await other.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000012",
      conversationId: "01941234-0000-7000-8000-0000000000ff",
      recipientTag: "someone-else-2",
      recipientPublicKeySpkiBase64: other.publicKeySpki,
      plaintext: "B".repeat(120),
      priority: "high",
    });

    await node.engine.receiveBundle(thirdParty1, other.tag);
    await node.engine.receiveBundle(thirdParty2, other.tag);

    // Own outgoing message is guaranteed untouched!
    expect(node.engine.store.hasBundle(own.header.bundleId)).toBe(true);
    expect(node.engine.store.getRelayStorageUsageBytes()).toBeLessThanOrEqual(600);
  });

  it("validates attachment manifests and rejects decrypt by wrong key", async () => {
    expect(
      validateAttachmentManifest({
        attachmentId: "att-1",
        encryptedMimeHint: "application/octet-stream",
        totalBytes: 64 * 1024 + 10,
        chunkSizeBytes: 32 * 1024,
        totalChunks: 3,
        ciphertextSha256: "a".repeat(64),
      }).valid
    ).toBe(true);

    const a = await createSimNode("enc-a", "44444444-1111-4111-8111-000000000001", { relayEnabled: true });
    const relay = await createSimNode("enc-r", "44444444-1111-4111-8111-000000000002", { relayEnabled: true });
    const b = await createSimNode("enc-b", "44444444-1111-4111-8111-000000000003", { relayEnabled: false });

    const bundle = await a.engine.createOutgoingBundle({
      originalMessageId: "01941234-0000-7000-8000-000000000020",
      conversationId: "01941234-0000-7000-8000-000000000012",
      recipientTag: b.tag,
      recipientPublicKeySpkiBase64: b.publicKeySpki,
      plaintext: "Top secret",
    });

    const wrongKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]);
    await expect(
      openMeshPayload(wrongKey.privateKey, bundle.encryptedPayload, `${bundle.header.conversationId}:${bundle.header.originalMessageId}:${a.tag}:${b.tag}`)
    ).rejects.toThrow();
    void relay;
  });
});
