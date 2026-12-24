import type {
  NearbyConnectionState,
  NearbyRadioStatus,
  NearbyWireFrame,
  NormalizedNearbyError,
  TransportKind,
} from "@nodus/protocol";

export type NearbyTopologyStrategy = "cluster" | "star" | "point_to_point";

export interface DiscoveredNearbyPeer {
  /** Platform-assigned ephemeral endpoint identifier (not account ID) */
  endpointId: string;
  /** Anonymous rotating discovery tag (`ND1:A:<hex>` or `ND1:I:<hex>`) */
  endpointName: string;
  platform: "android" | "ios" | "web" | "unknown";
  beaconTag: string | null;
  rssi: number | null;
  medium: "nearby_connections" | "network_framework" | "wifi_aware" | "ble";
  connectionState: NearbyConnectionState;
  lastSeenAtMs: number;
  /** Populated ONLY after authenticated handshake & user approval */
  verifiedDeviceId: string | null;
  verifiedDeviceName: string | null;
  safetyFingerprint: string | null;
}

export interface IncomingConnectionRequestEvent {
  requestId: string;
  endpointId: string;
  endpointName: string;
  authDigits: string;
  isIncoming: boolean;
  platform: "android" | "ios" | "web" | "unknown";
}

export interface ConnectionStateEvent {
  endpointId: string;
  state: NearbyConnectionState;
  medium: "nearby_connections" | "network_framework" | "wifi_aware" | "ble";
  error?: NormalizedNearbyError;
}

export interface FrameReceivedEvent {
  endpointId: string;
  /** Base64 encoded length-prefixed wire payload */
  payloadBase64: string;
}

export interface TransferProgressEvent {
  transferId: string;
  endpointId: string;
  direction: "send" | "receive";
  bytesTransferred: number;
  totalBytes: number;
  status: "in_progress" | "success" | "failure" | "cancelled";
}

export interface NearbySendResult {
  queued: boolean;
  payloadId: string;
  transport: TransportKind;
  error?: NormalizedNearbyError;
}

export interface NativeNearbyModuleInterface {
  isAvailable(): boolean;
  getPlatform(): "android" | "ios" | "web";
  getRadioStatus(): Promise<NearbyRadioStatus>;
  requestRequiredPermissions(): Promise<NearbyRadioStatus>;
  openRadioSettings(target: "bluetooth" | "wifi" | "app_settings" | "location"): Promise<void>;

  startAdvertising(options: {
    anonymousEndpointName: string;
    serviceId: string;
    strategy: NearbyTopologyStrategy;
    useForegroundService?: boolean;
  }): Promise<void>;
  stopAdvertising(): Promise<void>;

  startDiscovery(options: {
    serviceId: string;
    strategy: NearbyTopologyStrategy;
    batterySaver?: boolean;
  }): Promise<void>;
  stopDiscovery(): Promise<void>;

  requestConnection(endpointId: string, anonymousEndpointName: string): Promise<void>;
  acceptConnection(endpointId: string): Promise<void>;
  rejectConnection(endpointId: string): Promise<void>;
  disconnect(endpointId: string): Promise<void>;
  disconnectAll(): Promise<void>;

  sendBytes(endpointId: string, payloadBase64: string): Promise<{ payloadId: string }>;
  sendFile(
    endpointId: string,
    fileUri: string,
    transferId: string
  ): Promise<{ payloadId: string }>;
  cancelTransfer(payloadId: string): Promise<void>;

  getNearbyDevices(): Promise<DiscoveredNearbyPeer[]>;
  getConnectionStatus(endpointId: string): Promise<NearbyConnectionState>;

  /** Hardware-backed device identity key (Android Keystore / iOS Keychain+Secure Enclave) */
  getOrCreateIdentityKey(): Promise<{ publicKeySpkiBase64: string; fingerprint: string; hardwareBacked: boolean }>;
  signChallenge(challengeBase64: string): Promise<string>;
}

export interface NearbyEventCallbacks {
  onPeerFound?: (peer: DiscoveredNearbyPeer) => void;
  onPeerLost?: (endpointId: string) => void;
  onConnectionRequested?: (event: IncomingConnectionRequestEvent) => void;
  onConnectionStateChanged?: (event: ConnectionStateEvent) => void;
  onFrameReceived?: (event: { endpointId: string; frame: NearbyWireFrame }) => void;
  onTransferProgress?: (event: TransferProgressEvent) => void;
  onRadioStatusChanged?: (status: NearbyRadioStatus) => void;
  onError?: (error: NormalizedNearbyError) => void;
}
