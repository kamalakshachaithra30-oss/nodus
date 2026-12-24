import {
  NEARBY_MAX_MESSAGE_FRAME_BYTES,
  NEARBY_SERVICE_ID,
  decodeFramedPayload,
  encodeFramedPayload,
  formatAnonymousEndpointName,
  normalizeNearbyError,
  type CanonicalMessageEnvelope,
  type NearbyConnectionState,
  type NearbyRadioStatus,
  type NearbyWireFrame,
  type TransportAdapter,
  type TransportHealth,
} from "@nodus/protocol";
import type {
  DiscoveredNearbyPeer,
  NativeNearbyModuleInterface,
  NearbyEventCallbacks,
  NearbySendResult,
  NearbyTopologyStrategy,
} from "./types.js";

function uint8ToBase64(bytes: Uint8Array): string {
  const g = globalThis as unknown as {
    Buffer?: { from(input: Uint8Array): { toString(enc: string): string } };
    btoa?: (s: string) => string;
  };
  if (g.Buffer) {
    return g.Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return g.btoa!(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const g = globalThis as unknown as {
    Buffer?: { from(input: string, enc: string): Uint8Array };
    atob?: (s: string) => string;
  };
  if (g.Buffer) {
    const buf = g.Buffer.from(base64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = g.atob!(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Unified Native Nearby Transport Adapter.
 * Bridges both Android Kotlin (`com.google.android.gms:play-services-nearby`)
 * and iOS Swift (`Network.framework` + `CoreBluetooth` + optional `WiFiAware`)
 * into the canonical `@nodus/protocol` contract.
 *
 * IMPORTANT: Never simulates fake peers when the native module is absent
 * (e.g., Expo Go or desktop browsers). Reports `NATIVE_MODULE_MISSING` honestly.
 */
export class NativeNearbyTransportAdapter implements TransportAdapter {
  readonly kind = "nearby_native" as const;

  private readonly peers = new Map<string, DiscoveredNearbyPeer>();
  private advertising = false;
  private discovering = false;

  constructor(
    private readonly nativeModule: NativeNearbyModuleInterface | null,
    private readonly callbacks: NearbyEventCallbacks = {}
  ) {}

  isNativeAvailable(): boolean {
    return Boolean(this.nativeModule?.isAvailable());
  }

  getHealth(): TransportHealth {
    const connectedCount = Array.from(this.peers.values()).filter(
      (p) => p.connectionState === "connected"
    ).length;

    if (!this.isNativeAvailable()) {
      return {
        kind: "nearby_native",
        available: false,
        connected: false,
        supportsPayloadBytes: NEARBY_MAX_MESSAGE_FRAME_BYTES,
        reason: "Native nearby module unavailable (requires Expo development build).",
      };
    }

    return {
      kind: "nearby_native",
      available: true,
      connected: connectedCount > 0,
      estimatedRttMs: connectedCount > 0 ? 25 : undefined,
      supportsPayloadBytes: NEARBY_MAX_MESSAGE_FRAME_BYTES,
      reason:
        connectedCount > 0
          ? `${connectedCount} direct native peer(s) connected`
          : "No nearby peer connected",
    };
  }

  getDiscoveredPeers(): DiscoveredNearbyPeer[] {
    return Array.from(this.peers.values());
  }

  handlePeerFound(peer: DiscoveredNearbyPeer): void {
    this.peers.set(peer.endpointId, peer);
    this.callbacks.onPeerFound?.(peer);
  }

  handlePeerLost(endpointId: string): void {
    this.peers.delete(endpointId);
    this.callbacks.onPeerLost?.(endpointId);
  }

  handleConnectionState(endpointId: string, state: NearbyConnectionState): void {
    const existing = this.peers.get(endpointId);
    if (existing) {
      this.peers.set(endpointId, { ...existing, connectionState: state, lastSeenAtMs: Date.now() });
    }
  }

  handleRawFrameBase64(endpointId: string, payloadBase64: string): void {
    try {
      const bytes = base64ToUint8(payloadBase64);
      const { frame, error } = decodeFramedPayload(bytes);
      if (!frame || error) {
        this.callbacks.onError?.(
          normalizeNearbyError(error ?? "UNKNOWN_ERROR", "Rejected malformed nearby frame.")
        );
        return;
      }
      this.callbacks.onFrameReceived?.({ endpointId, frame });
    } catch {
      this.callbacks.onError?.(
        normalizeNearbyError("UNKNOWN_ERROR", "Failed to decode incoming nearby frame.")
      );
    }
  }

  private requireModule(): NativeNearbyModuleInterface {
    if (!this.nativeModule || !this.nativeModule.isAvailable()) {
      const err = normalizeNearbyError("NATIVE_MODULE_MISSING");
      this.callbacks.onError?.(err);
      throw err;
    }
    return this.nativeModule;
  }

  async getRadioStatus(): Promise<NearbyRadioStatus> {
    if (!this.nativeModule || !this.nativeModule.isAvailable()) {
      return {
        platform: "web",
        bluetooth: "unsupported",
        wifi: "unsupported",
        wifiAware: "unsupported",
        locationService: "unsupported",
        permissions: {
          bluetoothScan: "not_required",
          bluetoothAdvertise: "not_required",
          bluetoothConnect: "not_required",
          nearbyWifiDevices: "not_required",
          localNetwork: "not_required",
          notifications: "not_required",
          location: "not_required",
        },
        canAdvertise: false,
        canDiscover: false,
        foregroundServiceActive: false,
        blockingReasons: ["NATIVE_MODULE_MISSING"],
      };
    }
    return this.nativeModule.getRadioStatus();
  }

  async requestRequiredPermissions(): Promise<NearbyRadioStatus> {
    return this.requireModule().requestRequiredPermissions();
  }

  async openRadioSettings(
    target: "bluetooth" | "wifi" | "app_settings" | "location"
  ): Promise<void> {
    return this.requireModule().openRadioSettings(target);
  }

  async startAdvertising(options: {
    randomTagHex: string;
    strategy?: NearbyTopologyStrategy;
    useForegroundService?: boolean;
  }): Promise<void> {
    const mod = this.requireModule();
    const platform = mod.getPlatform() === "ios" ? "ios" : "android";
    const anonymousEndpointName = formatAnonymousEndpointName(platform, options.randomTagHex);
    await mod.startAdvertising({
      anonymousEndpointName,
      serviceId: NEARBY_SERVICE_ID,
      strategy: options.strategy ?? "cluster",
      useForegroundService: options.useForegroundService ?? false,
    });
    this.advertising = true;
  }

  async stopAdvertising(): Promise<void> {
    if (!this.advertising) return;
    await this.requireModule().stopAdvertising();
    this.advertising = false;
  }

  async startDiscovery(options?: {
    strategy?: NearbyTopologyStrategy;
    batterySaver?: boolean;
  }): Promise<void> {
    const mod = this.requireModule();
    await mod.startDiscovery({
      serviceId: NEARBY_SERVICE_ID,
      strategy: options?.strategy ?? "cluster",
      batterySaver: options?.batterySaver ?? true,
    });
    this.discovering = true;
  }

  async stopDiscovery(): Promise<void> {
    if (!this.discovering) return;
    await this.requireModule().stopDiscovery();
    this.discovering = false;
  }

  async requestConnection(endpointId: string, randomTagHex: string): Promise<void> {
    const mod = this.requireModule();
    const platform = mod.getPlatform() === "ios" ? "ios" : "android";
    const anonymousEndpointName = formatAnonymousEndpointName(platform, randomTagHex);
    await mod.requestConnection(endpointId, anonymousEndpointName);
  }

  async acceptConnection(endpointId: string): Promise<void> {
    await this.requireModule().acceptConnection(endpointId);
  }

  async rejectConnection(endpointId: string): Promise<void> {
    await this.requireModule().rejectConnection(endpointId);
  }

  async disconnect(endpointId: string): Promise<void> {
    await this.requireModule().disconnect(endpointId);
    this.handleConnectionState(endpointId, "disconnected");
  }

  async disconnectAll(): Promise<void> {
    if (!this.isNativeAvailable()) return;
    await this.requireModule().disconnectAll();
    for (const [id, p] of this.peers) {
      this.peers.set(id, { ...p, connectionState: "disconnected" });
    }
    this.advertising = false;
    this.discovering = false;
  }

  async sendFrame(endpointId: string, frame: NearbyWireFrame): Promise<NearbySendResult> {
    try {
      const mod = this.requireModule();
      const bytes = encodeFramedPayload(frame);
      const { payloadId } = await mod.sendBytes(endpointId, uint8ToBase64(bytes));
      return {
        queued: true,
        payloadId,
        transport: "nearby_native",
      };
    } catch (err) {
      const normalized =
        err && typeof err === "object" && "code" in err
          ? (err as ReturnType<typeof normalizeNearbyError>)
          : normalizeNearbyError("UNKNOWN_ERROR", err instanceof Error ? err.message : String(err));
      return {
        queued: false,
        payloadId: "",
        transport: "nearby_native",
        error: normalized,
      };
    }
  }

  /**
   * Sends a canonical message envelope.
   * NOTE: Returning `{ queued: true }` means the native radio SDK accepted
   * the outgoing frame — it does NOT mean recipient delivery! Wait for the
   * receiver's explicit `message_ack` with `status: "persisted"`.
   */
  async sendMessage(
    endpointId: string,
    frameId: string,
    envelope: CanonicalMessageEnvelope,
    integritySha256: string
  ): Promise<NearbySendResult> {
    return this.sendFrame(endpointId, {
      type: "message",
      v: 1,
      frameId,
      envelope,
      integritySha256,
    });
  }

  async sendAttachment(
    endpointId: string,
    fileUri: string,
    transferId: string
  ): Promise<{ payloadId: string }> {
    return this.requireModule().sendFile(endpointId, fileUri, transferId);
  }

  async cancelTransfer(payloadId: string): Promise<void> {
    await this.requireModule().cancelTransfer(payloadId);
  }

  async getOrCreateIdentityKey() {
    return this.requireModule().getOrCreateIdentityKey();
  }

  async signChallenge(challengeBase64: string): Promise<string> {
    return this.requireModule().signChallenge(challengeBase64);
  }
}
